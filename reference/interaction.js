/**
 * interaction.js — Actors, occupancy locks and the walk -> approach -> rotate -> sit -> stand -> exit state machine.
 *
 * - Strict reservation lock: furniture.occupiedBy / capacity (a chair holds ONE actor; a 2nd request is rejected
 *   with reason "already_occupied", even while the first actor is still walking toward the chair).
 * - Thanwa = primary (player-controlled / UI-driven) actor. barista, mintra, kiran, ren = lightweight, non-LLM
 *   autonomous NPCs. setCharacterCount(n) spawns extra animated actors for the 50-character benchmark.
 */

import {
  SCALE, floorBaseY, vectorToFacing, rotationToFacing, oppositeFacing,
} from './scale.js';

export const ACTOR_STATES = Object.freeze({
  IDLE: 'idle', WALK: 'walk', APPROACH: 'approach', ROTATE: 'rotate',
  SIT: 'sit', WORK: 'work', STAND: 'stand', EXIT: 'exit',
});

const SPRITE_BASES = ['thanwa', 'barista', 'mintra', 'kiran', 'ren'];
const BODY_RADIUS = 0.28;

function rnd(a, b) { return a + Math.random() * (b - a); }

export class CharacterActor {
  constructor(cfg) {
    this.id = cfg.id;
    this.name = cfg.name || cfg.id;
    this.role = cfg.role || 'Customer';
    this.spriteBase = cfg.spriteBase || cfg.id;
    this.isPrimary = !!cfg.isPrimary;
    this.behavior = cfg.behavior || 'idle';
    this.floor = cfg.floor ?? 1;
    this.x = cfg.x; this.z = cfg.z;
    this.y = cfg.y ?? floorBaseY(this.floor);
    this.facing = cfg.facing || 'SE';
    this.state = cfg.state || ACTOR_STATES.IDLE;
    this.walkSpeed = cfg.walkSpeed ?? 1.9;
    this.vx = 0; this.vz = 0;
    this.path = [];
    this.pathIndex = 0;
    this.animTimer = Math.random() * 3;
    this.animFrame = 0;
    this.stateTimer = 0;
    this.targetFurniture = null;
    this.seatedFurnitureId = null;
    this.seatHeight = 0;
    this.slide = null;            // {x0,z0,x1,z1,y0,y1,t,dur}
    this.onArrive = null;
    this.aiTimer = rnd(1.5, 4);
    this.aiStep = 0;
    this.stuckTimer = 0;
    this.lastCommand = '';
    this.sprite = '';             // last resolved sprite key (renderer reads)
  }

  isSeated() { return this.state === ACTOR_STATES.SIT; }

  spriteKey(assets) {
    const base = this.spriteBase, dir = this.facing;
    let anim = 'idle', frames = 2;
    switch (this.state) {
      case ACTOR_STATES.WALK: case ACTOR_STATES.EXIT:
        anim = 'walk'; frames = base === 'thanwa' ? 6 : 2; break;
      case ACTOR_STATES.SIT: anim = 'sit'; frames = 1; break;
      case ACTOR_STATES.WORK: anim = 'work'; frames = 1; break;
      case ACTOR_STATES.APPROACH: case ACTOR_STATES.ROTATE: case ACTOR_STATES.STAND:
        anim = 'idle'; frames = 2; break;
      default: break;
    }
    const k = `characters/${base}_${dir}_${anim}_${this.animFrame % frames}`;
    if (!assets || assets.has(k)) return k;
    const k0 = `characters/${base}_${dir}_${anim}_0`;
    if (assets.has(k0)) return k0;
    return `characters/${base}_${dir}_idle_0`;
  }

  summary() {
    return {
      id: this.id, name: this.name, role: this.role, state: this.state, floor: this.floor,
      x: +this.x.toFixed(3), y: +this.y.toFixed(3), z: +this.z.toFixed(3), facing: this.facing,
      seatHeight: this.seatHeight, seatedFurnitureId: this.seatedFurnitureId,
      targetFurnitureId: this.targetFurniture ? this.targetFurniture.id : null,
      pathRemaining: Math.max(0, this.path.length - this.pathIndex),
    };
  }
}

export class InteractionManager {
  constructor(buildingSystem, nav) {
    this.bs = buildingSystem;
    this.nav = nav;
    this.actors = new Map();
    this.actorList = [];
    this.thanwa = null;
    this.benchIds = [];
    this.autonomous = true;
    this.lastLockTest = null;
    this.events = [];             // ring of recent state events for debugging/tests
    this._pathBudget = 0;
  }

  _log(msg) {
    this.events.push(msg);
    if (this.events.length > 80) this.events.shift();
  }

  /** (Re)create the five story actors from building.characters and clear all locks. */
  resetActors() {
    for (const f of this.bs.getFurnitureInstances()) f.occupiedBy = null;
    this.actors.clear();
    this.benchIds.length = 0;
    for (const c of this.bs.getCharacterConfigs()) {
      const isThanwa = c.id === 'thanwa';
      const actor = new CharacterActor({
        id: c.id, name: c.name, role: c.role, spriteBase: c.id, isPrimary: !!c.isPrimary,
        floor: c.floor ?? 1, x: c.spawn.x, z: c.spawn.z, y: floorBaseY(c.floor ?? 1),
        facing: c.facing || 'SE', walkSpeed: isThanwa ? 2.4 : 1.7,
        behavior: isThanwa ? 'player' : ({ barista: 'barista', mintra: 'customer', kiran: 'waiter', ren: 'manager' }[c.id] || 'customer'),
      });
      if (c.id === 'barista') actor.state = ACTOR_STATES.WORK;
      this.actors.set(c.id, actor);
    }
    this.thanwa = this.actors.get('thanwa') || null;
    this._rebuildList();
    // Ren starts seated at the manager desk, working.
    const ren = this.actors.get('ren');
    if (ren) this.sitOnChair('ren', 'manager_chair_1', { instant: true });
  }

  _rebuildList() { this.actorList = Array.from(this.actors.values()); }
  getActor(id = 'thanwa') { return this.actors.get(id) || null; }
  getAllActors() { return this.actorList; }

  // ---------------------------------------------------------------- locks
  tryReserve(furnitureId, actorId) {
    const f = this.bs.getFurnitureById(furnitureId);
    if (!f) return { ok: false, reason: 'furniture_not_found', furnitureId, actorId };
    const capacity = f.capacity ?? 1;
    if (capacity < 1) return { ok: false, reason: 'zero_capacity', furnitureId, actorId };
    if (f.occupiedBy && f.occupiedBy !== actorId) {
      return { ok: false, reason: 'already_occupied', furnitureId, occupiedBy: f.occupiedBy, attemptedBy: actorId, capacity };
    }
    f.occupiedBy = actorId;
    return { ok: true, furnitureId, occupiedBy: actorId, capacity };
  }

  release(furnitureId, actorId = null) {
    const f = this.bs.getFurnitureById(furnitureId);
    if (!f) return false;
    if (actorId && f.occupiedBy && f.occupiedBy !== actorId) return false;
    f.occupiedBy = null;
    return true;
  }

  approachPoint(f) {
    const o = f.approachOffset || { x: 0, z: 0.7 };
    return { x: f.position.x + (o.x || 0), z: f.position.z + (o.z || 0), floor: f.floor ?? 1 };
  }

  // ------------------------------------------------------------ commands
  /** Walk to a point (on any floor). Cancels seats/reservations unless opts.keepReservation. */
  walkTo(actorId, floor, x, z, onArrive = null, opts = {}) {
    const a = this.getActor(actorId);
    if (!a) return { ok: false, reason: 'actor_not_found' };
    if (!opts.keepReservation) {
      if (a.seatedFurnitureId || a.targetFurniture) this.standUp(actorId, { immediate: true });
    }
    let path = this.nav.findPath(a.floor, a.x, a.z, floor, x, z);
    if (!path || !path.length) {
      this._log(`${actorId}: no path to ${floor}:${x.toFixed(1)},${z.toFixed(1)}`);
      if (a.floor !== floor) return { ok: false, reason: 'no_path', actorId };
      path = [{ x, y: floorBaseY(floor), z, floor }];
    }
    a.path = path; a.pathIndex = 0;
    a.state = opts.exit ? ACTOR_STATES.EXIT : ACTOR_STATES.WALK;
    a.onArrive = onArrive;
    a.slide = null;
    return { ok: true, actorId, waypoints: path.length, goal: { floor, x, z } };
  }

  /**
   * Walk -> approach -> rotate -> sit. Reservation is taken immediately so a second actor is rejected
   * even while the first is still walking. furnitureId optional (nearest free seat).
   */
  sitOnChair(actorId = 'thanwa', furnitureId = null, opts = {}) {
    const a = this.getActor(actorId);
    if (!a) return { ok: false, reason: 'actor_not_found' };
    let target = furnitureId ? this.bs.getFurnitureById(furnitureId) : null;
    if (furnitureId && !target) return { ok: false, reason: 'furniture_not_found', furnitureId };
    if (!target) target = this._nearestFreeSeat(a);
    if (!target) return { ok: false, reason: 'no_available_chair', actorId };
    if (!this.bs.isSeat(target)) return { ok: false, reason: 'not_a_seat', furnitureId: target.id };

    const res = this.tryReserve(target.id, actorId);
    if (!res.ok) return res;

    // drop previous seat (only now that the new one is secured)
    if (a.seatedFurnitureId && a.seatedFurnitureId !== target.id) this.standUp(actorId, { immediate: true });
    else if (a.targetFurniture && a.targetFurniture.id !== target.id) this.release(a.targetFurniture.id, actorId);

    a.targetFurniture = target;
    const seatH = target.seatHeight ?? SCALE.CHAIR_SEAT_M;
    const seatFloor = target.floor ?? 1;
    const seatFacing = rotationToFacing(target.rotation ?? 0);

    if (opts.instant) {
      this._seat(a, target, seatFacing, seatH);
      this._log(`${actorId}: instant sit ${target.id}`);
      return { ok: true, actorId, furnitureId: target.id, state: a.state, seatHeight: a.seatHeight, occupiedBy: target.occupiedBy };
    }

    const ap = this.approachPoint(target);
    const w = this.walkTo(actorId, seatFloor, ap.x, ap.z, (actor) => {
      actor.state = ACTOR_STATES.APPROACH;
      actor.stateTimer = 0.15;
      actor.facing = rotationToFacing(target.rotation ?? 0);
    }, { keepReservation: true });
    if (!w.ok) { this.release(target.id, actorId); a.targetFurniture = null; return w; }
    this._log(`${actorId}: walking to sit ${target.id}`);
    return { ok: true, actorId, furnitureId: target.id, state: a.state, pending: true, occupiedBy: target.occupiedBy, seatHeight: seatH };
  }

  _seat(a, f, facing, seatH) {
    a.floor = f.floor ?? 1;
    a.x = f.position.x; a.z = f.position.z;
    a.y = floorBaseY(a.floor);
    a.facing = facing;
    a.state = ACTOR_STATES.SIT;
    a.seatedFurnitureId = f.id;
    a.targetFurniture = f;
    a.seatHeight = seatH;
    a.path = []; a.pathIndex = 0; a.slide = null; a.vx = a.vz = 0;
  }

  _nearestFreeSeat(a) {
    let best = null, bd = 1e9;
    for (const f of this.bs.getFurnitureInstances()) {
      if (!this.bs.isSeat(f)) continue;
      if (f.occupiedBy && f.occupiedBy !== a.id) continue;
      const d = Math.hypot(f.position.x - a.x, f.position.z - a.z) + ((f.floor ?? 1) === a.floor ? 0 : 40);
      if (d < bd) { bd = d; best = f; }
    }
    return best;
  }

  standUp(actorId = 'thanwa', opts = {}) {
    const a = this.getActor(actorId);
    if (!a) return { ok: false, reason: 'actor_not_found' };
    const fid = a.seatedFurnitureId || (a.targetFurniture ? a.targetFurniture.id : null);
    const f = fid ? this.bs.getFurnitureById(fid) : null;
    if (fid) this.release(fid, actorId);
    const wasSeated = a.state === ACTOR_STATES.SIT || a.state === ACTOR_STATES.ROTATE;
    a.seatedFurnitureId = null; a.targetFurniture = null; a.seatHeight = 0;
    a.path = []; a.pathIndex = 0; a.onArrive = null;
    a.y = floorBaseY(a.floor);
    if (wasSeated && f) {
      const ap = this.approachPoint(f);
      const ok = this.nav.isWalkable(ap.floor, ap.x, ap.z);
      const tx = ok ? ap.x : a.x, tz = ok ? ap.z : a.z;
      if (opts.immediate) { a.x = tx; a.z = tz; a.state = ACTOR_STATES.IDLE; a.slide = null; }
      else {
        a.slide = { x0: a.x, z0: a.z, x1: tx, z1: tz, t: 0, dur: 0.25 };
        a.state = ACTOR_STATES.STAND;
        a.facing = oppositeFacing(rotationToFacing(f.rotation ?? 0));
      }
    } else if (a.state !== ACTOR_STATES.WALK && a.state !== ACTOR_STATES.EXIT) {
      a.state = ACTOR_STATES.IDLE;
    } else if (opts.immediate) {
      a.state = ACTOR_STATES.IDLE;
    }
    this._log(`${actorId}: stand up (released ${fid})`);
    return { ok: true, actorId, releasedFurnitureId: fid, state: a.state };
  }

  walkInside(actorId = 'thanwa') {
    const d = this.nav.doors.find((x) => x.id === 'main_entrance') || this.nav.doors[0];
    const z = this.bs.getZone('window_seat');
    const a = this.getActor(actorId);
    // via the door, then to the window-seat zone centre
    const first = d ? d.inside : { x: 9.35, z: 6.5, floor: 1 };
    const tx = z ? z.anchor.x : first.x, tz = z ? z.anchor.z : first.z;
    this.walkTo(actorId, 1, first.x, first.z, (actor) => {
      actor.state = ACTOR_STATES.IDLE;
    });
    return { ok: true, actorId, goal: { floor: 1, x: first.x, z: first.z }, then: { x: tx, z: tz }, outsideBefore: a ? !this.nav.isInsideBuilding(a.x, a.z) : null };
  }

  walkOutside(actorId = 'thanwa') {
    const z = this.bs.getZone('exit');
    const d = this.nav.doors.find((x) => x.id === 'main_entrance') || this.nav.doors[0];
    const tx = z ? z.anchor.x : d.outside.x, tz = z ? z.anchor.z : d.outside.z;
    return this.walkTo(actorId, 1, tx, tz, (a) => { a.state = ACTOR_STATES.IDLE; a.facing = 'SW'; }, { exit: true });
  }

  walkToZone(actorId, zoneId, onArrive = null) {
    const z = this.bs.getZone(zoneId);
    if (!z) return { ok: false, reason: 'zone_not_found', zoneId };
    return this.walkTo(actorId, z.floor ?? 1, z.anchor.x, z.anchor.z, onArrive);
  }

  walkToCounter(actorId = 'thanwa') {
    const counter = this.bs.getFurnitureById('barista_counter_1');
    const z = this.bs.getZone('cashier');
    let gx = z ? z.anchor.x : 8, gz = z ? z.anchor.z : 4.8;
    if (counter) { const ap = this.approachPoint(counter); gx = ap.x; gz = ap.z; }
    return this.walkTo(actorId, 1, gx, gz, (a) => { a.state = ACTOR_STATES.IDLE; a.facing = 'NE'; });
  }

  /** Floor 2: sit at the work chair (reservation honoured) via the stairs. */
  walkToWorkTable(actorId = 'thanwa') {
    const chair = this.bs.getFurnitureById('work_chair_1');
    if (chair && (!chair.occupiedBy || chair.occupiedBy === actorId)) return this.sitOnChair(actorId, chair.id);
    const z = this.bs.getZone('work_table');
    return this.walkTo(actorId, 2, z.anchor.x, z.anchor.z, (a) => { a.state = ACTOR_STATES.WORK; a.facing = 'SE'; });
  }

  /** Thanwa sits (instantly) then Mintra tries the same chair: must be rejected. */
  testDoubleOccupancy(furnitureId = 'indoor_chair_1') {
    const second = this.actors.has('mintra') ? 'mintra' : 'kiran';
    const f0 = this.bs.getFurnitureById(furnitureId);
    if (!f0) return { passed: false, reason: 'furniture_not_found' };
    if (f0.occupiedBy && f0.occupiedBy !== 'thanwa') this.standUp(f0.occupiedBy, { immediate: true });
    if (this.thanwa.seatedFurnitureId && this.thanwa.seatedFurnitureId !== furnitureId) this.standUp('thanwa', { immediate: true });
    const first = this.sitOnChair('thanwa', furnitureId, { instant: true });
    const secondTry = this.sitOnChair(second, furnitureId, { instant: true });
    const f = this.bs.getFurnitureById(furnitureId);
    const passed = first.ok && !secondTry.ok && secondTry.reason === 'already_occupied' && f.occupiedBy === 'thanwa' && (f.capacity ?? 1) === 1;
    this.lastLockTest = { passed, furnitureId, first, secondTry, occupiedBy: f.occupiedBy, capacity: f.capacity ?? 1, secondActor: second };
    return this.lastLockTest;
  }

  // ------------------------------------------------------- benchmark crowd
  setCharacterCount(total) {
    const target = Math.max(0, Math.min(80, Math.round(total)));
    for (const id of this.benchIds) {
      const a = this.actors.get(id);
      if (a && a.seatedFurnitureId) this.release(a.seatedFurnitureId, id);
      this.actors.delete(id);
    }
    this.benchIds.length = 0;
    const base = Math.min(this.actors.size, 5);
    const n = Math.max(0, target - base);
    for (let i = 0; i < n; i++) {
      const id = `bench_${i + 1}`;
      const floor = i % 5 === 4 ? 2 : 1;
      const p = this._randomWalkable(floor, i % 2 === 0 ? 'any' : 'street');
      const a = new CharacterActor({
        id, name: `Visitor ${i + 1}`, role: 'Customer', spriteBase: SPRITE_BASES[i % SPRITE_BASES.length],
        floor, x: p.x, z: p.z, facing: ['SE', 'SW', 'NE', 'NW'][i % 4], walkSpeed: 1.2 + (i % 7) * 0.12,
        behavior: 'bench',
      });
      a.aiTimer = rnd(0, 2);
      this.actors.set(id, a);
      this.benchIds.push(id);
    }
    this._rebuildList();
    return this.actors.size;
  }

  _randomWalkable(floor, zone = 'any') {
    const nav = this.nav;
    for (let k = 0; k < 60; k++) {
      let x, z;
      if (floor >= 2) { x = rnd(2.6, 9.8); z = rnd(2.6, 7.8); }
      else if (zone === 'street') { x = rnd(0.5, 13.5); z = rnd(8.6, 11.5); }
      else { x = rnd(0.5, 13.5); z = rnd(0.5, 11.5); }
      if (nav.isWalkable(floor, x, z) && nav.getCell(floor, nav.col(x), nav.row(z)) === 0) return { x, z };
    }
    return { x: 7.5, z: 9.2 };
  }

  // ------------------------------------------------------------- update
  update(dt) {
    const d = Math.min(0.1, Math.max(0, dt));
    this._pathBudget = 3;
    const list = this.actorList;
    for (let i = 0; i < list.length; i++) this._updateActor(list[i], d);
    // door open flags are derived by the building system from actor positions
  }

  _updateActor(a, dt) {
    const moving = a.state === ACTOR_STATES.WALK || a.state === ACTOR_STATES.EXIT;
    a.animTimer += dt * (moving ? 7.5 : 1.6);
    a.animFrame = Math.floor(a.animTimer);

    switch (a.state) {
      case ACTOR_STATES.APPROACH:
        a.stateTimer -= dt;
        if (a.stateTimer <= 0 && a.targetFurniture) {
          const f = a.targetFurniture;
          a.state = ACTOR_STATES.ROTATE;
          a.facing = rotationToFacing(f.rotation ?? 0);
          a.slide = { x0: a.x, z0: a.z, x1: f.position.x, z1: f.position.z, t: 0, dur: 0.3 };
        }
        return;
      case ACTOR_STATES.ROTATE: {
        const s = a.slide;
        if (!s || !a.targetFurniture) { a.state = ACTOR_STATES.IDLE; return; }
        s.t += dt;
        const k = Math.min(1, s.t / s.dur);
        a.x = s.x0 + (s.x1 - s.x0) * k; a.z = s.z0 + (s.z1 - s.z0) * k;
        if (k >= 1) {
          const f = a.targetFurniture;
          this._seat(a, f, rotationToFacing(f.rotation ?? 0), f.seatHeight ?? SCALE.CHAIR_SEAT_M);
          this._log(`${a.id}: seated on ${f.id} (seatHeight ${a.seatHeight})`);
        }
        return;
      }
      case ACTOR_STATES.STAND: {
        const s = a.slide;
        if (!s) { a.state = ACTOR_STATES.IDLE; return; }
        s.t += dt;
        const k = Math.min(1, s.t / s.dur);
        a.x = s.x0 + (s.x1 - s.x0) * k; a.z = s.z0 + (s.z1 - s.z0) * k;
        if (k >= 1) { a.state = ACTOR_STATES.IDLE; a.slide = null; }
        return;
      }
      case ACTOR_STATES.WALK: case ACTOR_STATES.EXIT:
        this._moveAlongPath(a, dt);
        return;
      default:
        break;
    }
    if (this.autonomous && !a.isPrimary) this._think(a, dt);
  }

  _moveAlongPath(a, dt) {
    if (a.pathIndex >= a.path.length) { this._arrive(a); return; }
    const wp = a.path[a.pathIndex];
    const dx = wp.x - a.x, dz = wp.z - a.z;
    const dist = Math.hypot(dx, dz);
    const speed = a.walkSpeed;
    let wantX = 0, wantZ = 0;
    if (dist > 1e-4) { wantX = (dx / dist) * speed; wantZ = (dz / dist) * speed; }

    // Light separation steering from other actors on the same floor (smooth obstacle avoidance)
    const list = this.actorList;
    let sepX = 0, sepZ = 0;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (o === a || o.floor !== a.floor) continue;
      const ox = a.x - o.x, oz = a.z - o.z;
      const dd = ox * ox + oz * oz;
      const R = BODY_RADIUS * 2.2;
      if (dd < R * R && dd > 1e-6) {
        const m = Math.sqrt(dd);
        const push = (R - m) / R;
        sepX += (ox / m) * push; sepZ += (oz / m) * push;
      }
    }
    wantX += sepX * speed * 1.2; wantZ += sepZ * speed * 1.2;

    // velocity smoothing
    const k = 1 - Math.exp(-12 * dt);
    a.vx += (wantX - a.vx) * k; a.vz += (wantZ - a.vz) * k;
    let stepX = a.vx * dt, stepZ = a.vz * dt;

    // do not overshoot the waypoint
    const sl = Math.hypot(stepX, stepZ);
    if (sl >= dist && dist > 0) { stepX = dx; stepZ = dz; }

    // wall sliding
    const floor = wp.stairs ? a.floor : a.floor;
    let nx = a.x + stepX, nz = a.z + stepZ;
    if (!this.nav.isWalkable(floor, nx, nz) && !wp.stairs) {
      if (this.nav.isWalkable(floor, nx, a.z)) nz = a.z;
      else if (this.nav.isWalkable(floor, a.x, nz)) nx = a.x;
      else { nx = a.x; nz = a.z; }
    }
    const moved = Math.hypot(nx - a.x, nz - a.z);
    // vertical (stairs ramp) follows horizontal progress
    if (Math.abs(wp.y - a.y) > 1e-3 && dist > 1e-4) {
      const ratio = Math.min(1, moved / dist);
      a.y += (wp.y - a.y) * ratio;
    }
    a.x = nx; a.z = nz;
    if (moved > 1e-4) a.facing = vectorToFacing(stepX, stepZ, a.facing);

    if (moved < speed * dt * 0.1) a.stuckTimer += dt; else a.stuckTimer = 0;
    const reach = (dist < 0.08) || (sl >= dist && dist > 0);
    if (reach || a.stuckTimer > 1.2) {
      a.x = wp.x; a.z = wp.z; a.y = wp.y ?? a.y;
      if (wp.floor) a.floor = wp.floor;
      a.pathIndex++;
      a.stuckTimer = 0;
      if (a.pathIndex >= a.path.length) this._arrive(a);
    }
  }

  _arrive(a) {
    a.path = []; a.pathIndex = 0; a.vx = a.vz = 0;
    const cb = a.onArrive; a.onArrive = null;
    if (cb) cb(a); else a.state = ACTOR_STATES.IDLE;
  }

  // ------------------------------------------------- non-LLM NPC behaviours
  _think(a, dt) {
    if (a.behavior === 'barista') { a.state = ACTOR_STATES.WORK; return; }
    a.aiTimer -= dt;
    if (a.aiTimer > 0) return;

    if (a.behavior === 'bench') {
      if (this._pathBudget <= 0) { a.aiTimer = 0.05; return; }
      this._pathBudget--;
      const p = this._randomWalkable(a.floor, 'any');
      this.walkTo(a.id, a.floor, p.x, p.z);
      a.aiTimer = rnd(0.5, 3);
      return;
    }
    if (a.state === ACTOR_STATES.SIT) {
      if (a.behavior === 'manager' && Math.random() < 0.7) { a.aiTimer = rnd(10, 25); return; }
      this.standUp(a.id);
      a.aiTimer = rnd(1.5, 3.5);
      return;
    }
    if (this._pathBudget <= 0) { a.aiTimer = 0.1; return; }
    this._pathBudget--;

    if (a.behavior === 'customer') {
      if (Math.random() < 0.6) {
        const seat = this._nearestFreeSeat(a);
        if (seat && (seat.floor ?? 1) === 1 && this.sitOnChair(a.id, seat.id).ok) { a.aiTimer = rnd(12, 24); return; }
      }
      this._wanderZones(a, ['entrance', 'cashier', 'window_seat', 'patio']);
    } else if (a.behavior === 'waiter') {
      this._wanderZones(a, ['window_seat', 'patio', 'coffee_machine', 'cashier']);
    } else if (a.behavior === 'manager') {
      if (a.floor === 2 && Math.random() < 0.7) this.sitOnChair(a.id, 'manager_chair_1');
      else this._wanderZones(a, ['manager_desk', 'work_table']);
    }
    a.aiTimer = rnd(6, 14);
  }

  _wanderZones(a, ids) {
    const id = ids[(Math.random() * ids.length) | 0];
    const z = this.bs.getZone(id);
    if (!z) return;
    const gx = z.anchor.x + rnd(-0.6, 0.6), gz = z.anchor.z + rnd(-0.5, 0.5);
    this.walkTo(a.id, z.floor ?? 1, gx, gz);
  }
}
