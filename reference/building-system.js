/**
 * building-system.js — data-driven building loader, state (roof / floor / cutaway / furniture / theme),
 * static draw-record generation, offscreen static-layer caching and chunked building-grid cloning.
 *
 * Data: data/buildings/pixel-brew.json + data/themes.json + data/furniture.json (read-only).
 * Coordinates: meters, worldToIso(x,y,z). Sprites are drawn at iso(x,y,z) - anchor.
 */

import { SCALE, worldToIso, floorBaseY } from './scale.js';
import { RENDER_LAYER as L, LAYER_COUNT, DrawQueue } from './depth-sort.js';

export const FLOOR_MODES = ['all', '1', '2', '3', 'roof'];
export const CUTAWAY_MODES = ['auto', 'hide', 'show'];
export const THEME_IDS = ['modern', 'cozy', 'japanese', 'cyberpunk'];
const FADE_ALPHA = 0.14;
const NON_FURNITURE_CATEGORIES = new Set(['vegetation', 'decoration']);

const WALL_LAYERS = {
  1: { back: L.F1_BACK_WALLS, front: L.F1_FRONT_WALLS },
  2: { back: L.F2_BACK_WALLS, front: L.F2_FRONT_WALLS },
  3: { back: L.F3_BACK_WALLS, front: L.F3_FRONT_WALLS },
};

export class BuildingSystem {
  constructor(assets, lighting = null) {
    this.assets = assets;
    this.lighting = lighting;
    this.building = null;
    this.themes = null;
    this.catalog = {};
    this.theme = null;
    this.themeId = 'modern';

    // user-controlled state
    this.roofOpen = false;
    this.floorMode = 'all';
    this.cutaway = 'auto';
    this.furnitureVisible = true;

    this.furniture = [];            // live instances (state: occupiedBy ...)
    this._furnById = new Map();
    this.zones = [];
    this._zoneById = new Map();
    this.characters = [];
    this.doorOpen = {};
    this.doorDefs = [];

    // static draw records (building-local)
    this.items = [];
    this.lights = [];
    this.reflections = [];
    this.ground = { foundation: [], f1: [], f2: [], f3: [] };
    this.groundBounds = {};
    this.bounds = { minX: -840, minY: -430, maxX: 900, maxY: 840 };

    // instances (building grid)
    this.instances = [];
    this.chunks = [];
    this.visMask = new Uint8Array(1);
    this.blockW = 14; this.blockL = 12;

    // caches
    this._bakes = new Map();
    this._tmp = { sx: 0, sy: 0 };
    this._opt = { alpha: 1, flipX: false, scaleX: 1, scaleY: 1 };
    this.fs = {
      showF1: true, showF2: true, showF3: true, showRoof: true,
      alpha: new Float32Array(LAYER_COUNT).fill(1),
      interiorVisible: [false, true, false, false],
      key: '',
    };
    this.queue = new DrawQueue(2048);
    this.bakeQueue = new DrawQueue(1024);
    this._groundTok = { f1: { name: 'f1' }, f2: { name: 'f2' }, f3: { name: 'f3' } };
    this.useBakes = true;
    this.stats = { bakeBuilds: 0, bakeDraws: 0 };

    this._fnGround = (ctx, slot, rc) => this._drawGroundNamed(ctx, slot.customData.name, rc);
    this._fnShadow = (ctx, slot, rc) => this._drawActorShadow(ctx, slot.customData, rc);
    this._fnRoofFallback = null;
  }

  // ------------------------------------------------------------------ load
  async load(dataBase = './data') {
    const j = async (p) => {
      const r = await fetch(`${dataBase}/${p}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status} loading ${dataBase}/${p}`);
      return r.json();
    };
    const [building, themes, furniture] = await Promise.all([j('buildings/pixel-brew.json'), j('themes.json'), j('furniture.json')]);
    this.init(building, themes, furniture);
    return this;
  }

  init(building, themes, furnitureCatalog) {
    this.building = building;
    this.themes = themes;
    this.catalog = furnitureCatalog.items || {};
    this.blockW = building.block?.widthM ?? 14;
    this.blockL = building.block?.lengthM ?? 12;
    this.furniture = JSON.parse(JSON.stringify(building.furniture || []));
    this._furnById.clear();
    for (const f of this.furniture) { f.occupiedBy = null; this._furnById.set(f.id, f); }
    this.zones = building.activityZones || [];
    this._zoneById.clear();
    for (const z of this.zones) this._zoneById.set(z.id, z);
    this.characters = building.characters || [];
    this.doorDefs = building.floor_1?.doors || [];
    for (const d of this.doorDefs) this.doorOpen[d.id] = false;
    this.themeId = themes.defaultTheme || 'modern';
    this.theme = themes.themes[this.themeId];
    this.setBuildingCount(1);
    this.rebuildStatic();
  }

  // --------------------------------------------------------------- getters
  getFurnitureInstances() { return this.furniture; }
  getFurnitureById(id) { return this._furnById.get(id) || null; }
  getZone(id) { return this._zoneById.get(id) || null; }
  getActivityZones() { return this.zones; }
  getCharacterConfigs() { return this.characters; }
  getJobRoles() { return this.building?.jobRoles || []; }
  getCatalogDef(inst) { return this.catalog[inst.catalogId] || null; }
  getThemeIds() { return Object.keys(this.themes?.themes || {}); }
  getBounds() { return this.building?.buildingBounds || { x: 2, z: 2, widthM: 8, lengthM: 6 }; }

  isSeat(f) {
    const def = this.getCatalogDef(f);
    if (!def || !f.interactive) return false;
    return def.category === 'seating' && (f.actions || []).includes('sit') && (f.capacity ?? 1) >= 1;
  }

  /** Centre of the primary building in iso px (camera focus) */
  getPrimaryFocusIso() { return { sx: 64, sy: 214 }; }

  // ------------------------------------------------------------- settings
  setTheme(id) {
    if (!this.themes?.themes[id]) return false;
    this.themeId = id; this.theme = this.themes.themes[id];
    this.rebuildStatic();
    this._bakes.clear(); this.assets.clearCachedCanvases('bake:');
    this.lighting?.setTheme(this.theme);
    return true;
  }
  setRoofOpen(b) { this.roofOpen = !!b; }
  setFloorMode(m) { if (FLOOR_MODES.includes(String(m))) { this.floorMode = String(m); return true; } return false; }
  setCutaway(m) { if (CUTAWAY_MODES.includes(m)) { this.cutaway = m; return true; } return false; }
  setFurnitureVisible(b) { this.furnitureVisible = !!b; }

  // -------------------------------------------------------- static records
  _resolveTileKey(tile) {
    const t = this.theme;
    if (tile.startsWith('theme:')) return t[tile.slice(6)] || 'terrain/floor_hardwood';
    switch (tile) {
      case 'terrain/road_asphalt': return t.roadTile || tile;
      case 'terrain/sidewalk_stone': return t.sidewalkTile || tile;
      case 'terrain/patio_stone': return t.patioTile || tile;
      default: return tile;
    }
  }

  _expandTiles(list, y, skipCell = null) {
    const m = new Map();
    for (const t of list) {
      const key = this._resolveTileKey(t.tile);
      for (let z = t.z0; z < t.z1; z++) for (let x = t.x0; x < t.x1; x++) m.set(x + ',' + z, { x, z, key });
    }
    const out = [];
    for (const c of m.values()) {
      if (skipCell && c.x === skipCell[0] && c.z === skipCell[1]) continue;
      const p = worldToIso(c.x, y, c.z);
      out.push({ sx: p.sx, sy: p.sy, key: c.key, ctr: 0 });
    }
    // painter order within the ground (back to front) keeps tile edges clean
    out.sort((a, b) => (a.sy - b.sy) || (a.sx - b.sx));
    return out;
  }

  _frameBounds(key, sx, sy, out) {
    const f = this.assets.getFrame(key);
    const ax = f?.anchor ? f.anchor[0] : (f ? f.w / 2 : 64);
    const ay = f?.anchor ? f.anchor[1] : (f ? f.h : 64);
    const w = f ? f.w : 128, h = f ? f.h : 128;
    out.minX = sx - ax; out.minY = sy - ay; out.maxX = out.minX + w; out.maxY = out.minY + h;
  }

  _classify(x, z, floor) {
    if (floor === 2) return L.F2_DYNAMIC;
    if (floor === 3) return L.F3_DYNAMIC;
    const b = this.getBounds();
    const x0 = b.x, z0 = b.z, x1 = b.x + b.widthM, z1 = b.z + b.lengthM;
    if (x >= x0 && x <= x1 && z >= z0 && z <= z1) return L.F1_DYNAMIC;
    if ((x < x0 && z < z1) || (z < z0 && x < x1)) return L.EXT_BACK;
    return L.EXT_FRONT;
  }

  classifyActorLayer(a) {
    if (a.floor === 3 || a.y > 4.6) return L.F3_DYNAMIC;
    if (a.floor === 2 || a.y > 1.6) return L.F2_DYNAMIC;
    return this._classify(a.x, a.z, 1);
  }

  rebuildStatic() {
    const B = this.building, prefix = this.theme.spritePrefix;
    const items = [];
    const push = (rec) => { this._frameBounds(rec.key, rec.sx, rec.sy, rec); items.push(rec); return rec; };

    // ---- walls, doors, transoms, attachments per floor
    for (const fl of [1, 2, 3]) {
      const F = B[`floor_${fl}`];
      if (!F) continue;
      const elev = F.elevationY ?? floorBaseY(fl);
      for (const grp of ['back', 'front']) {
        for (const w of (F.walls?.[grp] || [])) {
          const iso = worldToIso(w.x, elev, w.z);
          const depth = w.x + w.z;
          if (w.variant === 'door') {
            const rec = push({ id: `${w.doorId}`, cat: 'door', floor: fl, layer: WALL_LAYERS[fl][grp], depth, sx: iso.sx, sy: iso.sy, key: `${prefix}/door_${w.side}_closed`, key2: `${prefix}/door_${w.side}_open`, doorId: w.doorId, furn: false });
            if (w.hasTransom) {
              const ti = worldToIso(w.x, elev + 2.1, w.z);
              push({ id: `${w.doorId}_transom`, cat: 'wall', floor: fl, layer: WALL_LAYERS[fl][grp], depth: depth + 0.01, sx: ti.sx, sy: ti.sy, key: `${prefix}/wall_${w.side}_transom`, furn: false });
            }
            void rec;
          } else {
            push({ id: `w${fl}${grp}${w.x}_${w.z}${w.side}`, cat: 'wall', floor: fl, layer: WALL_LAYERS[fl][grp], depth, sx: iso.sx, sy: iso.sy, key: `${prefix}/wall_${w.side}_${w.variant}`, furn: false });
          }
        }
      }
      for (const at of (F.exteriorAttachments || [])) {
        const iso = worldToIso(at.x, at.y, at.z);
        const grp = at.cutawayGroup === 'back' ? 'back' : 'front';
        push({ id: at.id, cat: 'attach', floor: fl, layer: WALL_LAYERS[fl][grp], depth: at.x + at.z + 0.02, sx: iso.sx, sy: iso.sy, key: `${prefix}/${at.type}`, furn: false });
      }
    }

    // ---- stairs
    for (let fl = 1; fl <= (B.buildingBounds?.floors || 2); fl++) {
      const st = B[`floor_${fl}`]?.stairs;
      if (!st) continue;
      const iso = worldToIso(st.position.x, st.position.y, st.position.z);
      const depth = Math.min(st.bottomEntry.x + st.bottomEntry.z, st.topExit.x + st.topExit.z) - 0.6;
      push({ id: st.id, cat: 'stairs', floor: fl, layer: this._classify(st.position.x, st.position.z, fl), depth, sx: iso.sx, sy: iso.sy, key: st.sprite, furn: false });
    }

    // ---- furniture + props
    for (const f of this.furniture) {
      const def = this.catalog[f.catalogId];
      if (!def) continue;
      const floor = f.floor ?? 1;
      const p = f.position;
      const iso = worldToIso(p.x, p.y, p.z);
      let layer = this._classify(p.x, p.z, floor);
      let depth = p.x + p.z;
      // on-top items (espresso machine, register) must follow their host
      const rel = p.y - floorBaseY(floor);
      if (rel > 0.4) {
        const host = this._findHost(f);
        if (host) depth = host.position.x + host.position.z + 0.05;
      }
      const isFurn = !NON_FURNITURE_CATEGORIES.has(def.category);
      if (def.splitOcclusion && def.spritePattern) {
        const rot = ((f.rotation ?? 0) % 360 + 360) % 360;
        push({ id: f.id + ':back', cat: 'furn', inst: f, floor, layer, depth: depth - 0.18, sx: iso.sx, sy: iso.sy, key: def.spritePattern.back.replace('{rot}', rot), furn: isFurn });
        push({ id: f.id + ':front', cat: 'furn', inst: f, floor, layer, depth: depth + 0.18, sx: iso.sx, sy: iso.sy, key: def.spritePattern.front.replace('{rot}', rot), furn: isFurn });
      } else {
        const key = (def.sprite || '').replace('{theme}', this.themeId);
        push({ id: f.id, cat: 'furn', inst: f, floor, layer, depth, sx: iso.sx, sy: iso.sy, key, furn: isFurn });
      }
    }

    // ---- roof
    const R = B.roof;
    if (R) {
      const iso = worldToIso(R.origin.x, R.origin.y, R.origin.z);
      push({ id: 'roof', cat: 'roof', floor: 4, layer: L.ROOF, depth: 0, sx: iso.sx, sy: iso.sy, key: `${prefix}/roof`, furn: false });
    }

    items.sort((a, b) => (a.layer - b.layer) || (a.depth - b.depth));
    this.items = items;

    // ---- ground lists
    const stairHole = (fl) => {
      const st = B[`floor_${fl}`]?.stairs;
      return st ? [Math.floor(st.bottomEntry.x), Math.floor((st.bottomEntry.z + st.topExit.z) / 2)] : null;
    };
    this.ground.foundation = this._expandTiles(B.foundation?.tiles || [], 0);
    this.ground.f1 = this._expandTiles(B.floor_1?.tiles || [], B.floor_1?.elevationY ?? 0);
    this.ground.f2 = this._expandTiles(B.floor_2?.tiles || [], B.floor_2?.elevationY ?? 3, stairHole(1));
    this.ground.f3 = this._expandTiles(B.floor_3?.tiles || [], B.floor_3?.elevationY ?? 6, stairHole(2));
    for (const name of ['foundation', 'f1', 'f2', 'f3']) {
      const list = this.ground[name];
      let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
      for (const t of list) { minX = Math.min(minX, t.sx - 64); maxX = Math.max(maxX, t.sx + 64); minY = Math.min(minY, t.sy); maxY = Math.max(maxY, t.sy + 64); }
      this.groundBounds[name] = { minX, minY, maxX, maxY };
    }

    // ---- lights
    this._buildLights();

    // ---- overall building-local bounds (block terrain + tall roof)
    let minX = this.groundBounds.foundation.minX, minY = this.groundBounds.foundation.minY;
    let maxX = this.groundBounds.foundation.maxX, maxY = this.groundBounds.foundation.maxY;
    for (const it of items) { minX = Math.min(minX, it.minX); minY = Math.min(minY, it.minY); maxX = Math.max(maxX, it.maxX); maxY = Math.max(maxY, it.maxY); }
    this.bounds = { minX, minY, maxX, maxY };
    this._rebuildInstanceBounds();
  }

  _findHost(f) {
    let best = null;
    for (const o of this.furniture) {
      if (o === f || (o.floor ?? 1) !== (f.floor ?? 1)) continue;
      if (o.position.y > f.position.y - 0.4) continue;
      const def = this.catalog[o.catalogId];
      if (!def || !def.footprint) continue;
      const rot = ((o.rotation ?? 0) % 360 + 360) % 360;
      let w = def.footprint[0], l = def.footprint[1];
      if (rot === 90 || rot === 270) { const t = w; w = l; l = t; }
      if (Math.abs(o.position.x - f.position.x) <= w / 2 + 0.05 && Math.abs(o.position.z - f.position.z) <= l / 2 + 0.05) best = o;
    }
    return best;
  }

  _buildLights() {
    const B = this.building, lights = [];
    const add = (kind, x, y, z, o = {}) => {
      const p = worldToIso(x, y, z);
      lights.push({ kind, sx: p.sx, sy: p.sy, scale: o.scale ?? 1, floor: o.floor ?? 1, prio: o.prio ?? 2, cyberOnly: !!o.cyberOnly, interior: !!o.interior });
    };
    for (const fl of [1, 2, 3]) {
      for (const l of (B[`floor_${fl}`]?.lighting || [])) {
        const kind = l.type === 'lighting/window_glow' ? 'window' : l.type === 'lighting/neon_pool' ? 'neon' : 'warm';
        add(kind, l.x, l.y, l.z, { floor: fl, prio: kind === 'window' ? 2 : 1, cyberOnly: !!l.cyberpunkOnly, scale: kind === 'window' ? 1.1 : 1.0 });
      }
      for (const at of (B[`floor_${fl}`]?.exteriorAttachments || [])) {
        if (at.emissive) add('sign', at.x, at.y + 0.3, at.z, { floor: fl, prio: 1, scale: 1.0 });
      }
    }
    for (const f of this.furniture) {
      const def = this.catalog[f.catalogId];
      if (def?.emissive) {
        add('lamp', f.position.x, 0, f.position.z, { prio: 1, scale: 1.1 });
        add('sign', f.position.x, 2.85, f.position.z, { prio: 1, scale: 0.5 });
      }
    }
    for (const id of ['cashier', 'coffee_machine', 'window_seat', 'kitchen']) {
      const z = this._zoneById.get(id);
      if (z) add('warm', z.anchor.x, z.anchor.y, z.anchor.z, { floor: 1, interior: true, scale: 1.25, prio: 2 });
    }
    for (const id of ['work_table', 'manager_desk']) {
      const z = this._zoneById.get(id);
      if (z) add('warm', z.anchor.x, z.anchor.y, z.anchor.z, { floor: 2, interior: true, scale: 1.25, prio: 2 });
    }
    this.lights = lights;

    // Cyberpunk wet-asphalt reflections (road strip z 10..12 and x 12..14)
    const refl = [];
    const r = (x, z, c, w, h, a) => { const p = worldToIso(x, 0, z); refl.push({ sx: p.sx, sy: p.sy, c, w, h, a }); };
    r(3.2, 10.9, 0, 460, 150, 0.9); r(6.4, 11.0, 1, 520, 160, 0.8); r(9.8, 10.8, 0, 460, 150, 0.9);
    r(12.9, 2.8, 1, 420, 150, 0.8); r(12.9, 6.5, 0, 460, 160, 0.9); r(12.9, 9.8, 1, 420, 150, 0.8);
    this.reflections = refl;
  }

  // --------------------------------------------------------------- grid
  setBuildingCount(n) {
    n = Math.max(1, Math.min(400, Math.round(n)));
    const cols = Math.ceil(Math.sqrt(n));
    const list = [];
    for (let i = 0; i < n; i++) {
      const col = i % cols, row = (i / cols) | 0;
      list.push({ index: i, col, row, ox: col * this.blockW, oz: row * this.blockL, order: (col + row) * 1000 + col, primary: i === 0, bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, chunk: 0 });
    }
    list.sort((a, b) => a.order - b.order);
    this.instances = list;
    this.visMask = new Uint8Array(n);
    this._rebuildInstanceBounds();
    return n;
  }

  _rebuildInstanceBounds() {
    const CH = 4;
    const chunkMap = new Map();
    this.instances.forEach((b, idx) => {
      b.idx = idx;
      b.osx = (b.ox - b.oz) * SCALE.HALF_TILE_W;
      b.osy = (b.ox + b.oz) * SCALE.HALF_TILE_H;
      b.bounds.minX = this.bounds.minX + b.osx; b.bounds.maxX = this.bounds.maxX + b.osx;
      b.bounds.minY = this.bounds.minY + b.osy; b.bounds.maxY = this.bounds.maxY + b.osy;
      const key = ((b.col / CH) | 0) + ',' + ((b.row / CH) | 0);
      let c = chunkMap.get(key);
      if (!c) { c = { idxs: [], minX: 1e9, minY: 1e9, maxX: -1e9, maxY: -1e9 }; chunkMap.set(key, c); }
      c.idxs.push(idx);
      c.minX = Math.min(c.minX, b.bounds.minX); c.maxX = Math.max(c.maxX, b.bounds.maxX);
      c.minY = Math.min(c.minY, b.bounds.minY); c.maxY = Math.max(c.maxY, b.bounds.maxY);
    });
    this.chunks = Array.from(chunkMap.values());
  }

  getGridBoundsIso() {
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    for (const b of this.instances) { minX = Math.min(minX, b.bounds.minX); maxX = Math.max(maxX, b.bounds.maxX); minY = Math.min(minY, b.bounds.minY); maxY = Math.max(maxY, b.bounds.maxY); }
    return { minX, minY, maxX, maxY };
  }

  // ------------------------------------------------------- frame state
  /**
   * @param focus {inside:boolean, floor:number} | null  — tracked actor (Thanwa) for auto cutaway
   */
  computeFrameState(focus) {
    const fs = this.fs, a = fs.alpha, mode = this.floorMode;
    const maxFloor = Math.max(1, Number(this.building?.buildingBounds?.floors) || 2);
    fs.showF1 = true;
    fs.showF2 = maxFloor >= 2 && (mode === 'all' || mode === 'roof' || Number(mode) >= 2);
    fs.showF3 = maxFloor >= 3 && (mode === 'all' || mode === 'roof' || Number(mode) >= 3);
    fs.showRoof = mode === 'roof' || (mode === 'all' && !this.roofOpen);
    a.fill(1);
    if (!fs.showF2) { a[L.F2_GROUND] = a[L.F2_BACK_WALLS] = a[L.F2_DYNAMIC] = a[L.F2_FRONT_WALLS] = 0; }
    if (!fs.showF3) { a[L.F3_GROUND] = a[L.F3_BACK_WALLS] = a[L.F3_DYNAMIC] = a[L.F3_FRONT_WALLS] = 0; }
    if (!fs.showRoof) a[L.ROOF] = 0;

    const cut = this.cutaway;
    const topFloor = fs.showF3 ? 3 : fs.showF2 ? 2 : 1;
    const inside = !!(focus && focus.inside);
    const fFloor = focus ? focus.floor : 1;
    for (const fl of [1, 2, 3]) {
      if (fl > maxFloor) continue;
      const layer = WALL_LAYERS[fl].front;
      if ((fl === 2 && !fs.showF2) || (fl === 3 && !fs.showF3)) continue;
      let v = 1;
      if (cut === 'hide') v = 0;
      else if (cut === 'auto') {
        const fade = (mode === String(fl)) || (mode === 'roof' ? false : (this.roofOpen && fl === topFloor && mode === 'all')) || (mode === 'all' && inside && fFloor === fl);
        if (fade) v = FADE_ALPHA;
      }
      a[layer] = v;
    }
    // Let the player see the occupied room through the slabs above it.
    if (cut === 'auto' && mode === 'all' && !this.roofOpen && inside) {
      if (fFloor < 2 && fs.showF2) a[L.F2_GROUND] = a[L.F2_BACK_WALLS] = a[L.F2_DYNAMIC] = a[L.F2_FRONT_WALLS] = 0.22;
      if (fFloor < 3 && fs.showF3) a[L.F3_GROUND] = a[L.F3_BACK_WALLS] = a[L.F3_DYNAMIC] = a[L.F3_FRONT_WALLS] = 0.22;
      a[L.ROOF] = 0.1;
    }
    fs.interiorVisible[1] = !(fs.showF2 && a[L.F2_GROUND] > 0.5);
    fs.interiorVisible[2] = fs.showF2 && !(fs.showF3 && a[L.F3_GROUND] > 0.5);
    fs.interiorVisible[3] = fs.showF3 && !(fs.showRoof && a[L.ROOF] > 0.5);
    fs.key = `${this.themeId}|${this.roofOpen}|${mode}|${cut}|${this.furnitureVisible}|${a[L.F1_FRONT_WALLS]}|${a[L.F2_FRONT_WALLS]}|${a[L.F3_FRONT_WALLS]}|${a[L.F3_GROUND]}|${a[L.ROOF]}`;
    return fs;
  }

  /** Open doors when any actor is near (cheap distance test, no allocation) */
  updateDoors(actors) {
    for (let d = 0; d < this.doorDefs.length; d++) {
      const def = this.doorDefs[d];
      const cx = def.side === 'sw' ? def.x : def.x + 0.5;
      const cz = def.side === 'sw' ? def.z + 0.5 : def.z;
      let open = false;
      for (let i = 0; i < actors.length; i++) {
        const a = actors[i];
        if (a.y > 1) continue;
        const dx = a.x - cx, dz = a.z - cz;
        if (dx * dx + dz * dz < 1.69) { open = true; break; }
      }
      this.doorOpen[def.id] = open;
    }
  }

  // -------------------------------------------------------- emission
  /**
   * Push all visible static records (+ optional actors) for one building instance into the queue.
   */
  emit(queue, inst, rc, actors) {
    const fs = this.fs, alpha = fs.alpha, fr = rc.frustum;
    const osx = inst.osx, osy = inst.osy, dOff = inst.ox + inst.oz;
    const items = this.items;
    const furnOn = this.furnitureVisible;
    let n = 0;
    // ground layers as custom items
    if (alpha[L.F1_GROUND] > 0.01) queue.pushCustom(L.F1_GROUND, 0, this._fnGround, this._groundTok.f1);
    if (fs.showF2 && alpha[L.F2_GROUND] > 0.01) { const s = queue.pushCustom(L.F2_GROUND, 0, this._fnGround, this._groundTok.f2); s.alpha = alpha[L.F2_GROUND]; }
    if (fs.showF3 && alpha[L.F3_GROUND] > 0.01) { const s = queue.pushCustom(L.F3_GROUND, 0, this._fnGround, this._groundTok.f3); s.alpha = alpha[L.F3_GROUND]; }
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const al = alpha[it.layer];
      if (al <= 0.01) continue;
      if (it.furn && !furnOn) continue;
      if (it.maxX + osx < fr.minX || it.minX + osx > fr.maxX || it.maxY + osy < fr.minY || it.minY + osy > fr.maxY) { rc.stats.culled++; continue; }
      let key = it.key;
      if (it.cat === 'door' && !this._baking && this.doorOpen[it.doorId]) key = it.key2;
      queue.pushSprite(it.layer, it.depth + dOff, key, it.sx + osx, it.sy + osy, al, 0);
      n++;
    }
    if (actors) {
      const assets = this.assets;
      for (let i = 0; i < actors.length; i++) {
        const a = actors[i];
        const p = worldToIso(a.x, a.y, a.z, this._tmp);
        const sx = p.sx + osx, sy = p.sy + osy;
        if (sx < fr.minX - 60 || sx > fr.maxX + 60 || sy < fr.minY - 60 || sy > fr.maxY + 260) { rc.stats.culled++; continue; }
        const layer = this.classifyActorLayer(a);
        const al = alpha[layer];
        if (al <= 0.01) continue;
        const depth = a.x + a.z + dOff;
        queue.pushCustom(layer, depth - 0.001, this._fnShadow, a).alpha = al;
        a.sprite = a.spriteKey(assets);
        queue.pushSprite(layer, depth, a.sprite, sx, sy, al, 1);
        n += 2;
      }
    }
    rc.stats.objects += n;
    return n;
  }

  _drawActorShadow(ctx, a, rc) {
    const p = worldToIso(a.x, floorBaseY(a.floor || 1), a.z, this._tmp);
    const yb = a.y > 0.1 && a.y < floorBaseY((a.floor || 1) + 1) - 0.1 ? a.y : floorBaseY(a.floor || 1);
    const q = worldToIso(a.x, yb, a.z, this._tmp);
    void p;
    const o = rc.curInst;
    rc.lighting.drawGroundShadow(ctx, q.sx + o.osx, q.sy + o.osy, 15, 1.75);
    return 1;
  }

  /** Draw (sort first) the queue. */
  drawQueue(ctx, queue, rc) {
    const assets = this.assets, zoom = rc.eff, opt = this._opt;
    queue.sort();
    const items = queue.items, n = queue.count;
    for (let i = 0; i < n; i++) {
      const s = items[i];
      if (s.kind === 0) {
        let o = null;
        if (s.alpha !== 1) { opt.alpha = s.alpha; opt.flipX = false; opt.scaleX = 1; opt.scaleY = 1; o = opt; }
        rc.stats.drawCalls += assets.drawSprite(ctx, s.spriteKey, s.sx, s.sy, zoom, o);
      } else if (s.kind === 1) {
        if (s.alpha !== 1) ctx.globalAlpha = s.alpha;
        rc.stats.drawCalls += s.customFn(ctx, s, rc) | 0;
        if (s.alpha !== 1) ctx.globalAlpha = 1;
      }
    }
  }

  // ---------------------------------------------------------------- ground
  _bucket(eff) {
    if (!this.assets.useMips) return 1;
    return eff <= 0.35 ? 0.25 : eff <= 0.72 ? 0.5 : 1;
  }

  _getGroundBake(name, bucket) {
    const key = `bake:ground:${name}:${this.themeId}:${bucket}`;
    let b = this._bakes.get(key);
    if (b) return b;
    const gb = this.groundBounds[name];
    if (!gb) return null;
    const wW = gb.maxX - gb.minX, hW = gb.maxY - gb.minY;
    const c = document.createElement('canvas');
    c.width = Math.ceil(wW * bucket); c.height = Math.ceil(hW * bucket);
    const g = c.getContext('2d', { alpha: true });
    g.imageSmoothingEnabled = false;
    g.setTransform(bucket, 0, 0, bucket, -gb.minX * bucket, -gb.minY * bucket);
    const list = this.ground[name];
    for (let i = 0; i < list.length; i++) this.assets.drawSprite(g, list[i].key, list[i].sx, list[i].sy, bucket);
    b = { canvas: c, x: gb.minX, y: gb.minY, w: c.width / bucket, h: c.height / bucket, bucket };
    this._bakes.set(key, b);
    this.assets.setCachedCanvas(key, c);
    this.stats.bakeBuilds++;
    return b;
  }

  _drawGroundNamed(ctx, name, rc) {
    const inst = rc.curInst, osx = inst.osx, osy = inst.osy, fr = rc.frustum;
    const gb = this.groundBounds[name];
    if (!gb) return 0;
    if (gb.maxX + osx < fr.minX || gb.minX + osx > fr.maxX || gb.maxY + osy < fr.minY || gb.minY + osy > fr.maxY) return 0;
    const eff = rc.eff;
    if (this.useBakes && eff <= 1) {
      const bake = this._getGroundBake(name, this._bucket(eff));
      if (bake) { ctx.drawImage(bake.canvas, bake.x + osx, bake.y + osy, bake.w, bake.h); return 1; }
    }
    const list = this.ground[name];
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const t = list[i], x = t.sx + osx, y = t.sy + osy;
      if (x + 64 < fr.minX || x - 64 > fr.maxX || y + 64 < fr.minY || y > fr.maxY) continue;
      n += this.assets.drawSprite(ctx, t.key, x, y, eff);
    }
    return n;
  }

  /** Whole-building static LOD bake (clones when zoomed out). Shared by all clones. */
  _getBuildingBake(rc) {
    const bucket = this._bucket(rc.eff);
    const sig = `${this.fs.key}|${bucket}`;
    const key = `bake:bldg:${sig}`;
    let b = this._bakes.get(key);
    if (b) return b;
    // evict older building bakes
    for (const k of Array.from(this._bakes.keys())) {
      if (k.startsWith('bake:bldg:')) { this._bakes.delete(k); this.assets.setCachedCanvas(k, null); }
    }
    const gb = { minX: this.bounds.minX, minY: Math.min(this.bounds.minY, this.groundBounds.f1.minY), maxX: this.bounds.maxX, maxY: this.bounds.maxY };
    const wW = gb.maxX - gb.minX, hW = gb.maxY - gb.minY;
    const c = document.createElement('canvas');
    c.width = Math.ceil(wW * bucket); c.height = Math.ceil(hW * bucket);
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.setTransform(bucket, 0, 0, bucket, -gb.minX * bucket, -gb.minY * bucket);
    const brc = { eff: bucket, frustum: { minX: -1e9, minY: -1e9, maxX: 1e9, maxY: 1e9 }, stats: { drawCalls: 0, objects: 0, culled: 0 }, lighting: rc.lighting, curInst: { osx: 0, osy: 0, ox: 0, oz: 0 } };
    const q = this.bakeQueue;
    q.clear();
    this._baking = true;
    this.emit(q, brc.curInst, brc, null);
    this.drawQueue(g, q, brc);
    this._baking = false;
    q.clear();
    b = { canvas: c, x: gb.minX, y: gb.minY, w: c.width / bucket, h: c.height / bucket, bucket };
    this._bakes.set(key, b);
    this.assets.setCachedCanvas(key, c);
    this.stats.bakeBuilds++;
    return b;
  }

  // ------------------------------------------------------------- world
  /**
   * Draw the whole world for the current camera transform (caller applied camera.applyTransform).
   * rc: { eff, frustum, stats, lighting, assets, actors, focus, canvasW, canvasH }
   */
  renderWorld(ctx, rc) {
    const insts = this.instances, vis = this.visMask, fr = rc.frustum;
    vis.fill(0);
    let visCount = 0;
    for (let c = 0; c < this.chunks.length; c++) {
      const ch = this.chunks[c];
      if (ch.maxX < fr.minX || ch.minX > fr.maxX || ch.maxY < fr.minY || ch.minY > fr.maxY) continue;
      for (let k = 0; k < ch.idxs.length; k++) {
        const i = ch.idxs[k], b = insts[i].bounds;
        if (b.maxX < fr.minX || b.minX > fr.maxX || b.maxY < fr.minY || b.minY > fr.maxY) continue;
        vis[i] = 1; visCount++;
      }
    }
    rc.stats.visibleBuildings = visCount;
    rc.stats.totalBuildings = insts.length;

    // pass 1: terrain / foundation + shadows
    const corners = this._shadowCorners || (this._shadowCorners = this._computeShadowCorners());
    for (let i = 0; i < insts.length; i++) {
      if (!vis[i]) continue;
      rc.curInst = insts[i];
      rc.stats.drawCalls += this._drawGroundNamed(ctx, 'foundation', rc);
      rc.stats.drawCalls += rc.lighting.drawBuildingShadow(ctx, corners, 6.0, insts[i].osx, insts[i].osy);
    }

    // pass 2: buildings, back to front
    const focus = rc.focus;
    this.computeFrameState(focus);
    const useLod = rc.eff <= 0.72 && this.useBakes;
    for (let i = 0; i < insts.length; i++) {
      if (!vis[i]) continue;
      const inst = insts[i];
      rc.curInst = inst;
      if (inst.primary || !useLod) {
        this.queue.clear();
        this.emit(this.queue, inst, rc, inst.primary ? rc.actors : null);
        this.drawQueue(ctx, this.queue, rc);
        this.queue.clear();
      } else {
        const bake = this._getBuildingBake(rc);
        ctx.drawImage(bake.canvas, bake.x + inst.osx, bake.y + inst.osy, bake.w, bake.h);
        rc.stats.drawCalls++; rc.stats.objects++; this.stats.bakeDraws++;
      }
    }
    return visCount;
  }

  _computeShadowCorners() {
    const b = this.getBounds();
    const p0 = worldToIso(b.x, 0, b.z), p1 = worldToIso(b.x + b.widthM, 0, b.z);
    const p2 = worldToIso(b.x + b.widthM, 0, b.z + b.lengthM), p3 = worldToIso(b.x, 0, b.z + b.lengthM);
    return new Float64Array([p0.sx, p0.sy, p1.sx, p1.sy, p2.sx, p2.sy, p3.sx, p3.sy]);
  }

  /** Emissive layer for all visible buildings (call after grade, camera transform applied, op 'lighter') */
  renderEmissive(ctx, rc) {
    const insts = this.instances, vis = this.visMask, fs = this.fs;
    const opts = { zoom: rc.eff, interiorVisible: fs.interiorVisible, reflections: this.reflections, lod: 0 };
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    let n = 0;
    for (let i = 0; i < insts.length; i++) {
      if (!vis[i]) continue;
      opts.lod = (!insts[i].primary && rc.eff < 0.5) ? 1 : 0;
      n += rc.lighting.renderEmissive(ctx, this.assets, rc.frustum, this.lights, insts[i].osx, insts[i].osy, opts);
    }
    ctx.restore();
    rc.stats.drawCalls += n;
    return n;
  }

  // ------------------------------------------------------------- snapshot
  /** Theme-independent positional snapshot (for theme-preservation tests) */
  getSnapshot(actors = null) {
    const r = (v) => Math.round(v * 1000) / 1000;
    return {
      doors: (this.building?.floor_1?.doors || []).map((d) => ({ id: d.id, x: d.x, z: d.z, side: d.side, open: !!this.doorOpen[d.id] })),
      furniture: this.furniture.map((f) => ({ id: f.id, x: f.position.x, y: f.position.y, z: f.position.z, rot: f.rotation ?? 0, floor: f.floor ?? 1, occupiedBy: f.occupiedBy, capacity: f.capacity })),
      zones: this.zones.map((z) => ({ id: z.id, floor: z.floor, x: z.anchor.x, y: z.anchor.y, z: z.anchor.z })),
      actors: actors ? actors.map((a) => ({ id: a.id, x: r(a.x), y: r(a.y), z: r(a.z), floor: a.floor, state: a.state, facing: a.facing })) : [],
    };
  }

  getState() {
    return {
      theme: this.themeId, roofOpen: this.roofOpen, floorMode: this.floorMode, cutaway: this.cutaway,
      furnitureVisible: this.furnitureVisible, buildingCount: this.instances.length,
      frame: { showF1: this.fs.showF1, showF2: this.fs.showF2, showRoof: this.fs.showRoof, frontAlpha1: this.fs.alpha[L.F1_FRONT_WALLS], frontAlpha2: this.fs.alpha[L.F2_FRONT_WALLS], roofAlpha: this.fs.alpha[L.ROOF] },
      doorOpen: { ...this.doorOpen },
      bakes: { builds: this.stats.bakeBuilds, draws: this.stats.bakeDraws, cached: this._bakes.size },
    };
  }
}
