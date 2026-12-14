/**
 * depth-sort.js — Explicit layered painter's algorithm for 2.5D isometric rendering
 *
 * Layer Order (strictly enforced):
 *   0  TERRAIN            (roads, sidewalks, grass, patio)
 *   10 FOUNDATION         (building slab & base shadow)
 *   20 F1_GROUND          (floor 1 interior flooring)
 *   30 F1_BACK_WALLS      (NW / NE walls behind interior)
 *   40 F1_DYNAMIC         (F1 furniture _back, characters, furniture _front — depth-sorted by iso footprint)
 *   50 F1_FRONT_WALLS     (SW / SE cutaway-aware front walls & doors)
 *   60 F2_GROUND          (floor 2 slab & flooring)
 *   70 F2_BACK_WALLS      (floor 2 NW / NE walls)
 *   80 F2_DYNAMIC         (F2 furniture & characters — depth-sorted by iso footprint)
 *   90 F2_FRONT_WALLS     (floor 2 SW / SE front walls & balconies)
 *   100 ROOF              (roof structure & rooftop props)
 *   110 EXTERIOR_TALL     (tall street trees/lamps in front of building, or sorted in F1_DYNAMIC by iso depth)
 *   120 EMISSIVE_FX       (additive lights, labels, overlays)
 *
 * Uses a reusable pre-allocated queue array to guarantee zero per-frame garbage.
 */

export const RENDER_LAYER = Object.freeze({
  TERRAIN: 0,
  FOUNDATION: 10,
  EXT_BACK: 15,        // outdoor props / actors BEHIND the building (x < wall or z < wall)
  F1_GROUND: 20,
  F1_BACK_WALLS: 30,
  F1_DYNAMIC: 40,
  F1_FRONT_WALLS: 50,
  F2_GROUND: 60,
  F2_BACK_WALLS: 70,
  F2_DYNAMIC: 80,
  F2_FRONT_WALLS: 90,
  F3_GROUND: 100,
  F3_BACK_WALLS: 110,
  F3_DYNAMIC: 120,
  F3_FRONT_WALLS: 130,
  ROOF: 140,
  EXT_FRONT: 150,      // outdoor props / actors IN FRONT of the building (street, patio, door)
  OVERLAY: 160,
});

export const LAYER_COUNT = 176;

/**
 * Compute deterministic isometric depth key for a dynamic object.
 * Larger (x + z) is closer to the camera (drawn later).
 *
 * For split-occlusion furniture (like chairs with _back and _front parts):
 *   - partBias = -0.18 for '_back' (drawn behind a seated actor at the same tile)
 *   - partBias =  0.00 for actors & standard props
 *   - partBias = +0.18 for '_front' (drawn in front of a seated actor's legs/body)
 */
export function computeIsoDepth(x, z, y = 0, partBias = 0) {
  return (x + z) + y * 0.01 + partBias;
}

/**
 * Compute dynamic layer index for a given floor (1 or 2).
 */
export function dynamicLayerForFloor(floor) {
  if (floor === 2) return RENDER_LAYER.F2_DYNAMIC;
  if (floor === 3) return RENDER_LAYER.F3_DYNAMIC;
  if (floor >= 4) return RENDER_LAYER.ROOF;
  return RENDER_LAYER.F1_DYNAMIC;
}

/**
 * Zero-GC Reusable DrawQueue for painter's algorithm sorting.
 */
export class DrawQueue {
  constructor(initialCapacity = 2048) {
    this._pool = new Array(initialCapacity);
    for (let i = 0; i < initialCapacity; i++) {
      this._pool[i] = this._createSlot();
    }
    this._items = new Array(initialCapacity);
    this.count = 0;
  }

  _createSlot() {
    return {
      layer: 0,
      depth: 0,
      tie: 0,
      kind: 0,      // 0 = sprite, 1 = custom callback, 2 = shadow
      spriteKey: null,
      sx: 0,
      sy: 0,
      alpha: 1,
      flipX: false,
      scaleX: 1,
      scaleY: 1,
      customFn: null,
      customData: null,
      tint: null,
    };
  }

  clear() {
    // Release references to custom closures/data only on used items so nothing leaks
    for (let i = 0; i < this.count; i++) {
      const slot = this._items[i];
      slot.customFn = null;
      slot.customData = null;
      slot.spriteKey = null;
      slot.tint = null;
    }
    this.count = 0;
  }

  _acquire() {
    const idx = this.count++;
    if (idx >= this._pool.length) {
      const newCap = this._pool.length * 2;
      for (let i = this._pool.length; i < newCap; i++) {
        this._pool.push(this._createSlot());
      }
    }
    const slot = this._pool[idx];
    this._items[idx] = slot;
    return slot;
  }

  pushSprite(layer, depth, spriteKey, sx, sy, alpha = 1, tie = 0, flipX = false, scaleX = 1, scaleY = 1) {
    const slot = this._acquire();
    slot.layer = layer;
    slot.depth = depth;
    slot.tie = tie;
    slot.kind = 0;
    slot.spriteKey = spriteKey;
    slot.sx = sx;
    slot.sy = sy;
    slot.alpha = alpha;
    slot.flipX = flipX;
    slot.scaleX = scaleX;
    slot.scaleY = scaleY;
    slot.customFn = null;
    slot.customData = null;
    slot.tint = null;
    return slot;
  }

  pushCustom(layer, depth, customFn, customData = null, tie = 0) {
    const slot = this._acquire();
    slot.layer = layer;
    slot.depth = depth;
    slot.tie = tie;
    slot.kind = 1;
    slot.spriteKey = null;
    slot.sx = 0;
    slot.sy = 0;
    slot.alpha = 1;
    slot.flipX = false;
    slot.scaleX = 1;
    slot.scaleY = 1;
    slot.customFn = customFn;
    slot.customData = customData;
    slot.tint = null;
    return slot;
  }

  /**
   * Sort active portion [0, count) in-place using insertion sort when small or Timsort/hybrid.
   * Since JS Array.prototype.sort allocates minimally and we avoid slicing by sorting a view or
   * using an in-place iterative mergesort / introsort, we implement an allocation-free in-place
   * quicksort + insertion sort hybrid over [0, count).
   */
  sort() {
    const n = this.count;
    if (n <= 1) return;
    this._quicksort(this._items, 0, n - 1);
  }

  _compare(a, b) {
    if (a.layer !== b.layer) return a.layer - b.layer;
    const d = a.depth - b.depth;
    if (d !== 0) return d;
    return a.tie - b.tie;
  }

  _insertionSort(arr, lo, hi) {
    for (let i = lo + 1; i <= hi; i++) {
      const key = arr[i];
      let j = i - 1;
      while (j >= lo && this._compare(arr[j], key) > 0) {
        arr[j + 1] = arr[j];
        j--;
      }
      arr[j + 1] = key;
    }
  }

  _quicksort(arr, lo, hi) {
    while (lo < hi) {
      if (hi - lo < 20) {
        this._insertionSort(arr, lo, hi);
        return;
      }
      // Median-of-three pivot
      const mid = (lo + hi) >> 1;
      if (this._compare(arr[mid], arr[lo]) < 0) {
        const t = arr[lo]; arr[lo] = arr[mid]; arr[mid] = t;
      }
      if (this._compare(arr[hi], arr[lo]) < 0) {
        const t = arr[lo]; arr[lo] = arr[hi]; arr[hi] = t;
      }
      if (this._compare(arr[hi], arr[mid]) < 0) {
        const t = arr[mid]; arr[mid] = arr[hi]; arr[hi] = t;
      }
      const pivot = arr[mid];
      let i = lo;
      let j = hi;
      while (i <= j) {
        while (this._compare(arr[i], pivot) < 0) i++;
        while (this._compare(arr[j], pivot) > 0) j--;
        if (i <= j) {
          const tmp = arr[i];
          arr[i] = arr[j];
          arr[j] = tmp;
          i++;
          j--;
        }
      }
      // Tail-call optimize the larger partition to keep stack O(log n)
      if (j - lo < hi - i) {
        if (lo < j) this._quicksort(arr, lo, j);
        lo = i;
      } else {
        if (i < hi) this._quicksort(arr, i, hi);
        hi = j;
      }
    }
  }

  get items() {
    return this._items;
  }
}
