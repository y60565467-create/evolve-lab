/**
 * camera.js — Isometric 2.5D camera controller
 * Supports mouse drag pan, wheel zoom-to-cursor, touch drag & pinch zoom,
 * discrete zoom presets, pixel snapping, integer zoom option, focusBuilding,
 * followCharacter, and frustum culling bounds.
 */

import { worldToIso, isoToWorld } from './scale.js';

export const ZOOM_PRESETS = Object.freeze([0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 4.0]);

export class Camera2D {
  constructor(options = {}) {
    // World-iso center point currently at viewport center
    this.x = options.x ?? 0;
    this.y = options.y ?? 140;
    this.zoom = options.zoom ?? 0.75;
    this.minZoom = options.minZoom ?? 0.08;
    this.maxZoom = options.maxZoom ?? 4.5;

    this.viewportWidth = options.viewportWidth ?? 1280;
    this.viewportHeight = options.viewportHeight ?? 720;

    // Rendering fidelity options
    this.pixelSnap = options.pixelSnap ?? true;
    this.integerZoom = options.integerZoom ?? false;

    // Smooth target (optional lerp for follow/focus)
    this.followTarget = null; // () => {x, y, z} or object with {x, y, z}
    this.followOffsetY = -56; // focus chest height of character

    // Default building focus point (world iso)
    this.defaultFocus = { x: 64, y: 214, zoom: 0.75 };
    // Horizontal offset of the interactive panel inside the canvas (compare modes)
    this.inputOffsetX = 0;

    // Pointer interaction state
    this._pointers = new Map();
    this._dragging = false;
    this._startPoint = null;
    this._canvas = null;
    this._boundListeners = [];
    this._onUserMove = options.onUserMove || null;
    this._onClickWorld = options.onClickWorld || null;

    // Reusable frustum object (zero per-frame allocation)
    this._frustum = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
    this._tmpIso = { sx: 0, sy: 0 };
  }

  setViewport(width, height) {
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
  }

  /** Effective zoom taking integerZoom mode into account */
  getEffectiveZoom() {
    if (!this.integerZoom) return this.zoom;
    if (this.zoom >= 1) return Math.max(1, Math.round(this.zoom));
    // Sub-1x crisp powers-of-two / fractions: 0.25, 0.5, 1
    if (this.zoom <= 0.35) return 0.25;
    if (this.zoom <= 0.72) return 0.5;
    return 1.0;
  }

  setZoom(nextZoom, anchorClientX = null, anchorClientY = null) {
    const clamped = Math.max(this.minZoom, Math.min(this.maxZoom, nextZoom));
    if (anchorClientX !== null && anchorClientY !== null) {
      const worldBefore = this.screenToIso(anchorClientX, anchorClientY);
      this.zoom = clamped;
      const eff = this.getEffectiveZoom();
      const dx = anchorClientX - this.viewportWidth * 0.5;
      const dy = anchorClientY - this.viewportHeight * 0.5;
      this.x = worldBefore.sx - dx / eff;
      this.y = worldBefore.sy - dy / eff;
    } else {
      this.zoom = clamped;
    }
    this._clampBounds();
  }

  setZoomPreset(presetOrPercent) {
    const z = presetOrPercent > 10 ? presetOrPercent / 100 : presetOrPercent;
    this.setZoom(z);
  }

  stepZoom(direction) {
    // Move to next/prev preset
    const current = this.zoom;
    if (direction > 0) {
      const next = ZOOM_PRESETS.find((p) => p > current + 0.02);
      this.setZoom(next ?? ZOOM_PRESETS[ZOOM_PRESETS.length - 1]);
    } else {
      const prev = [...ZOOM_PRESETS].reverse().find((p) => p < current - 0.02);
      this.setZoom(prev ?? ZOOM_PRESETS[0]);
    }
  }

  panByScreen(dxScreen, dyScreen) {
    const eff = this.getEffectiveZoom();
    this.x -= dxScreen / eff;
    this.y -= dyScreen / eff;
    this._clampBounds();
  }

  _clampBounds() {
    // Generous bounds supporting up to 100-building stress grid (10x10 blocks)
    const limit = 28000;
    if (this.x < -limit) this.x = -limit;
    if (this.x > limit) this.x = limit;
    if (this.y < -limit) this.y = -limit;
    if (this.y > limit) this.y = limit;
  }

  setDefaultFocus(isoX, isoY, zoom = 0.75) {
    this.defaultFocus = { x: isoX, y: isoY, zoom };
  }

  reset() {
    this.followTarget = null;
    this.x = this.defaultFocus.x;
    this.y = this.defaultFocus.y;
    this.zoom = this.defaultFocus.zoom;
  }

  focusBuilding(buildingOrBounds = null, customZoom = null) {
    this.followTarget = null;
    if (!buildingOrBounds) {
      this.reset();
      return;
    }
    if (typeof buildingOrBounds.centerX === 'number' && typeof buildingOrBounds.centerZ === 'number') {
      const iso = worldToIso(
        buildingOrBounds.centerX,
        buildingOrBounds.centerY ?? 1.5,
        buildingOrBounds.centerZ,
        this._tmpIso
      );
      this.x = iso.sx;
      this.y = iso.sy;
    } else if (typeof buildingOrBounds.sx === 'number' && typeof buildingOrBounds.sy === 'number') {
      this.x = buildingOrBounds.sx;
      this.y = buildingOrBounds.sy;
    } else {
      this.x = this.defaultFocus.x;
      this.y = this.defaultFocus.y;
    }

    if (customZoom !== null) {
      this.setZoom(customZoom);
    } else {
      // Fit nicely in viewport (~1400x920 hero frame)
      const fit = Math.min(this.viewportWidth / 1500, this.viewportHeight / 980);
      this.setZoom(Math.max(0.5, Math.min(1.0, Math.round(fit * 4) / 4)));
    }
  }

  followCharacter(actorOrGetter) {
    this.followTarget = actorOrGetter || null;
    if (this.followTarget) {
      this.update(1); // Snap immediately on initial follow
    }
  }

  stopFollow() {
    this.followTarget = null;
  }

  update(dt = 0.016) {
    if (!this.followTarget) return;
    const pos = typeof this.followTarget === 'function' ? this.followTarget() : this.followTarget;
    if (!pos) return;
    const iso = worldToIso(pos.x, pos.y ?? 0, pos.z, this._tmpIso);
    const tx = iso.sx;
    const ty = iso.sy + this.followOffsetY;
    const alpha = dt >= 0.99 ? 1 : 1 - Math.exp(-9 * dt);
    this.x += (tx - this.x) * alpha;
    this.y += (ty - this.y) * alpha;
  }

  /**
   * Apply camera transform to a CanvasRenderingContext2D.
   * Note: caller should ctx.save() before and ctx.restore() after.
   */
  applyTransform(ctx, offsetX = 0) {
    const eff = this.getEffectiveZoom();
    let tx = this.viewportWidth * 0.5 - this.x * eff;
    let ty = this.viewportHeight * 0.5 - this.y * eff;
    if (this.pixelSnap) {
      tx = Math.round(tx);
      ty = Math.round(ty);
    }
    ctx.setTransform(eff, 0, 0, eff, tx + offsetX, ty);
  }

  /** Convert iso world-pixel to screen pixel */
  isoToScreen(sx, sy, out = { x: 0, y: 0 }) {
    const eff = this.getEffectiveZoom();
    let ox = this.viewportWidth * 0.5 - this.x * eff;
    let oy = this.viewportHeight * 0.5 - this.y * eff;
    if (this.pixelSnap) {
      ox = Math.round(ox);
      oy = Math.round(oy);
    }
    out.x = ox + sx * eff;
    out.y = oy + sy * eff;
    return out;
  }

  /** Convert screen pixel (relative to canvas top-left) to iso world-pixel */
  screenToIso(screenX, screenY, out = { sx: 0, sy: 0 }) {
    const eff = this.getEffectiveZoom();
    const ox = this.viewportWidth * 0.5 - this.x * eff;
    const oy = this.viewportHeight * 0.5 - this.y * eff;
    out.sx = (screenX - ox) / eff;
    out.sy = (screenY - oy) / eff;
    return out;
  }

  /** Convert screen pixel to world meters on elevation plane y */
  screenToWorld(screenX, screenY, y = 0) {
    const iso = this.screenToIso(screenX, screenY);
    return isoToWorld(iso.sx, iso.sy, y);
  }

  /**
   * Get visible iso-pixel frustum with padding (in world-iso pixels) for culling.
   */
  getFrustumBounds(padIso = 256) {
    const eff = this.getEffectiveZoom();
    const halfW = (this.viewportWidth * 0.5) / eff + padIso;
    const halfH = (this.viewportHeight * 0.5) / eff + padIso;
    this._frustum.minX = this.x - halfW;
    this._frustum.maxX = this.x + halfW;
    this._frustum.minY = this.y - halfH;
    this._frustum.maxY = this.y + halfH;
    return this._frustum;
  }

  /** Test if an axis-aligned iso box overlaps the current frustum */
  isBoxVisible(minX, minY, maxX, maxY, frustum = null) {
    const f = frustum || this.getFrustumBounds();
    return maxX >= f.minX && minX <= f.maxX && maxY >= f.minY && minY <= f.maxY;
  }

  attach(canvas) {
    this.detach();
    this._canvas = canvas;
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';

    const getGesture = () => {
      const vals = Array.from(this._pointers.values());
      if (vals.length >= 2) {
        const [a, b] = vals;
        return {
          x: (a.x + b.x) * 0.5,
          y: (a.y + b.y) * 0.5,
          span: Math.hypot(a.x - b.x, a.y - b.y),
        };
      }
      return vals[0] ? { x: vals[0].x, y: vals[0].y, span: 0 } : null;
    };

    const onWheel = (e) => {
      if (!e.deltaY) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const modeScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1;
      const delta = e.deltaY * modeScale;
      const factor = Math.exp(Math.max(-0.45, Math.min(0.45, -delta * 0.0018)));
      this.setZoom(this.zoom * factor, e.clientX - rect.left - this.inputOffsetX, e.clientY - rect.top);
      this._onUserMove?.('zoom');
    };

    const onPointerDown = (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (this._pointers.size >= 2) return;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (_) {}
      this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this._startPoint = this._pointers.size === 1 ? { x: e.clientX, y: e.clientY } : null;
      if (this._pointers.size > 1) this._dragging = true;
      canvas.style.cursor = 'grabbing';
    };

    const onPointerMove = (e) => {
      if (!this._pointers.has(e.pointerId)) return;
      const before = getGesture();
      if (this._startPoint && Math.hypot(e.clientX - this._startPoint.x, e.clientY - this._startPoint.y) < 4) {
        return;
      }
      this._startPoint = null;
      this._dragging = true;
      if (this.followTarget) {
        this.followTarget = null;
        this._onUserMove?.('unfollow');
      }
      this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const after = getGesture();
      if (before && after) {
        this.panByScreen(after.x - before.x, after.y - before.y);
        if (before.span > 2 && after.span > 2) {
          const rect = canvas.getBoundingClientRect();
          this.setZoom(this.zoom * (after.span / before.span), after.x - rect.left - this.inputOffsetX, after.y - rect.top);
        }
        this._onUserMove?.('pan');
      }
    };

    const onPointerEnd = (e) => {
      if (!this._pointers.delete(e.pointerId)) return;
      if (e.type === 'pointerup' && this._startPoint && !this._dragging && this._onClickWorld) {
        const rect = canvas.getBoundingClientRect();
        this._onClickWorld(e.clientX - rect.left - this.inputOffsetX, e.clientY - rect.top);
      }
      this._startPoint = null;
      if (this._pointers.size === 0) {
        this._dragging = false;
        canvas.style.cursor = 'grab';
      }
    };

    const bind = (target, ev, fn, opts) => {
      target.addEventListener(ev, fn, opts);
      this._boundListeners.push([target, ev, fn, opts]);
    };

    bind(canvas, 'wheel', onWheel, { passive: false });
    bind(canvas, 'pointerdown', onPointerDown);
    bind(canvas, 'pointermove', onPointerMove);
    bind(canvas, 'pointerup', onPointerEnd);
    bind(canvas, 'pointercancel', onPointerEnd);
    bind(canvas, 'lostpointercapture', onPointerEnd);
  }

  detach() {
    for (const [target, ev, fn, opts] of this._boundListeners) {
      target.removeEventListener(ev, fn, opts);
    }
    this._boundListeners.length = 0;
    this._pointers.clear();
    this._canvas = null;
  }

  getState() {
    return {
      x: Math.round(this.x * 100) / 100,
      y: Math.round(this.y * 100) / 100,
      zoom: Math.round(this.zoom * 1000) / 1000,
      effectiveZoom: this.getEffectiveZoom(),
      pixelSnap: this.pixelSnap,
      integerZoom: this.integerZoom,
      following: Boolean(this.followTarget),
    };
  }
}
