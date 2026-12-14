/**
 * scale.js — Central 2.5D isometric projection & world scale standard
 * Anchored to Thanwa = 1.75m height in EVOLVE-LAB Modular High Pixel Art.
 */

export const SCALE = Object.freeze({
  TILE_W: 128,            // 1.0 m x 1.0 m ground tile width in px (exact 2:1 iso)
  TILE_H: 64,             // 1.0 m x 1.0 m ground tile height in px
  HALF_TILE_W: 64,        // TILE_W / 2
  HALF_TILE_H: 32,        // TILE_H / 2
  PPM_Y: 64,              // Vertical pixels per meter
  GRID_STEP_M: 0.5,       // Walkable collision grid cell size in meters

  // Canonical physical dimensions (meters)
  THANWA_HEIGHT_M: 1.75,  // 112 px
  DOOR_HEIGHT_M: 2.1,     // 134 px
  FLOOR_HEIGHT_M: 3.0,    // 192 px
  CHAIR_SEAT_M: 0.45,     // 29 px
  TABLE_HEIGHT_M: 0.75,   // 48 px
  COUNTER_HEIGHT_M: 1.05, // 67 px
  TREE_HEIGHT_M: 4.8,     // 307 px

  // Derived pixel heights
  THANWA_HEIGHT_PX: Math.round(1.75 * 64),
  DOOR_HEIGHT_PX: Math.round(2.1 * 64),
  FLOOR_HEIGHT_PX: Math.round(3.0 * 64),
  CHAIR_SEAT_PX: Math.round(0.45 * 64),
  TABLE_HEIGHT_PX: Math.round(0.75 * 64),
  COUNTER_HEIGHT_PX: Math.round(1.05 * 64),
  TREE_HEIGHT_PX: Math.round(4.8 * 64),
});

export const TILE_W = SCALE.TILE_W;
export const TILE_H = SCALE.TILE_H;
export const PPM_Y = SCALE.PPM_Y;
export const THANWA_HEIGHT_M = SCALE.THANWA_HEIGHT_M;
export const DOOR_HEIGHT_M = SCALE.DOOR_HEIGHT_M;
export const FLOOR_HEIGHT_M = SCALE.FLOOR_HEIGHT_M;
export const CHAIR_SEAT_M = SCALE.CHAIR_SEAT_M;
export const TABLE_HEIGHT_M = SCALE.TABLE_HEIGHT_M;

/**
 * Convert world coordinates (meters) to isometric world-pixel coordinates.
 * +x goes down-right (SE), +z goes down-left (SW), +y goes up.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {{sx:number, sy:number}} [out] Optional target object to avoid GC allocations
 * @returns {{sx:number, sy:number}}
 */
export function worldToIso(x, y, z, out = { sx: 0, sy: 0 }) {
  out.sx = (x - z) * SCALE.HALF_TILE_W;
  out.sy = (x + z) * SCALE.HALF_TILE_H - y * SCALE.PPM_Y;
  return out;
}

/**
 * Convert isometric world-pixel coordinates back to world (x, z) on a given elevation plane y (meters).
 * @param {number} sx
 * @param {number} sy
 * @param {number} [y=0]
 * @param {{x:number, y:number, z:number}} [out]
 * @returns {{x:number, y:number, z:number}}
 */
export function isoToWorld(sx, sy, y = 0, out = { x: 0, y: 0, z: 0 }) {
  const syAdj = sy + y * SCALE.PPM_Y;
  const a = sx / SCALE.HALF_TILE_W; // x - z
  const b = syAdj / SCALE.HALF_TILE_H; // x + z
  out.x = 0.5 * (a + b);
  out.y = y;
  out.z = 0.5 * (b - a);
  return out;
}

/**
 * Compute floor base elevation in meters for 1-indexed floor number.
 * Floor 1 => 0m, Floor 2 => 3.0m, Roof => 6.0m.
 */
export function floorBaseY(floorNumber, floorHeightM = SCALE.FLOOR_HEIGHT_M) {
  return Math.max(0, (floorNumber - 1) * floorHeightM);
}

/**
 * Convert direction vector (dx, dz) in world space to 4-way isometric facing key: 'SE' | 'SW' | 'NE' | 'NW'.
 * +x = SE, +z = SW, -x = NW, -z = NE.
 */
export function vectorToFacing(dx, dz, fallback = 'SE') {
  if (Math.abs(dx) < 1e-4 && Math.abs(dz) < 1e-4) return fallback;
  if (Math.abs(dx) >= Math.abs(dz)) {
    return dx >= 0 ? 'SE' : 'NW';
  }
  return dz >= 0 ? 'SW' : 'NE';
}

/**
 * Convert rotation in degrees (0, 90, 180, 270) to canonical facing string.
 * 0 -> SE (+x), 90 -> SW (+z), 180 -> NW (-x), 270 -> NE (-z)
 */
export function rotationToFacing(deg) {
  const n = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  if (n === 0) return 'SE';
  if (n === 90) return 'SW';
  if (n === 180) return 'NW';
  return 'NE';
}

/**
 * Opposite facing direction (e.g., chair facing SE -> approach from SE facing NW, etc.)
 */
export function oppositeFacing(facing) {
  switch (facing) {
    case 'SE': return 'NW';
    case 'NW': return 'SE';
    case 'SW': return 'NE';
    case 'NE': return 'SW';
    default: return 'SE';
  }
}

/**
 * Convert meters to vertical pixels.
 */
export function metersToPxY(meters) {
  return meters * SCALE.PPM_Y;
}
