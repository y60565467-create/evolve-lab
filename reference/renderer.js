/**
 * renderer.js — main loop, compare modes, debug overlays, live metrics and the public controller.
 *
 *   import { initModularLab } from './engine/renderer.js';
 *   const lab = await initModularLab(document.getElementById('stage'));   // also sets window.__MODULAR_LAB
 *
 * Canvas 2D only. The backing store equals the CSS size (1 canvas px = 1 CSS px) so pixel art stays crisp
 * when the canvas uses `image-rendering: pixelated`.
 */

import { SCALE, worldToIso, floorBaseY } from './scale.js';
import { Camera2D, ZOOM_PRESETS } from './camera.js';
import { AssetManager } from './asset-manager.js';
import { BuildingSystem, FLOOR_MODES, CUTAWAY_MODES } from './building-system.js';
import { LightingSystem } from './lighting.js';
import { NavigationGrid } from './navigation.js';
import { InteractionManager, ACTOR_STATES } from './interaction.js';
import { LegacyPreviewRenderer } from './legacy-preview.js';

export const COMPARE_MODES = ['modular', 'split', 'threeway'];
export const TIMES_OF_DAY = ['morning', 'day', 'evening', 'night'];
const RING = 900;

export class ModularLabController {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.options = options;
    this.assets = new AssetManager(options.assetBase || './assets');
    this.lighting = new LightingSystem();
    this.buildings = new BuildingSystem(this.assets, this.lighting);
    this.nav = new NavigationGrid();
    this.interaction = null;
    this.camera = new Camera2D({ onClickWorld: (x, y) => this._onCanvasClick(x, y) });
    this.legacy = null;

    this.ready = false;
    this.paused = false;
    this.timeScale = 1;
    this.compareMode = 'modular';
    this.debug = { grid: false, collision: false, anchors: false, interaction: false, ruler: false };
    this.showLabels = true;
    this.clickToMove = true;
    this.followingThanwa = false;
    this.errors = [];

    // metrics
    this._dt = new Float32Array(RING);
    this._cpu = new Float32Array(RING);
    this._dc = new Float32Array(RING);
    this._obj = new Float32Array(RING);
    this._ri = 0;
    this._frames = 0;
    this._last = 0;
    this._raf = 0;
    this._frameBound = (t) => this._frame(t);
    this.stats = { drawCalls: 0, objects: 0, culled: 0, visibleBuildings: 0, totalBuildings: 1 };
    this.rc = {
      eff: 1, frustum: null, stats: this.stats, lighting: this.lighting, assets: this.assets,
      actors: [], focus: { inside: false, floor: 1 }, curInst: null,
    };
    this._tmp = { sx: 0, sy: 0 };
    this._scr = { x: 0, y: 0 };
    this._benchmark = null;
  }

  // ===================================================================== init
  async init() {
    await this.assets.load();
    await this.buildings.load(this.options.dataBase || './data');
    const bs = this.buildings;
    this.lighting.loadFromThemesData(bs.themes);
    this.lighting.setTheme(bs.theme);
    this.nav.bake(bs.building, bs.catalog, bs.getFurnitureInstances());
    this.interaction = new InteractionManager(bs, this.nav);
    this.interaction.resetActors();
    this.camera.attach(this.canvas);
    this._resize(true);
    this.focusBuilding();
    this._wire();
    this.ready = true;
    this.start();
    return this;
  }

  _wire() {
    this._onVis = () => { if (document.hidden) this._cancel(); else if (this.ready && !this.paused) this.start(); };
    document.addEventListener('visibilitychange', this._onVis);
    this._onErr = (e) => this._recordError(e.error || e.message || 'error');
    this._onRej = (e) => this._recordError(e.reason || 'unhandledrejection');
    window.addEventListener('error', this._onErr);
    window.addEventListener('unhandledrejection', this._onRej);
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(() => { this._resize(false); if (this.ready && (this.paused || !this._raf)) { try { this._render(); } catch (e) { this._recordError(e); } } });
      this._ro.observe(this.canvas);
    }
  }

  dispose() {
    this._cancel();
    document.removeEventListener('visibilitychange', this._onVis);
    window.removeEventListener('error', this._onErr);
    window.removeEventListener('unhandledrejection', this._onRej);
    this._ro?.disconnect();
    this.camera.detach();
  }

  _recordError(err) {
    if (this.errors.length < 30) this.errors.push(String(err && err.stack ? err.stack : err));
  }

  // ===================================================================== loop
  start() {
    if (this._raf || document.hidden) return;
    this._last = 0;
    this._raf = requestAnimationFrame(this._frameBound);
  }
  _cancel() { if (this._raf) cancelAnimationFrame(this._raf); this._raf = 0; }
  pause() { this.paused = true; this._cancel(); }
  resume() { this.paused = false; this.start(); }

  _frame(now) {
    this._raf = requestAnimationFrame(this._frameBound);
    if (document.hidden) return;
    const dtMs = this._last ? now - this._last : 16.7;
    this._last = now;
    const t0 = performance.now();
    try {
      this._simulate(Math.min(dtMs, 100) / 1000);
      this._render();
    } catch (e) {
      this._recordError(e);
    }
    const cpu = performance.now() - t0;
    const i = this._ri++ % RING;
    this._dt[i] = dtMs; this._cpu[i] = cpu; this._dc[i] = this.stats.drawCalls; this._obj[i] = this.stats.objects;
    this._frames++;
  }

  _simulate(dt) {
    const d = dt * this.timeScale;
    this.interaction.update(d);
    this.buildings.updateDoors(this.interaction.actorList);
    this.lighting.update(dt);
    this.camera.update(dt);
  }

  /** Deterministic sim advance without rendering (tests): runs `seconds` of simulation in 1/30 s steps. */
  advance(seconds = 1, step = 1 / 30) {
    let t = 0;
    while (t < seconds - 1e-9) {
      const d = Math.min(step, seconds - t);
      this.interaction.update(d);
      this.buildings.updateDoors(this.interaction.actorList);
      this.camera.update(d);
      t += d;
    }
    return this.getActor('thanwa');
  }

  /** Render a single frame synchronously (used by screenshot tooling) */
  renderNow() { this._simulate(0); this._render(); return this.stats; }

  // =================================================================== resize
  _resize(force) {
    const w = Math.max(2, Math.floor(this.canvas.clientWidth || this.canvas.width || 1280));
    const h = Math.max(2, Math.floor(this.canvas.clientHeight || this.canvas.height || 720));
    if (force || this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w; this.canvas.height = h;
    }
  }

  // ================================================================== render
  _panels(w) {
    switch (this.compareMode) {
      case 'split': { const half = Math.floor(w / 2); return [{ t: 'legacy', x: 0, w: half }, { t: 'modular', x: half, w: w - half }]; }
      case 'threeway': { const a = Math.floor(w / 3), b = Math.floor(w / 3); return [{ t: 'legacy', x: 0, w: a }, { t: 'prerender', x: a, w: b }, { t: 'modular', x: a + b, w: w - a - b }]; }
      default: return [{ t: 'modular', x: 0, w }];
    }
  }

  _render() {
    this._resize(false);
    const ctx = this.ctx, cv = this.canvas, W = cv.width, H = cv.height;
    const st = this.stats;
    st.drawCalls = 0; st.objects = 0; st.culled = 0;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = false;
    this.lighting.drawBackground(ctx, W, H);
    const panels = this._panels(W);
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i];
      if (p.t === 'modular') this._renderModular(p.x, p.w, H);
      else {
        if (!this.legacy) this.legacy = new LegacyPreviewRenderer();
        const th = this.buildings.themeId, tod = this.lighting.timeOfDay, z = this.camera.zoom;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        if (p.t === 'legacy') this.legacy.renderToRect(ctx, p.x, 0, p.w, H, th, tod, z);
        else this.legacy.renderPrerenderedCompare(ctx, p.x, 0, p.w, H, th, tod, z);
        st.drawCalls += 2;
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (panels.length > 1) this._drawPanelChrome(ctx, panels, H);
  }

  _renderModular(px, pw, ph) {
    const ctx = this.ctx, cam = this.camera, rc = this.rc, bs = this.buildings;
    cam.setViewport(pw, ph);
    cam.inputOffsetX = px;
    const eff = cam.getEffectiveZoom();
    rc.eff = eff;
    rc.frustum = cam.getFrustumBounds(160);
    rc.actors = this.interaction.actorList;
    const th = this.interaction.thanwa;
    rc.focus.inside = !!th && this.nav.isInsideBuilding(th.x, th.z);
    rc.focus.floor = th?.floor || (th && th.y > 4.6 ? 3 : th && th.y > 1.6 ? 2 : 1);

    ctx.save();
    ctx.beginPath(); ctx.rect(px, 0, pw, ph); ctx.clip();
    ctx.imageSmoothingEnabled = false;
    cam.applyTransform(ctx, px);
    bs.renderWorld(ctx, rc);

    // atmospheric grade (identity transform, clipped to panel)
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.stats.drawCalls += this.lighting.applyGrade(ctx, this.canvas.width, ph);

    cam.applyTransform(ctx, px);
    bs.renderEmissive(ctx, rc);
    if (this.debug.grid || this.debug.collision || this.debug.anchors || this.debug.interaction || this.debug.ruler) this._drawDebug(ctx, eff);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.showLabels) this._drawActorLabels(ctx, px, eff);
    ctx.restore();
  }

  _drawPanelChrome(ctx, panels, H) {
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    for (let i = 1; i < panels.length; i++) ctx.fillRect(panels[i].x - 1, 0, 2, H);
    const labels = { modular: 'โมดูลาร์พิกเซลอาร์ต (ระบบใหม่) • MODULAR PIXEL ART', legacy: 'ระบบเดิม • LEGACY PROCEDURAL' , prerender: 'WHOLE-BUILDING PRE-RENDERED' };
    ctx.font = 'bold 12px "Segoe UI", Tahoma, sans-serif';
    for (const p of panels) {
      if (p.t !== 'modular') continue;
      const text = labels.modular, tw = ctx.measureText(text).width + 22;
      ctx.fillStyle = 'rgba(13,18,30,0.86)'; ctx.fillRect(p.x + 12, 12, tw, 40);
      ctx.fillStyle = '#22c55e'; ctx.fillRect(p.x + 12, 12, 4, 40);
      ctx.fillStyle = '#f8fafc'; ctx.fillText(text, p.x + 24, 28);
      ctx.font = '11px "Segoe UI", Tahoma, sans-serif'; ctx.fillStyle = '#cbd5e1';
      ctx.fillText('Atlas sprites • MIP • theme/time/roof/floor toggles • interior sim', p.x + 24, 44);
    }
    void labels;
  }

  _drawActorLabels(ctx, px, eff) {
    if (eff < 0.45) return;
    const actors = this.interaction.actorList, cam = this.camera;
    ctx.font = `bold ${Math.max(10, Math.min(15, 11 * eff + 2))}px "Segoe UI", Tahoma, sans-serif`;
    ctx.textAlign = 'center';
    const labelH = SCALE.THANWA_HEIGHT_PX + 14;
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i];
      if (a.behavior === 'bench') continue;
      const p = worldToIso(a.x, a.y, a.z, this._tmp);
      const s = cam.isoToScreen(p.sx, p.sy - labelH, this._scr);
      const x = s.x + px;
      if (x < px - 40 || x > px + cam.viewportWidth + 40 || s.y < -20 || s.y > cam.viewportHeight + 40) continue;
      // hide label when actor is hidden inside an opaque floor/roof
      const actorFloor = a.floor || (a.y > 4.6 ? 3 : a.y > 1.6 ? 2 : 1);
      if ((actorFloor === 2 && !this.buildings.fs.showF2) || (actorFloor === 3 && !this.buildings.fs.showF3)) continue;
      if (!a.isPrimary && this.nav.isInsideBuilding(a.x, a.z) && !this.buildings.fs.interiorVisible[actorFloor]) continue;
      const text = a.isPrimary ? `${a.name} • ${a.state}${a.seatedFurnitureId ? ' (' + a.seatHeight + 'm)' : ''}` : a.name;
      const tw = ctx.measureText(text).width + 10;
      ctx.fillStyle = a.isPrimary ? 'rgba(0,119,95,0.88)' : 'rgba(19,38,54,0.78)';
      ctx.fillRect(x - tw / 2, s.y - 11, tw, 15);
      ctx.fillStyle = '#fff';
      ctx.fillText(text, x, s.y);
    }
    ctx.textAlign = 'start';
  }

  // ================================================================== debug
  _drawDebug(ctx, eff) {
    const bs = this.buildings, d = this.debug, nav = this.nav;
    const activeFloor = ['1', '2', '3'].includes(bs.floorMode) ? Number(bs.floorMode) : (this.interaction.thanwa?.floor || 1);
    const elev = floorBaseY(activeFloor);
    const lw = 1 / eff;
    ctx.save();
    ctx.lineWidth = lw;
    const P = (x, y, z) => worldToIso(x, y, z, this._tmp);

    if (d.collision) {
      const kinds = [[1, 'rgba(239,68,68,0.38)'], [2, 'rgba(250,204,21,0.45)'], [3, 'rgba(34,211,238,0.45)']];
      const step = nav.step, minX = nav.minX, minZ = nav.minZ;
      for (const [val, color] of kinds) {
        ctx.fillStyle = color; ctx.beginPath();
        for (let r = 0; r < nav.rows; r++) for (let c = 0; c < nav.cols; c++) {
          if (nav.getCell(activeFloor, c, r) !== val) continue;
          if (val === 1 && activeFloor > 1) { // skip outside-void on upper floors to keep them readable
            const x = minX + c * step, z = minZ + r * step;
            if (!nav.isInsideBuilding(x + 0.25, z + 0.25)) continue;
          }
          const x = minX + c * step, z = minZ + r * step;
          const a = P(x, elev, z); ctx.moveTo(a.sx, a.sy);
          const b = P(x + step, elev, z); ctx.lineTo(b.sx, b.sy);
          const c2 = P(x + step, elev, z + step); ctx.lineTo(c2.sx, c2.sy);
          const e = P(x, elev, z + step); ctx.lineTo(e.sx, e.sy);
          ctx.closePath();
        }
        ctx.fill();
      }
      // active path of every walking actor
      ctx.strokeStyle = '#34d399'; ctx.lineWidth = 2 * lw; ctx.beginPath();
      for (const a of this.interaction.actorList) {
        if (a.behavior === 'bench' || a.pathIndex >= a.path.length) continue;
        let p = P(a.x, a.y, a.z); ctx.moveTo(p.sx, p.sy);
        for (let i = a.pathIndex; i < a.path.length; i++) { p = P(a.path[i].x, a.path[i].y, a.path[i].z); ctx.lineTo(p.sx, p.sy); }
      }
      ctx.stroke(); ctx.lineWidth = lw;
    }

    if (d.grid) {
      ctx.strokeStyle = 'rgba(125,211,252,0.55)'; ctx.beginPath();
      const W = bs.blockW, Lg = bs.blockL;
      for (let x = 0; x <= W; x++) { const a = P(x, elev, 0); ctx.moveTo(a.sx, a.sy); const b = P(x, elev, Lg); ctx.lineTo(b.sx, b.sy); }
      for (let z = 0; z <= Lg; z++) { const a = P(0, elev, z); ctx.moveTo(a.sx, a.sy); const b = P(W, elev, z); ctx.lineTo(b.sx, b.sy); }
      ctx.stroke();
      // building footprint
      const b = bs.getBounds(); ctx.strokeStyle = 'rgba(250,204,21,0.9)'; ctx.lineWidth = 2 * lw; ctx.beginPath();
      let p = P(b.x, elev, b.z); ctx.moveTo(p.sx, p.sy);
      p = P(b.x + b.widthM, elev, b.z); ctx.lineTo(p.sx, p.sy);
      p = P(b.x + b.widthM, elev, b.z + b.lengthM); ctx.lineTo(p.sx, p.sy);
      p = P(b.x, elev, b.z + b.lengthM); ctx.lineTo(p.sx, p.sy);
      ctx.closePath(); ctx.stroke(); ctx.lineWidth = lw;
    }

    if (d.anchors) {
      ctx.strokeStyle = '#f43f5e'; ctx.fillStyle = '#f43f5e';
      const r = 4 / eff;
      for (const it of bs.items) {
        if (it.cat === 'wall' || it.cat === 'roof') continue;
        ctx.beginPath(); ctx.arc(it.sx, it.sy, r, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.moveTo(it.sx - 2 * r, it.sy); ctx.lineTo(it.sx + 2 * r, it.sy); ctx.moveTo(it.sx, it.sy - 2 * r); ctx.lineTo(it.sx, it.sy + 2 * r); ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(251,191,36,0.9)';
      for (const f of bs.getFurnitureInstances()) { // footprints
        const def = bs.getCatalogDef(f); if (!def) continue;
        const rot = (f.rotation || 0) % 180; let w = def.footprint[0], l = def.footprint[1]; if (rot === 90) { const t = w; w = l; l = t; }
        const x = f.position.x, z = f.position.z, y = f.position.y;
        ctx.beginPath(); let p = P(x - w / 2, y, z - l / 2); ctx.moveTo(p.sx, p.sy);
        p = P(x + w / 2, y, z - l / 2); ctx.lineTo(p.sx, p.sy); p = P(x + w / 2, y, z + l / 2); ctx.lineTo(p.sx, p.sy);
        p = P(x - w / 2, y, z + l / 2); ctx.lineTo(p.sx, p.sy); ctx.closePath(); ctx.stroke();
      }
      ctx.strokeStyle = '#38bdf8'; ctx.fillStyle = '#38bdf8';
      for (const a of this.interaction.actorList) {
        if (a.behavior === 'bench') continue;
        const p = P(a.x, a.y, a.z);
        ctx.beginPath(); ctx.arc(p.sx, p.sy, r, 0, Math.PI * 2); ctx.fill();
        ctx.strokeRect(p.sx - 14, p.sy - SCALE.THANWA_HEIGHT_PX, 28, SCALE.THANWA_HEIGHT_PX);
      }
    }

    if (d.interaction) {
      const r = 5 / eff;
      ctx.lineWidth = 1.5 * lw;
      ctx.strokeStyle = '#22c55e'; ctx.fillStyle = 'rgba(34,197,94,0.35)';
      for (const f of bs.getFurnitureInstances()) {
        if (!f.interactive) continue;
        const ap = this.interaction.approachPoint(f), ay = floorBaseY(ap.floor);
        const a = P(ap.x, ay, ap.z), c = P(f.position.x, f.position.y, f.position.z);
        ctx.beginPath(); ctx.moveTo(c.sx, c.sy); ctx.lineTo(a.sx, a.sy); ctx.stroke();
        ctx.beginPath(); ctx.arc(a.sx, a.sy, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        if (bs.isSeat(f)) {
          ctx.fillStyle = f.occupiedBy ? 'rgba(239,68,68,0.8)' : 'rgba(217,70,239,0.7)';
          ctx.beginPath(); ctx.arc(c.sx, c.sy - SCALE.CHAIR_SEAT_PX, r, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = 'rgba(34,197,94,0.35)';
        }
      }
      ctx.strokeStyle = '#3b82f6'; ctx.fillStyle = 'rgba(59,130,246,0.18)';
      for (const z of bs.getActivityZones()) {
        const y = z.anchor.y, bd = z.bounds;
        ctx.beginPath(); let p = P(bd.x0, y, bd.z0); ctx.moveTo(p.sx, p.sy);
        p = P(bd.x1, y, bd.z0); ctx.lineTo(p.sx, p.sy); p = P(bd.x1, y, bd.z1); ctx.lineTo(p.sx, p.sy); p = P(bd.x0, y, bd.z1); ctx.lineTo(p.sx, p.sy);
        ctx.closePath(); ctx.fill(); ctx.stroke();
      }
      ctx.strokeStyle = '#facc15'; ctx.fillStyle = '#facc15';
      for (const dr of this.nav.doors) for (const q of [dr.inside, dr.outside]) { const p = P(q.x, 0, q.z); ctx.beginPath(); ctx.arc(p.sx, p.sy, r, 0, Math.PI * 2); ctx.fill(); }
      if (this.nav.stairs) for (const q of [this.nav.stairs.bottom, this.nav.stairs.top]) { const p = P(q.x, q.y, q.z); ctx.fillStyle = '#22d3ee'; ctx.beginPath(); ctx.arc(p.sx, p.sy, r, 0, Math.PI * 2); ctx.fill(); }
      // zone labels
      ctx.fillStyle = '#e2e8f0'; ctx.font = `${11 / eff}px Tahoma, sans-serif`; ctx.textAlign = 'center';
      for (const z of bs.getActivityZones()) { const p = P(z.anchor.x, z.anchor.y, z.anchor.z); ctx.fillText(z.id, p.sx, p.sy + 14 / eff); }
      ctx.textAlign = 'start';
    }

    if (d.ruler) this._drawRuler(ctx, eff);
    ctx.restore();
  }

  _drawRuler(ctx, eff) {
    // Vertical scale bars on the sidewalk right of the entrance: base at world (12.6, 0, 8.8)
    const base = worldToIso(12.4, 0, 9.4);
    const bx = base.sx, by = base.sy;
    const bars = [
      { label: 'Chair seat 0.45 m (29 px)', m: SCALE.CHAIR_SEAT_M, color: '#d946ef', dx: 0 },
      { label: 'Thanwa 1.75 m (112 px)', m: SCALE.THANWA_HEIGHT_M, color: '#22c55e', dx: 34 },
      { label: 'Door 2.1 m (134 px)', m: SCALE.DOOR_HEIGHT_M, color: '#38bdf8', dx: 68 },
      { label: 'Floor 3.0 m (192 px)', m: SCALE.FLOOR_HEIGHT_M, color: '#f59e0b', dx: 102 },
    ];
    ctx.font = `bold ${12 / eff}px "Segoe UI", Tahoma, sans-serif`;
    ctx.lineWidth = 3 / eff;
    for (const b of bars) {
      const x = bx + b.dx, h = b.m * SCALE.PPM_Y;
      ctx.strokeStyle = b.color; ctx.fillStyle = b.color;
      ctx.beginPath(); ctx.moveTo(x, by); ctx.lineTo(x, by - h); ctx.stroke();
      ctx.lineWidth = 1.5 / eff; ctx.beginPath();
      for (let t = 0; t <= b.m + 1e-6; t += 0.25) { ctx.moveTo(x - 6, by - t * 64); ctx.lineTo(x + 6, by - t * 64); }
      ctx.stroke(); ctx.lineWidth = 3 / eff;
      ctx.fillText(`${b.m}m`, x + 8, by - h);
    }
    // legend (screen aligned under the bars)
    ctx.fillStyle = 'rgba(13,18,30,0.85)'; const lh = 16 / eff;
    ctx.fillRect(bx - 10, by + 8, 240 / eff + 90, lh * bars.length + 8);
    bars.forEach((b, i) => { ctx.fillStyle = b.color; ctx.fillText(b.label, bx - 4, by + 8 + lh * (i + 1)); });
    ctx.lineWidth = 1 / eff;
  }

  // ============================================================= click input
  _onCanvasClick(x, y) {
    if (!this.clickToMove || this.compareMode === 'legacy') return;
    const bs = this.buildings, it = this.interaction, th = it.thanwa;
    if (!th) return;
    const targetFloor = bs.floorMode === '1' || bs.floorMode === '2' || bs.floorMode === '3' ? Number(bs.floorMode) : (th.floor || 1);
    const planeY = floorBaseY(targetFloor);
    const w = this.camera.screenToWorld(x, y, planeY);
    // seat?
    let best = null, bd = 0.55;
    for (const f of bs.getFurnitureInstances()) {
      if (!bs.isSeat(f) || (f.floor ?? 1) !== targetFloor) continue;
      const d = Math.hypot(f.position.x - w.x, f.position.z - w.z);
      if (d < bd) { bd = d; best = f; }
    }
    if (best) { this.sitOnChair(best.id); return; }
    this.walkTo(targetFloor, w.x, w.z);
  }

  // ================================================================ PUBLIC API
  // ---- display
  setCompareMode(m) { if (COMPARE_MODES.includes(m)) { this.compareMode = m; return true; } return false; }
  setDebug(name, on) { if (name in this.debug) { this.debug[name] = !!on; return true; } return false; }
  toggleDebug(name) { if (name in this.debug) { this.debug[name] = !this.debug[name]; return this.debug[name]; } return null; }
  setZoomPreset(percent) { this.camera.setZoomPreset(percent); return this.camera.zoom; }
  setZoom(z) { this.camera.setZoom(z); return this.camera.zoom; }
  stepZoom(dir) { this.camera.stepZoom(dir); return this.camera.zoom; }
  getZoomPresets() { return ZOOM_PRESETS.map((z) => Math.round(z * 100)); }
  resetCamera() { this.followingThanwa = false; this.camera.reset(); return this.camera.getState(); }
  focusBuilding() {
    this.followingThanwa = false;
    const bs = this.buildings;
    if (bs.instances.length > 1) return this.focusAll();
    const f = bs.getPrimaryFocusIso();
    const fit = Math.min(this.canvas.width / 1750, this.canvas.height / 1300);
    const z = Math.max(0.5, Math.min(1, Math.round(fit * 8) / 8));
    this.camera.setDefaultFocus(f.sx, f.sy, z);
    this.camera.focusBuilding({ sx: f.sx, sy: f.sy }, z);
    return this.camera.getState();
  }
  focusAll() {
    const b = this.buildings.getGridBoundsIso();
    const w = b.maxX - b.minX, h = b.maxY - b.minY;
    const z = Math.max(this.camera.minZoom, Math.min(1, Math.min(this.canvas.width / w, this.canvas.height / h) * 0.94));
    this.camera.followTarget = null;
    this.camera.x = (b.minX + b.maxX) / 2; this.camera.y = (b.minY + b.maxY) / 2; this.camera.zoom = z;
    this.camera.setDefaultFocus(this.camera.x, this.camera.y, z);
    return this.camera.getState();
  }
  setPixelSnap(b) { this.camera.pixelSnap = !!b; }
  setIntegerZoom(b) { this.camera.integerZoom = !!b; }
  setMipEnabled(b) { this.assets.useMips = !!b; this.buildings._bakes.clear(); this.assets.clearCachedCanvases('bake:'); }
  setStaticCaching(b) { this.buildings.useBakes = !!b; }
  setLabels(b) { this.showLabels = !!b; }
  setClickToMove(b) { this.clickToMove = !!b; }
  setPaused(b) { b ? this.pause() : this.resume(); }
  setTimeScale(s) { this.timeScale = Math.max(0, Math.min(8, s)); }

  // ---- building
  setRoofOpen(open) { this.buildings.setRoofOpen(open); return this.buildings.roofOpen; }
  toggleRoof() { return this.setRoofOpen(!this.buildings.roofOpen); }
  setFloorMode(m) { return this.buildings.setFloorMode(m); }
  setCutaway(m) { return this.buildings.setCutaway(m); }
  setFurnitureVisible(on) { this.buildings.setFurnitureVisible(on); return this.buildings.furnitureVisible; }
  setTheme(id) {
    const ok = this.buildings.setTheme(id);
    if (ok) this.lighting.setTheme(this.buildings.theme);
    return ok;
  }
  setTimeOfDay(p) { return this.lighting.setTimeOfDay(p); }
  setBuildingCount(n) {
    const c = this.buildings.setBuildingCount(n);
    if (c > 1) this.focusAll(); else this.focusBuilding();
    return c;
  }

  // ---- characters
  focusThanwa(zoom = null) {
    const th = this.interaction.thanwa; if (!th) return false;
    this.camera.followTarget = null;
    const p = worldToIso(th.x, th.y, th.z);
    this.camera.x = p.sx; this.camera.y = p.sy - 56;
    if (zoom) this.camera.setZoom(zoom);
    if (this.followingThanwa) this.camera.followCharacter(th);
    return true;
  }
  followThanwa(on) {
    this.followingThanwa = !!on;
    if (on) this.camera.followCharacter(this.interaction.thanwa); else this.camera.stopFollow();
    return this.followingThanwa;
  }
  walkInside(id = 'thanwa') { return this.interaction.walkInside(id); }
  walkOutside(id = 'thanwa') { return this.interaction.walkOutside(id); }
  walkToCounter(id = 'thanwa') { return this.interaction.walkToCounter(id); }
  walkToWorkTable(id = 'thanwa') { return this.interaction.walkToWorkTable(id); }
  walkToZone(zoneId, id = 'thanwa') { return this.interaction.walkToZone(id, zoneId); }
  walkTo(floor, x, z, id = 'thanwa') { return this.interaction.walkTo(id, floor, x, z); }
  sitOnChair(furnitureId = null, id = 'thanwa', opts = {}) { return this.interaction.sitOnChair(id, furnitureId, opts); }
  /** Convenience: sit on the nearest free chair (UI "Sit on Chair") */
  sit(id = 'thanwa') { return this.interaction.sitOnChair(id, null); }
  standUp(id = 'thanwa') { return this.interaction.standUp(id); }
  /** Another citizen tries to take a chair: returns {ok:false, reason:'already_occupied'} if locked. */
  attemptSit(actorId, furnitureId, opts = { instant: true }) { return this.interaction.sitOnChair(actorId, furnitureId, opts); }
  testDoubleOccupancy(furnitureId = 'indoor_chair_1') { return this.interaction.testDoubleOccupancy(furnitureId); }
  setCharacterCount(n) { return this.interaction.setCharacterCount(n); }
  setAutonomous(on) { this.interaction.autonomous = !!on; }
  resetActors() { this.interaction.resetActors(); return this.getActors(); }

  /** Resolves when the actor reaches an IDLE/SIT/WORK state (uses simulation time via advance when stepped=true). */
  waitForSettled(id = 'thanwa', timeoutMs = 30000) {
    return new Promise((resolve) => {
      const t0 = performance.now();
      const tick = () => {
        const a = this.interaction.getActor(id);
        const done = a && (a.state === ACTOR_STATES.IDLE || a.state === ACTOR_STATES.SIT || a.state === ACTOR_STATES.WORK) && a.path.length === 0;
        if (done || performance.now() - t0 > timeoutMs) resolve(a ? a.summary() : null);
        else setTimeout(tick, 50);
      };
      tick();
    });
  }
  /** Synchronous: simulate until settled (no rendering) — handy for CDP tests. */
  settle(id = 'thanwa', maxSeconds = 40) {
    const a = this.interaction.getActor(id);
    let t = 0;
    while (t < maxSeconds) {
      this.advance(1 / 15, 1 / 30); t += 1 / 15;
      if (a && (a.state === ACTOR_STATES.IDLE || a.state === ACTOR_STATES.SIT || a.state === ACTOR_STATES.WORK) && a.path.length === 0) break;
    }
    return a ? a.summary() : null;
  }

  // ---- state / queries
  getActor(id = 'thanwa') { const a = this.interaction.getActor(id); return a ? a.summary() : null; }
  getActors() { return this.interaction.actorList.map((a) => a.summary()); }
  getFurniture(id) { const f = this.buildings.getFurnitureById(id); return f ? JSON.parse(JSON.stringify(f)) : null; }
  getFurnitureList() { return this.buildings.getFurnitureInstances().map((f) => ({ id: f.id, catalogId: f.catalogId, floor: f.floor ?? 1, x: f.position.x, y: f.position.y, z: f.position.z, rotation: f.rotation ?? 0, occupiedBy: f.occupiedBy, capacity: f.capacity, seatHeight: f.seatHeight, interactive: f.interactive, isSeat: this.buildings.isSeat(f) })); }
  getSeatIds(floor = null) { return this.getFurnitureList().filter((f) => f.isSeat && (floor === null || f.floor === floor)).map((f) => f.id); }
  getZones() { return this.buildings.getActivityZones().map((z) => ({ id: z.id, floor: z.floor, anchor: z.anchor, bounds: z.bounds })); }
  getJobRoles() { return this.buildings.getJobRoles().map((r) => r.id); }
  getSnapshot() { return this.buildings.getSnapshot(this.interaction.actorList); }
  getLockTest() { return this.interaction.lastLockTest; }
  getEvents() { return this.interaction.events.slice(); }
  getState() {
    return {
      ready: this.ready, compareMode: this.compareMode, debug: { ...this.debug },
      timeOfDay: this.lighting.timeOfDay, ...this.buildings.getState(),
      camera: this.camera.getState(), followingThanwa: this.followingThanwa,
      mip: this.assets.lastMipUsed, useMips: this.assets.useMips, characters: this.interaction.actorList.length,
      errors: this.errors.length,
    };
  }
  getErrors() { return this.errors.slice(); }

  // ---- metrics
  getMetrics() {
    const n = Math.min(this._frames, 60), ring = RING;
    let dt = 0, cpu = 0;
    for (let k = 0; k < n; k++) { const i = (this._ri - 1 - k + ring * 4) % ring; dt += this._dt[i]; cpu += this._cpu[i]; }
    const frameMs = n ? dt / n : 0, cpuMs = n ? cpu / n : 0;
    const mem = this.assets.getMemoryStats();
    const heap = performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null;
    return {
      fps: frameMs ? Math.round(1000 / frameMs * 10) / 10 : 0,
      frameMs: Math.round(frameMs * 100) / 100,
      cpuMs: Math.round(cpuMs * 100) / 100,
      drawCalls: this.stats.drawCalls, objects: this.stats.objects, culled: this.stats.culled,
      visibleBuildings: this.stats.visibleBuildings, totalBuildings: this.stats.totalBuildings,
      actors: this.interaction ? this.interaction.actorList.length : 0,
      heapMB: heap === null ? null : Math.round(heap * 10) / 10,
      textureMB: mem.totalTextureMB, atlasMB: mem.atlasMB, cacheMB: mem.cacheMB,
      mip: mem.activeMip, zoom: Math.round(this.camera.getEffectiveZoom() * 1000) / 1000,
      frames: this._frames, canvas: [this.canvas.width, this.canvas.height],
    };
  }

  /**
   * Real measured benchmark. Applies scenario, warms up, then samples real rAF frame intervals + per-frame
   * CPU time for `durationMs`. NOTE: rAF is vsync-capped (usually 60 Hz) so `fps` can't exceed the display
   * rate; `cpuMs` (JS render time per frame) is the uncapped cost indicator.
   */
  runBenchmark(opts = {}) {
    const { buildings = 1, characters = 5, durationMs = 4000, warmupMs = 1000, zoom = null, label = '' } = opts;
    this.setBuildingCount(buildings);
    this.setCharacterCount(characters);
    if (zoom) this.camera.setZoom(zoom);
    return new Promise((resolve) => {
      const start = performance.now();
      const startFrames = this._frames;
      const collect = () => {
        const now = performance.now();
        if (now - start < warmupMs + durationMs) { setTimeout(collect, 50); return; }
        const total = this._frames - startFrames;
        const want = Math.min(total, RING - 1);
        const sampleN = Math.max(1, Math.min(want, Math.round(durationMs / 16)));
        const dts = [], cpus = [], dcs = [], objs = [];
        for (let k = 0; k < Math.min(sampleN * 2, want); k++) {
          const i = (this._ri - 1 - k + RING * 4) % RING;
          dts.push(this._dt[i]); cpus.push(this._cpu[i]); dcs.push(this._dc[i]); objs.push(this._obj[i]);
        }
        const stat = (a) => { const s = a.slice().sort((x, y) => x - y); const sum = a.reduce((p, c) => p + c, 0); return { avg: sum / a.length, min: s[0], max: s[s.length - 1], p95: s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] }; };
        const d = stat(dts), c = stat(cpus), dc = stat(dcs), ob = stat(objs);
        const r2 = (v) => Math.round(v * 100) / 100;
        const m = this.getMetrics();
        resolve({
          label, buildings, characters: this.interaction.actorList.length, canvas: [this.canvas.width, this.canvas.height], zoom: m.zoom,
          samples: dts.length,
          frameMs: { avg: r2(d.avg), min: r2(d.min), p95: r2(d.p95), max: r2(d.max) },
          cpuMs: { avg: r2(c.avg), min: r2(c.min), p95: r2(c.p95), max: r2(c.max) },
          fps: r2(1000 / d.avg), fpsFromCpuMs: r2(1000 / Math.max(0.01, c.avg)),
          drawCalls: Math.round(dc.avg), objects: Math.round(ob.avg), visibleBuildings: m.visibleBuildings,
          heapMB: m.heapMB, textureMB: m.textureMB,
          note: 'frameMs = real rAF interval (vsync-capped); cpuMs = JS update+render time per frame',
        });
      };
      setTimeout(collect, warmupMs + 50);
    });
  }
}

export async function initModularLab(canvas, options = {}) {
  const lab = new ModularLabController(canvas, options);
  window.__MODULAR_LAB = lab;
  lab.ready = false;
  lab.readyPromise = lab.init().then(() => lab).catch((e) => { lab._recordError(e); throw e; });
  await lab.readyPromise;
  return lab;
}

export { ZOOM_PRESETS, FLOOR_MODES, CUTAWAY_MODES };
