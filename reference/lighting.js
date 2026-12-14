/**
 * lighting.js — fast Canvas 2D lighting (NO getImageData loops).
 *
 *  1. drawBackground  — cached sky/ground gradient per period.
 *  2. drawBuildingShadow / drawGroundShadow — cast shadows (direction from themes.json shadowVector).
 *  3. applyGrade — one multiply fill + one ambient-tint fill over the world.
 *  4. renderEmissive — additive ('lighter') emissive layer made of pre-tinted glow canvases / atlas masks:
 *     warm interior pools, streetlamps, glowing Pixel Brew sign, window glow, and Cyberpunk wet-asphalt
 *     neon reflections.
 */

const FALLBACK_PERIODS = {
  morning: { id: 'morning', skyTop: '#4a7cb8', skyBottom: '#ffd9a8', ambientTint: 'rgba(255,224,178,0.14)', multiplyColor: '#fff3e2', shadowVector: { dx: 1.15, dy: 0.42 }, shadowAlpha: 0.24, emissive: { windowGlow: 0.18, warmPool: 0.1, neonPool: 0.22, signGlow: 0.25 } },
  day: { id: 'day', skyTop: '#3568a8', skyBottom: '#8cc4e8', ambientTint: 'rgba(255,255,255,0)', multiplyColor: '#ffffff', shadowVector: { dx: 0.65, dy: 0.35 }, shadowAlpha: 0.2, emissive: { windowGlow: 0.05, warmPool: 0, neonPool: 0.15, signGlow: 0.12 } },
  evening: { id: 'evening', skyTop: '#242c58', skyBottom: '#e67e58', ambientTint: 'rgba(236,118,72,0.22)', multiplyColor: '#f2b898', shadowVector: { dx: -1.25, dy: 0.48 }, shadowAlpha: 0.3, emissive: { windowGlow: 0.65, warmPool: 0.62, neonPool: 0.72, signGlow: 0.78 } },
  night: { id: 'night', skyTop: '#0d1226', skyBottom: '#1e2a4a', ambientTint: 'rgba(18,28,64,0.48)', multiplyColor: '#687cb2', shadowVector: { dx: 0.35, dy: 0.25 }, shadowAlpha: 0.36, emissive: { windowGlow: 0.95, warmPool: 0.92, neonPool: 0.96, signGlow: 1.0 } },
};

function makeGlow(w, h, color, core = 0.9) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.save();
  g.translate(w / 2, h / 2);
  g.scale(1, h / w);
  const r = w / 2;
  const grad = g.createRadialGradient(0, 0, 0, 0, 0, r);
  grad.addColorStop(0, hexA(color, core));
  grad.addColorStop(0.45, hexA(color, core * 0.38));
  grad.addColorStop(1, hexA(color, 0));
  g.fillStyle = grad;
  g.fillRect(-r, -r, 2 * r, 2 * r);
  g.restore();
  return c;
}

function hexA(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const n = m ? parseInt(m[1], 16) : 0xffc668;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export class LightingSystem {
  constructor() {
    this.periods = JSON.parse(JSON.stringify(FALLBACK_PERIODS));
    this.timeOfDay = 'day';
    this.theme = null;
    this.themeId = 'modern';
    this._phase = 0;
    this._bg = { key: '', grad: null };
    this._glows = new Map();
    this._lastDraws = 0;
  }

  loadFromThemesData(data) {
    const lp = data?.lightingPeriods;
    if (lp) for (const k of Object.keys(lp)) this.periods[k] = { ...FALLBACK_PERIODS[k], ...lp[k] };
  }

  setTimeOfDay(p) { if (this.periods[p]) this.timeOfDay = p; return this.timeOfDay; }
  setTheme(theme) { this.theme = theme; this.themeId = theme?.id || 'modern'; }
  period() { return this.periods[this.timeOfDay] || this.periods.day; }
  update(dt) { this._phase = (this._phase + dt * 2.0) % (Math.PI * 2); }

  glow(kind, color) {
    const key = `${kind}:${color}`;
    let g = this._glows.get(key);
    if (!g) {
      g = kind === 'ellipse' ? makeGlow(256, 128, color, 0.85) : makeGlow(192, 192, color, 0.9);
      this._glows.set(key, g);
    }
    return g;
  }

  drawBackground(ctx, w, h) {
    const p = this.period();
    const key = `${p.id}|${h}`;
    if (this._bg.key !== key) {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, p.skyTop);
      g.addColorStop(1, p.skyBottom);
      this._bg = { key, grad: g };
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this._bg.grad;
    ctx.fillRect(0, 0, w, h);
  }

  /**
   * Cast shadow of a box footprint: convex hull of (footprint U footprint + shift).
   * corners = [x0,y0, x1,y1, x2,y2, x3,y3] in world-iso px (ctx already camera-transformed). Zero allocation.
   */
  drawBuildingShadow(ctx, corners, heightM, ox = 0, oy = 0) {
    const p = this.period();
    if (p.shadowAlpha <= 0.01) return 0;
    const sx = p.shadowVector.dx * heightM * 11, sy = p.shadowVector.dy * heightM * 5.5;
    const P = this._hp || (this._hp = { x: new Float64Array(8), y: new Float64Array(8), o: new Int8Array(8), h: new Int8Array(20) });
    for (let i = 0; i < 4; i++) {
      P.x[i] = corners[i * 2] + ox; P.y[i] = corners[i * 2 + 1] + oy;
      P.x[i + 4] = P.x[i] + sx; P.y[i + 4] = P.y[i] + sy;
      P.o[i] = i; P.o[i + 4] = i + 4;
    }
    // insertion sort indices by x then y
    for (let i = 1; i < 8; i++) {
      const k = P.o[i]; let j = i - 1;
      while (j >= 0 && (P.x[P.o[j]] > P.x[k] || (P.x[P.o[j]] === P.x[k] && P.y[P.o[j]] > P.y[k]))) { P.o[j + 1] = P.o[j]; j--; }
      P.o[j + 1] = k;
    }
    const cross = (a, b, c) => (P.x[b] - P.x[a]) * (P.y[c] - P.y[a]) - (P.y[b] - P.y[a]) * (P.x[c] - P.x[a]);
    let k = 0;
    for (let i = 0; i < 8; i++) {
      while (k >= 2 && cross(P.h[k - 2], P.h[k - 1], P.o[i]) <= 0) k--;
      P.h[k++] = P.o[i];
    }
    for (let i = 6, t = k + 1; i >= 0; i--) {
      while (k >= t && cross(P.h[k - 2], P.h[k - 1], P.o[i]) <= 0) k--;
      P.h[k++] = P.o[i];
    }
    ctx.fillStyle = `rgba(8,12,28,${p.shadowAlpha})`;
    ctx.beginPath();
    ctx.moveTo(P.x[P.h[0]], P.y[P.h[0]]);
    for (let i = 1; i < k - 1; i++) ctx.lineTo(P.x[P.h[i]], P.y[P.h[i]]);
    ctx.closePath();
    ctx.fill();
    return 1;
  }

  /** Flat contact + cast shadow ellipse under actors / props */
  drawGroundShadow(ctx, sx, sy, radiusPx, heightM) {
    const p = this.period();
    const a = p.shadowAlpha * 1.15;
    if (a <= 0.01) return 0;
    const ox = p.shadowVector.dx * heightM * 6, oy = p.shadowVector.dy * heightM * 3;
    ctx.fillStyle = `rgba(8,12,28,${a})`;
    ctx.beginPath();
    ctx.ellipse(sx + ox * 0.5, sy + oy * 0.5, radiusPx + Math.abs(ox) * 0.5, radiusPx * 0.45 + Math.abs(oy) * 0.4, 0, 0, Math.PI * 2);
    ctx.fill();
    return 1;
  }

  /** Screen-space grade (call with identity transform) */
  applyGrade(ctx, w, h) {
    const p = this.period();
    let n = 0;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (p.multiplyColor && p.multiplyColor.toLowerCase() !== '#ffffff') {
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = p.multiplyColor;
      ctx.fillRect(0, 0, w, h); n++;
    }
    if (p.ambientTint && !/,\s*0(\.0+)?\)$/.test(p.ambientTint)) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = p.ambientTint;
      ctx.fillRect(0, 0, w, h); n++;
    }
    ctx.restore();
    return n;
  }

  /**
   * Additive emissive pass. `lights` is a flat array of preprocessed light records owned by building-system:
   * { kind, sx, sy, scale, floor, prio } in building-local iso px; building offset passed as (osx,osy).
   * Returns number of draws.
   */
  renderEmissive(ctx, assets, frustum, lights, osx, osy, opts) {
    const p = this.period();
    const e = p.emissive;
    const theme = this.theme || {};
    const cyber = !!theme.wetAsphaltNeon;
    const palette = theme.palette || {};
    const pulse = 0.95 + 0.05 * Math.sin(this._phase);
    const lod = opts.lod | 0;           // 0 = full, 1 = reduced (zoomed-out clones)
    let n = 0;
    const warmColor = palette.emissive || '#ffc668';
    const signColor = palette.signGlow || '#fff4d2';
    const neonColor = cyber ? '#36e8ff' : warmColor;

    for (let i = 0; i < lights.length; i++) {
      const L = lights[i];
      if (L.cyberOnly && !cyber) continue;
      if (lod && L.prio > 1) continue;
      if (L.interior && !opts.interiorVisible[L.floor]) continue;
      const x = L.sx + osx, y = L.sy + osy;
      if (x < frustum.minX || x > frustum.maxX || y < frustum.minY || y > frustum.maxY) continue;
      let intensity = 0, canvas = null, dw = 0, dh = 0;
      switch (L.kind) {
        case 'window': {
          intensity = e.windowGlow;
          if (assets && assets.has('lighting/window_glow')) {
            if (intensity > 0.02) n += assets.drawSprite(ctx, 'lighting/window_glow', x, y, opts.zoom, { alpha: Math.min(1, intensity * 0.9), scaleX: L.scale, scaleY: L.scale });
            continue;
          }
          canvas = this.glow('round', warmColor); dw = 96 * L.scale; dh = 96 * L.scale; break;
        }
        case 'warm': intensity = e.warmPool * pulse; canvas = null; break;
        case 'neon': intensity = e.neonPool; canvas = null; break;
        case 'sign': intensity = e.signGlow * pulse; canvas = this.glow('round', signColor); dw = 110 * L.scale; dh = 110 * L.scale; break;
        case 'lamp': intensity = (cyber ? e.neonPool : e.warmPool) * pulse; canvas = null; break;
        default: break;
      }
      if (intensity <= 0.02) continue;
      if (canvas) {
        ctx.globalAlpha = Math.min(1, intensity);
        ctx.drawImage(canvas, x - dw / 2, y - dh / 2, dw, dh);
        ctx.globalAlpha = 1; n++;
        continue;
      }
      // pools from atlas masks
      const useNeon = (L.kind === 'neon') || (cyber && L.kind === 'lamp');
      const key = useNeon ? 'lighting/neon_pool' : 'lighting/warm_pool';
      if (assets && assets.has(key)) {
        n += assets.drawSprite(ctx, key, x, y, opts.zoom, { alpha: Math.min(1, intensity), scaleX: L.scale, scaleY: L.scale });
      } else {
        const c = this.glow('ellipse', useNeon ? neonColor : warmColor);
        ctx.globalAlpha = Math.min(1, intensity);
        ctx.drawImage(c, x - 128 * L.scale, y - 64 * L.scale, 256 * L.scale, 128 * L.scale);
        ctx.globalAlpha = 1; n++;
      }
    }

    // Cyberpunk wet asphalt reflections — mirrored/stretched neon glow on the road tiles
    if (cyber && opts.reflections && opts.reflections.length && !lod) {
      const k = Math.min(1, e.neonPool * 0.65) * pulse;
      const magenta = this.glow('ellipse', '#ff4cc6');
      const cyan = this.glow('ellipse', '#36e8ff');
      for (let i = 0; i < opts.reflections.length; i++) {
        const R = opts.reflections[i];
        const x = R.sx + osx, y = R.sy + osy;
        if (x < frustum.minX - 200 || x > frustum.maxX + 200 || y < frustum.minY - 100 || y > frustum.maxY + 100) continue;
        ctx.globalAlpha = k * R.a;
        ctx.drawImage(R.c === 0 ? magenta : cyan, x - R.w / 2, y - R.h / 2, R.w, R.h);
        n++;
      }
      ctx.globalAlpha = 1;
    }
    return n;
  }
}
