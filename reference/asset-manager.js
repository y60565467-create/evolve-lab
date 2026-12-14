/**
 * asset-manager.js — Modular Sprite Atlas & Pre-scaled MIP Level Manager
 * Loads assets/atlas.json + atlas.png (100%), atlas_50.png (50%), atlas_25.png (25%).
 * Picks crisp pre-scaled MIP atlas by camera zoom when useMips is enabled:
 *   zoom <= 0.35 -> 25% MIP
 *   zoom <= 0.72 -> 50% MIP
 *   zoom >  0.72 -> 100% MIP
 * Tracks offscreen sprite cache & estimated GPU/RAM texture memory usage.
 */

export class AssetManager {
  constructor(basePath = './assets') {
    this.basePath = basePath.replace(/\/+$/, '');
    this.atlasMeta = null;
    this.frames = Object.create(null);
    this.mips = {
      100: { img: null, scale: 1.0, loaded: false, bytes: 0 },
      50: { img: null, scale: 0.5, loaded: false, bytes: 0 },
      25: { img: null, scale: 0.25, loaded: false, bytes: 0 },
    };
    this.useMips = true;
    this.loaded = false;
    this.missingKeysLogged = new Set();

    // Optional offscreen tinted/baked canvas cache (managed by building-system / lighting)
    this._offscreenCache = new Map();
    this._offscreenBytes = 0;

    // Frame stats
    this.lastMipUsed = 100;
  }

  async load(bustCache = false) {
    const q = bustCache ? `?t=${Date.now()}` : '';
    const jsonUrl = `${this.basePath}/atlas.json${q}`;
    const res = await fetch(jsonUrl, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Failed to load ${jsonUrl}: HTTP ${res.status}`);
    }
    this.atlasMeta = await res.json();
    this.frames = this.atlasMeta.frames || Object.create(null);

    const [img100, img50, img25] = await Promise.all([
      this._loadImage(`${this.basePath}/atlas.png${q}`),
      this._loadImage(`${this.basePath}/atlas_50.png${q}`).catch(() => null),
      this._loadImage(`${this.basePath}/atlas_25.png${q}`).catch(() => null),
    ]);

    this._registerMip(100, img100, 1.0);
    this._registerMip(50, img50 || img100, img50 ? 0.5 : 1.0);
    this._registerMip(25, img25 || img50 || img100, img25 ? 0.25 : img50 ? 0.5 : 1.0);

    this.loaded = true;
    return this;
  }

  _registerMip(level, img, actualScale) {
    if (!img) return;
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    this.mips[level] = {
      img,
      scale: actualScale,
      loaded: true,
      width: w,
      height: h,
      bytes: w * h * 4,
    };
  }

  _loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = (err) => reject(new Error(`Failed to load image ${url}: ${err?.message || 'load error'}`));
      img.src = url;
    });
  }

  has(key) {
    return Boolean(this.frames && this.frames[key]);
  }

  getFrame(key) {
    return this.frames ? this.frames[key] || null : null;
  }

  /**
   * Pick MIP atlas entry based on effective camera zoom.
   */
  selectMip(zoom) {
    if (!this.useMips) {
      this.lastMipUsed = 100;
      return this.mips[100];
    }
    if (zoom <= 0.35 && this.mips[25].loaded) {
      this.lastMipUsed = 25;
      return this.mips[25];
    }
    if (zoom <= 0.72 && this.mips[50].loaded) {
      this.lastMipUsed = 50;
      return this.mips[50];
    }
    this.lastMipUsed = 100;
    return this.mips[100];
  }

  /**
   * Draw a sprite from the atlas anchored at world-iso position (sx, sy).
   * Returns 1 if drawn (for draw-call counting), 0 if missing.
   */
  drawSprite(ctx, key, sx, sy, zoom = 1, options = null) {
    const f = this.frames[key];
    if (!f) {
      if (!this.missingKeysLogged.has(key)) {
        this.missingKeysLogged.add(key);
        console.warn(`[AssetManager] Missing sprite key: ${key}`);
      }
      return 0;
    }

    const mip = this.selectMip(zoom);
    if (!mip || !mip.img) return 0;

    const ms = mip.scale;
    const srcX = f.x * ms;
    const srcY = f.y * ms;
    const srcW = f.w * ms;
    const srcH = f.h * ms;

    const anchorX = f.anchor ? f.anchor[0] : f.w * 0.5;
    const anchorY = f.anchor ? f.anchor[1] : f.h;

    const alpha = options?.alpha ?? 1;
    const flipX = options?.flipX ?? false;
    const scaleX = options?.scaleX ?? 1;
    const scaleY = options?.scaleY ?? 1;

    const needState = alpha !== 1 || flipX || scaleX !== 1 || scaleY !== 1;
    if (needState) {
      ctx.save();
      if (alpha !== 1) ctx.globalAlpha *= alpha;
      ctx.translate(sx, sy);
      if (flipX || scaleX !== 1 || scaleY !== 1) {
        ctx.scale(flipX ? -scaleX : scaleX, scaleY);
      }
      ctx.drawImage(mip.img, srcX, srcY, srcW, srcH, -anchorX, -anchorY, f.w, f.h);
      ctx.restore();
    } else {
      ctx.drawImage(mip.img, srcX, srcY, srcW, srcH, Math.round(sx - anchorX), Math.round(sy - anchorY), f.w, f.h);
    }
    return 1;
  }

  /** Register or retrieve an offscreen canvas cache entry for memory accounting */
  setCachedCanvas(key, canvas) {
    const prev = this._offscreenCache.get(key);
    if (prev) {
      this._offscreenBytes -= prev.width * prev.height * 4;
    }
    if (canvas) {
      this._offscreenCache.set(key, canvas);
      this._offscreenBytes += canvas.width * canvas.height * 4;
    } else {
      this._offscreenCache.delete(key);
    }
  }

  getCachedCanvas(key) {
    return this._offscreenCache.get(key) || null;
  }

  clearCachedCanvases(prefix = '') {
    for (const [k, c] of Array.from(this._offscreenCache.entries())) {
      if (!prefix || k.startsWith(prefix)) {
        this._offscreenBytes -= c.width * c.height * 4;
        this._offscreenCache.delete(k);
      }
    }
    if (this._offscreenBytes < 0) this._offscreenBytes = 0;
  }

  /**
   * Estimate decoded texture RAM/VRAM usage in MB (atlases + offscreen caches).
   */
  getMemoryStats() {
    const uniqueImgs = new Set();
    let atlasBytes = 0;
    for (const lvl of [100, 50, 25]) {
      const m = this.mips[lvl];
      if (m && m.img && !uniqueImgs.has(m.img)) {
        uniqueImgs.add(m.img);
        atlasBytes += m.bytes;
      }
    }
    const totalBytes = atlasBytes + this._offscreenBytes;
    return {
      atlasMB: Math.round((atlasBytes / (1024 * 1024)) * 100) / 100,
      cacheMB: Math.round((this._offscreenBytes / (1024 * 1024)) * 100) / 100,
      totalTextureMB: Math.round((totalBytes / (1024 * 1024)) * 100) / 100,
      frameCount: Object.keys(this.frames).length,
      cacheEntries: this._offscreenCache.size,
      activeMip: this.lastMipUsed,
      useMips: this.useMips,
    };
  }
}
