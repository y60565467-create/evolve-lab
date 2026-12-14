/**
 * legacy-preview.js — Faithful lightweight port of EVOLVE-LAB's legacy procedural Pixel Brew
 * Derived read-only from F:\evolve-lab\frontend\live-pixel.js for Side-by-Side Legacy vs Modular
 * and 3-Way Technology Compare modes (zero modification to production files).
 */

const LEGACY_PENS = [
  ['#fff7e5', '#c2d4db', '#263c55', '#416494', '#a1b6c5', '#fcead7', '#f39952'], // modern
  ['#ffedbf', '#daaa84', '#563443', '#b64c36', '#d47043', '#f9e2a1', '#ffad54'], // cozy
  ['#ffe7c9', '#d09f83', '#422936', '#993f3c', '#4a536d', '#ffe0ba', '#fe7463'], // japanese
  ['#516184', '#38446a', '#171831', '#ae418b', '#313054', '#3de9fd', '#ff54ba'], // cyberpunk
];

const THEME_TO_IDX = { modern: 0, cozy: 1, japanese: 2, cyberpunk: 3 };
const PERIOD_TO_IDX = { morning: 0, day: 0, evening: 1, night: 2 };

export class LegacyPreviewRenderer {
  constructor() {
    this.offscreen = document.createElement('canvas');
    this.offscreen.width = 760;
    this.offscreen.height = 540;
    this.g = this.offscreen.getContext('2d', { alpha: false });
    this._cacheKey = '';
    this._thanwaCanvas = null;
    this._thanwaKey = '';
  }

  _paintWorld(themeName = 'modern', timeOfDay = 'day') {
    const themeIdx = THEME_TO_IDX[themeName] ?? 0;
    const period = PERIOD_TO_IDX[timeOfDay] ?? 0;
    const key = `${themeIdx}:${period}`;
    if (this._cacheKey === key) return;
    this._cacheKey = key;

    const g = this.g;
    const W = this.offscreen.width;
    const H = this.offscreen.height;
    const ink = '#202337';
    const round = Math.round;
    let seed = 899;

    const night = period === 2;
    const cyber = themeIdx === 3;
    const japan = themeIdx === 2;
    const warm = themeIdx === 1;
    const [wall, shade, trim, accent, roof, shine, neon] = LEGACY_PENS[themeIdx];

    const rand = (n) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * n);
    };
    const box = (x, y, w, h, c) => {
      g.fillStyle = c;
      g.fillRect(round(x), round(y), round(w), round(h));
    };
    const line = (x, y, X, Y, c, t = 1) => {
      const n = Math.max(Math.abs(X - x), Math.abs(Y - y), 1);
      for (let i = 0; i <= n; i++) box(x + ((X - x) * i) / n, y + ((Y - y) * i) / n, 1, t, c);
    };
    const face = (d, u, y, w, h, c) => {
      for (let i = 0; i < w; i++) box(d * (u + i), -Math.floor((u + i) / 2) - y - h, 1, h, c);
    };
    const flat = (x, z, w, l, c) => {
      for (let i = 0; i < (w + l) / 2; i++) {
        const a = Math.max(-2 * i, 2 * i - 2 * l);
        const b = Math.min(2 * i, 2 * w - 2 * i);
        box(x - z + a, (x + z) / 2 + i, b - a + 2, 1, c);
      }
    };
    const local = (x, y, fn) => {
      g.save();
      g.translate(round(x), round(y));
      fn();
      g.restore();
    };
    const on = (x, z, fn) => local(x - z, (x + z) / 2, fn);
    const glow = (x, y, r, color) => {
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, color);
      grad.addColorStop(1, '#00000000');
      box(x - r, y - r, 2 * r, 2 * r, grad);
    };
    const blob = (x, y, r, h, c) => {
      for (let i = -h; i <= h; i++) {
        const dx = round(r * Math.sqrt(Math.max(0, 1 - (i * i) / (h * h))));
        box(x - dx, y + i, 2 * dx + 1, 1, c);
      }
    };
    const leaves = (x, y, r, pink = false) => {
      const palette = pink
        ? ['#733c62', '#ac5977', '#e47f9b', '#ffb3c1', '#ffe0d7']
        : cyber
        ? ['#171f40', '#18405b', '#206b78', '#2caa99', '#80e6c1']
        : ['#173e46', '#28604a', '#559044', '#92bf49', '#d9df67'];
      blob(x, y, r, Math.ceil(0.72 * r), palette[0]);
      for (let j = 1; j <= 4; j++) {
        for (let i = 0; i < r * 2; i++) {
          const dx = rand(2 * r) - r;
          const dy = rand(r) - r * 0.55;
          if (dx * dx + dy * dy > r * r * 0.93) continue;
          const a = x + dx - j * 0.45;
          const b = y + dy - j * r * 0.13;
          if (j > 2 && dy > r * (0.7 - j * 0.15)) continue;
          box(a, b, rand(4) + 1, rand(3) + 1, palette[j]);
        }
      }
    };
    const tree = (x, z, pink) => {
      on(x, z, () => {
        blob(11, 3, 38, 13, '#23394d45');
        for (const a of [-1, 1]) {
          line(0, -25, 19 * a, -51, ink, 5);
          line(0, -26, 19 * a, -52, '#764837', 3);
        }
        box(-4, -52, 9, 52, ink);
        box(-3, -51, 6, 51, '#794532');
        box(-3, -28, 2, 26, '#c18450');
        blob(0, -63, 36, 22, '#243646');
        for (let i = 0; i < 20; i++) {
          const a = i * 2.4;
          const r = 30 * Math.sqrt(i / 20);
          leaves(Math.cos(a) * r, -61 + Math.sin(a) * r * 0.53, 11 + rand(5), pink);
        }
        leaves(6, -65, 15, pink);
        leaves(-11, -66, 14, pink);
        leaves(-5, -80, 16, pink);
      });
    };
    const planter = (x, y, w = 18) => {
      box(x - w / 2, y - 8, w, 9, ink);
      box(x - w / 2 + 1, y - 7, w - 2, 7, shade);
      box(x - w / 2 + 1, y - 7, w / 2, 7, wall);
      for (let i = 0; i < w - 3; i += 6) leaves(x - w / 2 + i + 3, y - 11, 6);
    };
    const pane = (d, u, y, w, h, shop) => {
      const f = (a, b, l, t, c) => face(d, u + a, y + b, l, t, c);
      f(-2, -2, w + 4, h + 4, trim);
      f(0, 0, w, h, ink);
      f(2, 2, w - 4, h - 4, night ? '#ad5843' : shop ? '#875948' : '#56657a');
      f(2, h - 10, w - 4, 8, night ? '#ffd083' : '#c9a37c');
      if (shop) {
        f(2, 2, w - 4, 9, '#95543a');
        f(2, 11, w - 4, 2, '#ffdba3');
      } else {
        f(4, 3, w - 8, 10, '#abbaae');
        f(6, 9, w - 12, 5, '#f6dcaf');
      }
      const a = Math.floor(w * 0.65);
      f(a, h - 12, 1, 11, ink);
      f(a - 4, h - 16, 9, 1, '#ffec97');
      if (night) glow(d * (u + a), -(u + a) / 2 - y - h + 16, 23, '#ffba54d9');
      f(2, 2, w - 4, h - 4, night ? '#ffad4522' : '#81d9fa42');
      if (japan) for (let i = 6; i < w; i += 6) f(i, 0, 1, h, trim);
      f(0, h - 8, w, 2, ink);
      f(0, 0, w, 2, ink);
    };
    const facade = (d, w) => {
      const f = (...args) => face(d, ...args);
      f(0, 0, w, 151, ink);
      f(2, 3, w - 4, 145, d < 0 ? wall : shade);
      f(1, 2, w - 2, 5, trim);
      for (const y of [0, 74]) {
        f(1, y + 63, w - 1, 10, '#31284244');
        for (let u = 6; u < w - 12; u += 44) {
          if (y === 0 && u === 6 && d === -1) {
            f(6, 1, 40, 57, trim);
            f(10, 3, 32, 53, ink);
            f(12, 9, 28, 44, night ? '#ffb76c' : '#715446');
            f(13, 10, 26, 41, '#60909b55');
            f(22, 5, 2, 47, ink);
            f(16, 21, 2, 8, '#ffd272');
          } else {
            pane(d, u, y + 9, 38, 48, !y);
          }
        }
        f(1, y + 59, w - 2, 3, trim);
        f(0, y + 71, w, 3, trim);
        f(1, y + 74, w - 1, 3, wall);
      }
      if (d === 1) f(0, 0, w, 150, '#14194028');
      if (cyber) {
        f(1, 68, w - 2, 2, neon);
        f(1, 146, w - 2, 2, shine);
      }
      f(4, 79, w - 8, 20, '#69cde54a');
      for (let i = 4; i < w - 4; i += 22) f(i, 76, 2, 23, trim);
      f(4, 98, w - 8, 2, trim);
      if (d === -1) {
        for (let i = 0; i < w - 6; i++) {
          const col = Math.floor(i / 10) % 2 ? accent : cyber ? shine : '#fff3cf';
          line(-4 - i, -68 - Math.floor(i / 2), -16 - i, -54 - Math.floor(i / 2), col, 2);
          box(-16 - i, -53 - Math.floor(i / 2), 1, 5, col);
        }
      }
      for (const i of [23, w - 20]) planter(d * i, -i / 2 - 79, 23);
    };
    const drawRoof = () => {
      const w = 184;
      const h = 140;
      local(0, -151, () => {
        flat(-w, -h, w, h, trim);
        if (warm || japan) {
          const base = japan ? '#383c54' : '#963e37';
          const tile = japan ? '#565f78' : '#cf5a3c';
          for (let u = 0; u <= h; u++) {
            const x = u - 184;
            const y = -92 - u / 2;
            const lift = Math.min(u, h - u) * 0.55;
            line(x, y - lift, u, -u / 2 - lift, u < 70 ? tile : base, 3);
            if (u % 7 === 0) line(x, y - lift, u, -u / 2 - lift, ink, 1);
          }
          line(-120, -168, 76, -70, ink, 5);
          line(-120, -169, 76, -71, roof, 3);
        } else {
          flat(-w + 5, -h + 5, w - 10, h - 10, roof);
          for (const d of [-1, 1]) {
            const len = d < 0 ? w : h;
            face(d, 0, -2, len, 6, wall);
            face(d, 0, -4, len, 2, trim);
            for (let i = 0; i < len; i += 20) face(d, i, 4, 2, 15, trim);
            face(d, 0, 18, len, 2, ink);
          }
          on(-105, -72, () => {
            face(-1, 0, 0, 46, 28, shade);
            face(1, 0, 0, 38, 28, wall);
            face(-1, 7, 0, 18, 24, trim);
            face(-1, 9, 1, 14, 21, accent);
            local(0, -29, () => flat(-47, -39, 49, 41, trim));
          });
        }
      });
    };
    const patio = (x, z) => {
      on(x, z, () => {
        blob(5, 1, 21, 5, '#382b3b40');
        for (const d of [-1, 1]) {
          local(d * 16, 3, () => {
            box(-5, -23, 11, 12, trim);
            box(-4, -21, 9, 8, accent);
            box(-5, -12, 1, 12, ink);
            box(5, -12, 1, 12, ink);
            box(-6, -12, 13, 3, '#cf793f');
          });
        }
        box(-1, -20, 3, 21, trim);
        blob(0, -18, 13, 5, trim);
        blob(0, -20, 13, 5, '#e89850');
      });
    };
    const lamp = (x, z) => {
      on(x, z, () => {
        box(-4, -4, 9, 5, ink);
        box(-2, -56, 5, 54, ink);
        box(-6, -70, 13, 15, ink);
        box(-4, -69, 9, 12, night ? '#fffab0' : '#ffe9a7');
        if (period) glow(0, -62, 34, '#ffb33799');
      });
    };

    // Paint background road + sidewalk + cafe
    g.setTransform(1, 0, 0, 1, W * 0.52, H * 0.72);
    box(-W, -H, W * 2, H * 2, cyber ? '#283252' : '#526277');
    // Sidewalk slab
    flat(-310, -250, 390, 330, ink);
    local(0, -4, () => {
      flat(-310, -250, 390, 330, cyber ? '#526080' : '#dfd0bb');
      for (let i = 0; i < 380; i += 24) {
        for (let j = 0; j < 320; j += 24) {
          const c = cyber ? ['#58627a', '#616988'] : ['#e3d5be', '#d9cbb9'];
          flat(-310 + i, -250 + j, 22, 22, c[(i + j) % 2]);
        }
      }
      flat(-310, 68, 390, 3, '#e7ab54');
      flat(68, -250, 3, 330, '#e7ab54');
    });

    // Legacy Café (sealed monolithic block — no openable roof / no interior!)
    local(0, -4, () => {
      flat(-186, -140, 206, 162, '#0b21354d');
      flat(-190, -145, 196, 152, trim);
      facade(-1, 184);
      facade(1, 140);
      drawRoof();
      // Hanging sign
      local(35, -88, () => {
        box(-2, -19, 4, 15, ink);
        box(-15, -10, 31, 27, ink);
        box(-14, -9, 29, 25, cyber ? neon : '#fff4ca');
        box(-13, -8, 27, 23, accent);
        box(-7, 1, 13, 7, shine);
        if (night || cyber) glow(0, 0, 32, cyber ? '#ec52ed66' : '#ffaa343b');
      });
      for (const x of [-159, -98]) patio(x, 26);
      for (const x of [-184, -60, -4]) on(x, 7, () => planter(0, 0, 20));
      tree(-207, 46, japan);
      tree(46, -109, japan);
      lamp(49, -30);
      lamp(-177, 53);
    });

    // Fast Canvas 2D atmospheric tint (avoids slow per-frame getImageData)
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (period === 1) {
      g.fillStyle = 'rgba(255, 150, 75, 0.18)';
      g.fillRect(0, 0, W, H);
    } else if (period === 2) {
      g.fillStyle = cyber ? 'rgba(15, 22, 58, 0.45)' : 'rgba(18, 26, 62, 0.52)';
      g.fillRect(0, 0, W, H);
    }

    // Legacy Thanwa 48px standing sprite outside door (demonstrates no interior access)
    const tx = W * 0.52 - 58;
    const ty = H * 0.72 + 24;
    g.fillStyle = 'rgba(20, 20, 35, 0.35)';
    g.fillRect(tx - 8, ty - 2, 16, 4);
    g.fillStyle = '#201d2c';
    g.fillRect(tx - 6, ty - 42, 12, 40);
    g.fillStyle = '#4d6b57';
    g.fillRect(tx - 5, ty - 30, 10, 16);
    g.fillStyle = '#25324a';
    g.fillRect(tx - 5, ty - 14, 4, 12);
    g.fillRect(tx + 1, ty - 14, 4, 12);
    g.fillStyle = '#f5cfb8';
    g.fillRect(tx - 4, ty - 39, 8, 9);
    g.fillStyle = '#2f221b';
    g.fillRect(tx - 5, ty - 42, 10, 5);
  }

  /**
   * Render legacy procedural preview into target rect on main canvas.
   */
  renderToRect(ctx, rx, ry, rw, rh, themeName = 'modern', timeOfDay = 'day', zoom = 1) {
    this._paintWorld(themeName, timeOfDay);
    ctx.save();
    ctx.beginPath();
    ctx.rect(rx, ry, rw, rh);
    ctx.clip();

    ctx.fillStyle = '#1b2636';
    ctx.fillRect(rx, ry, rw, rh);

    const srcW = this.offscreen.width;
    const srcH = this.offscreen.height;
    const baseFit = Math.min(rw / srcW, rh / srcH);
    const scale = baseFit * Math.max(0.6, Math.min(2.2, zoom / 0.75));
    const dw = Math.round(srcW * scale);
    const dh = Math.round(srcH * scale);
    const dx = Math.round(rx + (rw - dw) * 0.5);
    const dy = Math.round(ry + (rh - dh) * 0.5);

    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.offscreen, dx, dy, dw, dh);

    // Subtle badge overlay
    this._drawBadge(
      ctx,
      rx + 12,
      ry + 12,
      'LEGACY: Procedural Canvas 2D (live-pixel.js)',
      'Sealed 3000×1800 flat bitmap • No interior • No openable roof • Fixed 48px actor',
      '#b45309'
    );

    ctx.restore();
  }

  /**
   * Render simulated "Whole-Building Pre-rendered PNG" comparison panel for 3-Way Tech Compare mode.
   */
  renderPrerenderedCompare(ctx, rx, ry, rw, rh, themeName = 'modern', timeOfDay = 'day', zoom = 1) {
    this._paintWorld(themeName, timeOfDay);
    ctx.save();
    ctx.beginPath();
    ctx.rect(rx, ry, rw, rh);
    ctx.clip();

    ctx.fillStyle = '#181e2c';
    ctx.fillRect(rx, ry, rw, rh);

    // Draw slightly blurred/upscaled whole-building bitmap to illustrate pre-rendered baked limitations
    const srcW = this.offscreen.width;
    const srcH = this.offscreen.height;
    const baseFit = Math.min(rw / srcW, rh / srcH);
    const scale = baseFit * Math.max(0.6, Math.min(2.2, zoom / 0.75));
    const dw = Math.round(srcW * scale);
    const dh = Math.round(srcH * scale);
    const dx = Math.round(rx + (rw - dw) * 0.5);
    const dy = Math.round(ry + (rh - dh) * 0.5);

    ctx.imageSmoothingEnabled = true; // baked PNGs blur on zoom
    ctx.drawImage(this.offscreen, dx, dy, dw, dh);

    // Draw dashed bounding box around static baked PNG silhouette
    ctx.strokeStyle = 'rgba(248, 113, 113, 0.8)';
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 2;
    ctx.strokeRect(dx + dw * 0.18, dy + dh * 0.14, dw * 0.64, dh * 0.68);
    ctx.setLineDash([]);

    this._drawBadge(
      ctx,
      rx + 12,
      ry + 12,
      'APPROACH 2: Whole-Building Pre-rendered PNG',
      '1 giant PNG per theme/time • High VRAM • Cannot open roof / hide walls / rearrange furniture',
      '#991b1b'
    );

    ctx.restore();
  }

  _drawBadge(ctx, x, y, title, subtitle, accentColor) {
    ctx.save();
    ctx.font = 'bold 12px "Segoe UI", Tahoma, sans-serif';
    const tw = Math.max(ctx.measureText(title).width, 280) + 22;
    ctx.fillStyle = 'rgba(13, 18, 30, 0.86)';
    ctx.fillRect(x, y, tw, 40);
    ctx.fillStyle = accentColor;
    ctx.fillRect(x, y, 4, 40);
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(title, x + 12, y + 16);
    ctx.font = '11px "Segoe UI", Tahoma, sans-serif';
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(subtitle, x + 12, y + 32);
    ctx.restore();
  }
}
