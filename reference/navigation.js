/**
 * navigation.js — 0.5 m walkable collision grid per floor + A* pathfinding
 *
 * Cell values: 0 = walkable, 1 = blocked (wall / furniture / void), 2 = door portal, 3 = stairs.
 * Grid covers the whole 14 x 12 m block (origin 0,0) so street, patio and interior are all navigable.
 * Multi-floor paths follow the stair links declared on each floor.
 */

import { SCALE, floorBaseY } from './scale.js';

const DIRS = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, 1.4142], [1, -1, 1.4142], [-1, 1, 1.4142], [-1, -1, 1.4142],
];

export const CELL = Object.freeze({ FREE: 0, BLOCKED: 1, DOOR: 2, STAIRS: 3 });

export class NavigationGrid {
  constructor(options = {}) {
    this.step = options.step ?? SCALE.GRID_STEP_M;
    this.minX = options.minX ?? 0;
    this.minZ = options.minZ ?? 0;
    this.maxX = options.maxX ?? 14;
    this.maxZ = options.maxZ ?? 12;
    this._resize();
    this.floors = new Map();
    this.doors = [];
    this.stairs = [];
    this.footprint = { x0: 2, z0: 2, x1: 10, z1: 8 };
    this.obstacles = []; // debug list of {floor,x0,z0,x1,z1,id}
    this.ensureFloor(1);
    this.ensureFloor(2);
    this.ensureFloor(3);
  }

  _resize() {
    this.cols = Math.ceil((this.maxX - this.minX) / this.step);
    this.rows = Math.ceil((this.maxZ - this.minZ) / this.step);
  }

  ensureFloor(f) {
    let g = this.floors.get(f);
    if (!g) {
      g = new Uint8Array(this.cols * this.rows);
      this.floors.set(f, g);
    }
    return g;
  }

  col(x) { return Math.max(0, Math.min(this.cols - 1, Math.floor((x - this.minX) / this.step))); }
  row(z) { return Math.max(0, Math.min(this.rows - 1, Math.floor((z - this.minZ) / this.step))); }
  cellCenterX(c) { return this.minX + (c + 0.5) * this.step; }
  cellCenterZ(r) { return this.minZ + (r + 0.5) * this.step; }

  getCell(floor, c, r) {
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return 1;
    const g = this.floors.get(floor);
    return g ? g[r * this.cols + c] : 1;
  }

  isWalkableCell(floor, c, r) {
    const v = this.getCell(floor, c, r);
    return v !== 1;
  }

  isWalkable(floor, x, z) {
    return this.isWalkableCell(floor, this.col(x), this.row(z));
  }

  /** Mark all cells whose rectangle overlaps [x0,x1) x [z0,z1) */
  markRect(floor, x0, z0, x1, z1, val) {
    const g = this.ensureFloor(floor);
    const eps = 1e-6;
    const c0 = this.col(Math.min(x0, x1)), c1 = this.col(Math.max(x0, x1) - eps);
    const r0 = this.row(Math.min(z0, z1)), r1 = this.row(Math.max(z0, z1) - eps);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) g[r * this.cols + c] = val;
  }

  /**
   * Bake collision from pixel-brew.json data.
   * @param {object} building parsed building JSON
   * @param {Map|object} catalogItems furniture.json items map
   */
  bake(building, catalogItems, furnitureInstances) {
    const blk = building.block || {};
    this.minX = 0; this.minZ = 0;
    this.maxX = blk.widthM ?? 14;
    this.maxZ = blk.lengthM ?? 12;
    this._resize();
    this.floors.clear();
    const floorCount = Math.max(1, Number(building.buildingBounds?.floors) || 2);
    for (let floor = 1; floor <= floorCount; floor++) this.ensureFloor(floor).fill(floor === 1 ? CELL.FREE : CELL.BLOCKED);

    const b = building.buildingBounds || { x: 2, z: 2, widthM: 8, lengthM: 6 };
    const x0 = b.x, z0 = b.z, x1 = b.x + b.widthM, z1 = b.z + b.lengthM;
    this.footprint = { x0, z0, x1, z1 };
    const s = this.step;

    // Upper floors are walkable only inside their walls; every floor has a perimeter.
    for (let floor = 2; floor <= floorCount; floor++) this.markRect(floor, x0 + s, z0 + s, x1, z1, CELL.FREE);
    for (let floor = 1; floor <= floorCount; floor++) {
      this.markRect(floor, x0, z0, x1, z0 + s, CELL.BLOCKED);
      this.markRect(floor, x0, z0, x0 + s, z1, CELL.BLOCKED);
      this.markRect(floor, x0, z1, x1 + s, z1 + s, CELL.BLOCKED);
      this.markRect(floor, x1, z0, x1 + s, z1 + s, CELL.BLOCKED);
    }

    // Door portals
    this.doors = [];
    const doors = building.floor_1?.doors || [];
    for (const d of doors) {
      const out = d.outsidePos, ins = d.insidePos;
      let rect;
      if (d.side === 'sw') rect = [d.x, d.z, d.x + s, d.z + 1];        // wall at x = d.x, spans z..z+1
      else rect = [d.x, d.z, d.x + 1, d.z + s];                         // wall at z = d.z, spans x..x+1
      this.markRect(1, rect[0], rect[1], rect[2], rect[3], CELL.DOOR);
      this.doors.push({
        id: d.id, floor: d.floor ?? 1, side: d.side,
        x: d.x, z: d.z,
        centerX: d.side === 'sw' ? d.x : d.x + 0.5,
        centerZ: d.side === 'sw' ? d.z + 0.5 : d.z,
        outside: { x: out.x, y: 0, z: out.z, floor: 1 },
        inside: { x: ins.x, y: 0, z: ins.z, floor: 1 },
      });
    }

    // Each floor may declare a stair connection to the floor above it.
    this.stairs = [];
    for (let floor = 1; floor < floorCount; floor++) {
      const st = building[`floor_${floor}`]?.stairs;
      if (!st) continue;
      const nextFloor = st.toFloor ?? floor + 1;
      const bottom = { x: st.bottomEntry.x, y: st.bottomEntry.y ?? floorBaseY(floor), z: st.bottomEntry.z, floor };
      const top = { x: st.topExit.x, y: st.topExit.y ?? floorBaseY(nextFloor), z: st.topExit.z, floor: nextFloor };
      const link = { id: st.id, fromFloor: floor, toFloor: nextFloor, bottom, top };
      this.stairs.push(link);
      const sx = st.bottomEntry.x, z0 = Math.min(st.bottomEntry.z, st.topExit.z), z1 = Math.max(st.bottomEntry.z, st.topExit.z);
      this.markRect(floor, sx - 0.3, z0 - 0.15, sx + 0.3, z1 + 0.15, CELL.STAIRS);
      this.markRect(nextFloor, sx - 0.55, st.topExit.z + 0.6, sx + 0.55, st.bottomEntry.z + 0.35, CELL.BLOCKED);
      this.markRect(nextFloor, sx - 0.3, st.topExit.z - 0.3, sx + 0.3, st.topExit.z + 0.5, CELL.STAIRS);
      link.holeRect = { x0: sx - 0.55, z0: st.topExit.z + 0.6, x1: sx + 0.55, z1: st.bottomEntry.z + 0.35 };
    }

    // Furniture obstacles (only floor-level items, skip on-top objects)
    this.obstacles.length = 0;
    for (const inst of furnitureInstances) {
      const def = catalogItems?.[inst.catalogId];
      if (!def) continue;
      const floor = inst.floor ?? 1;
      const relY = (inst.position.y ?? 0) - floorBaseY(floor);
      if (relY > 0.4) continue;
      if (def.category === 'decoration' && def.id !== 'menu_board' && def.id !== 'street_lamp') continue;
      if (def.id === 'street_tree') continue; // trunk handled below
      let w = def.footprint?.[0] ?? 0.5, l = def.footprint?.[1] ?? 0.5;
      const rot = ((inst.rotation ?? 0) % 360 + 360) % 360;
      if (rot === 90 || rot === 270) { const t = w; w = l; l = t; }
      const px = inst.position.x, pz = inst.position.z;
      // shrink slightly so neighbouring cells aren't blocked by rounding
      const sh = 0.04;
      const rect = { floor, x0: px - w / 2 + sh, z0: pz - l / 2 + sh, x1: px + w / 2 - sh, z1: pz + l / 2 - sh, id: inst.id };
      this.markRect(floor, rect.x0, rect.z0, rect.x1, rect.z1, CELL.BLOCKED);
      this.obstacles.push(rect);
    }
    // street trunks
    for (const inst of furnitureInstances) {
      if (inst.catalogId !== 'street_tree') continue;
      const rect = { floor: 1, x0: inst.position.x - 0.2, z0: inst.position.z - 0.2, x1: inst.position.x + 0.2, z1: inst.position.z + 0.2, id: inst.id };
      this.markRect(1, rect.x0, rect.z0, rect.x1, rect.z1, CELL.BLOCKED);
      this.obstacles.push(rect);
    }

    // Safety: keep door in/out points and stair points walkable
    for (const d of this.doors) {
      this._openPoint(1, d.inside.x, d.inside.z);
      this._openPoint(1, d.outside.x, d.outside.z);
    }
    if (this.stairs) {
      for (const st of this.stairs) {
        this._openPoint(st.fromFloor, st.bottom.x, st.bottom.z);
        this._openPoint(st.toFloor, st.top.x, st.top.z);
      }
    }
  }

  _openPoint(floor, x, z) {
    const g = this.ensureFloor(floor);
    const i = this.row(z) * this.cols + this.col(x);
    if (g[i] === CELL.BLOCKED) g[i] = CELL.FREE;
  }

  isInsideBuilding(x, z) {
    const f = this.footprint;
    return x >= f.x0 && x <= f.x1 && z >= f.z0 && z <= f.z1;
  }

  nearestWalkable(floor, c, r, maxR = 10) {
    if (this.isWalkableCell(floor, c, r)) return [c, r];
    for (let k = 1; k <= maxR; k++) {
      let best = null, bd = 1e9;
      for (let dr = -k; dr <= k; dr++) {
        for (let dc = -k; dc <= k; dc++) {
          if (Math.abs(dc) !== k && Math.abs(dr) !== k) continue;
          if (!this.isWalkableCell(floor, c + dc, r + dr)) continue;
          const d = dc * dc + dr * dr;
          if (d < bd) { bd = d; best = [c + dc, r + dr]; }
        }
      }
      if (best) return best;
    }
    return null;
  }

  /** Single-floor A*. Returns array of {x,y,z,floor} (excluding start) or null. */
  findPathSameFloor(floor, sx, sz, gx, gz) {
    const cols = this.cols, rows = this.rows, total = cols * rows;
    const s = this.nearestWalkable(floor, this.col(sx), this.row(sz));
    const g = this.nearestWalkable(floor, this.col(gx), this.row(gz));
    if (!s || !g) return null;
    const y = floorBaseY(floor);
    const sIdx = s[1] * cols + s[0], gIdx = g[1] * cols + g[0];
    const gl = (x, z) => ({ x, y, z, floor });
    if (sIdx === gIdx) return [gl(gx, gz)];

    const gScore = new Float32Array(total).fill(Infinity);
    const came = new Int32Array(total).fill(-1);
    const closed = new Uint8Array(total);
    const heap = [];
    const push = (idx, f) => {
      heap.push([idx, f]);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p][1] <= heap[i][1]) break;
        const t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p;
      }
    };
    const pop = () => {
      const top = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let i = 0; const n = heap.length;
        for (;;) {
          const l = 2 * i + 1, r = l + 1; let m = i;
          if (l < n && heap[l][1] < heap[m][1]) m = l;
          if (r < n && heap[r][1] < heap[m][1]) m = r;
          if (m === i) break;
          const t = heap[i]; heap[i] = heap[m]; heap[m] = t; i = m;
        }
      }
      return top;
    };
    const h = (c, r) => { const dx = Math.abs(c - g[0]), dz = Math.abs(r - g[1]); return dx + dz - 0.5858 * Math.min(dx, dz); };
    gScore[sIdx] = 0;
    push(sIdx, h(s[0], s[1]));
    let found = false;
    while (heap.length) {
      const [idx] = pop();
      if (closed[idx]) continue;
      if (idx === gIdx) { found = true; break; }
      closed[idx] = 1;
      const c = idx % cols, r = (idx - c) / cols;
      for (let d = 0; d < 8; d++) {
        const dc = DIRS[d][0], dr = DIRS[d][1];
        const nc = c + dc, nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
        if (!this.isWalkableCell(floor, nc, nr)) continue;
        if (dc !== 0 && dr !== 0 && (!this.isWalkableCell(floor, c + dc, r) || !this.isWalkableCell(floor, c, r + dr))) continue;
        const ni = nr * cols + nc;
        if (closed[ni]) continue;
        const t = gScore[idx] + DIRS[d][2];
        if (t < gScore[ni]) { gScore[ni] = t; came[ni] = idx; push(ni, t + h(nc, nr)); }
      }
    }
    if (!found) return null;
    const cells = [];
    for (let cur = gIdx; cur !== sIdx && cur !== -1; cur = came[cur]) cells.push(cur);
    cells.reverse();
    const pts = cells.map((i) => { const c = i % cols, r = (i - c) / cols; return gl(this.cellCenterX(c), this.cellCenterZ(r)); });
    if (this.isWalkable(floor, gx, gz)) pts[pts.length - 1] = gl(gx, gz);
    return this._smooth(floor, pts, sx, sz);
  }

  /** Line-of-walkability string pulling so actors don't zig-zag along cell centres */
  _smooth(floor, pts, sx, sz) {
    if (pts.length <= 2) return pts;
    const out = [];
    let ax = sx, az = sz, i = 0;
    while (i < pts.length) {
      let far = i;
      for (let j = pts.length - 1; j > i; j--) {
        if (this._clearLine(floor, ax, az, pts[j].x, pts[j].z)) { far = j; break; }
      }
      out.push(pts[far]);
      ax = pts[far].x; az = pts[far].z;
      i = far + 1;
    }
    return out;
  }

  _clearLine(floor, x0, z0, x1, z1) {
    const dx = x1 - x0, dz = z1 - z0;
    const n = Math.ceil(Math.hypot(dx, dz) / (this.step * 0.35));
    for (let k = 1; k < n; k++) {
      const t = k / n;
      const x = x0 + dx * t, z = z0 + dz * t;
      if (!this.isWalkable(floor, x, z)) return false;
      // keep a body radius: neighbours perpendicular must not be blocked at doors (v === 2 allowed)
    }
    return true;
  }

  /** Multi-floor path. Returns waypoints with floor/y; stair transition waypoints flagged. */
  findPath(fromFloor, sx, sz, toFloor, gx, gz) {
    if (fromFloor === toFloor) return this.findPathSameFloor(fromFloor, sx, sz, gx, gz);
    const dir = fromFloor < toFloor ? 1 : -1;
    const route = [];
    let floor = fromFloor, x = sx, z = sz;
    while (floor !== toFloor) {
      const st = this.stairs.find((link) => dir > 0 ? link.fromFloor === floor : link.toFloor === floor);
      if (!st) return null;
      const a = dir > 0 ? st.bottom : st.top;
      const b = dir > 0 ? st.top : st.bottom;
      const leg = this.findPathSameFloor(floor, x, z, a.x, a.z);
      if (!leg) return null;
      leg[leg.length - 1] = { x: a.x, y: a.y, z: a.z, floor };
      route.push(...leg, {
        x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2,
        floor, stairs: true,
      }, { x: b.x, y: b.y, z: b.z, floor: b.floor, stairs: true });
      floor = b.floor; x = b.x; z = b.z;
    }
    const last = this.findPathSameFloor(floor, x, z, gx, gz);
    if (!last) return null;
    route.push(...last);
    return route;
  }
}
