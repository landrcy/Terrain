/**
 * High-Performance Infinite Sparse-Chunk Multi-Element 2.5D Terrain Engine
 *
 * Performance Architecture (locked 60fps even on large multi-biome worlds):
 * 1. Sparse 64x64-cell SDF chunks with dirty-chunk-only updates (workChunks + effChunks + chunkSegs)
 *    — painting or dragging only recomputes the 2-6 touched chunks, never the whole map!
 * 2. Copy-on-Write (CoW) Undo/Redo snapshots — O(1) instant pointerdown with zero full-map copies.
 * 3. Pre-allocated flat scratch buffer for live hover magnetic preview (zero per-frame GC).
 * 4. Quarter-res offscreen blurred shadow compositor (blurs 16-64x fewer pixels than main-canvas filter)
 *    + bounding-box overlap skipping for unused tier contact shadows.
 * 5. Single batched ctx.clip() per elevation band + viewport frustum culling of offscreen cliff chains.
 */
(function (global) {
  'use strict';

  const CELL = 5;
  const CHUNK_CELLS = 64;
  const CHUNK_LEN = CHUNK_CELLS * CHUNK_CELLS;
  const CHUNK_WORLD = CHUNK_CELLS * CELL; // 320 world units per chunk
  const MAX_DIST = 112;

  const EDGE_BIAS = 524288;
  const EDGE_STRIDE = 1048576;

  function chunkKey(cx, cy) {
    return `${cx},${cy}`;
  }

  function parseChunkKey(key) {
    const comma = key.indexOf(',');
    return [Number(key.slice(0, comma)), Number(key.slice(comma + 1))];
  }

  function floorDiv(a, b) {
    return Math.floor(a / b);
  }

  function smin(a, b, k) {
    if (k <= 0.05) return a < b ? a : b;
    const diff = a > b ? a - b : b - a;
    if (diff >= k) return a < b ? a : b;
    const h = (k - diff) / k;
    return (a < b ? a : b) - h * h * k * 0.25;
  }

  function ssub(a, b, k) {
    const nb = -b;
    if (k <= 0.05) return a > nb ? a : nb;
    const diff = a > nb ? a - nb : nb - a;
    if (diff >= k) return a > nb ? a : nb;
    const h = (k - diff) / k;
    return (a > nb ? a : nb) + h * h * k * 0.25;
  }

  function smax(a, b, k) {
    if (k <= 0.05) return a > b ? a : b;
    const diff = a > b ? a - b : b - a;
    if (diff >= k) return a > b ? a : b;
    const h = (k - diff) / k;
    return (a > b ? a : b) + h * h * k * 0.25;
  }

  function distToSegment(px, py, ax, ay, bx, by) {
    const vx = bx - ax;
    const vy = by - ay;
    const lenSq = vx * vx + vy * vy;
    if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
    let t = ((px - ax) * vx + (py - ay) * vy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    return Math.hypot(px - (ax + vx * t), py - (ay + vy * t));
  }

  function boxesOverlap(a, b, pad = 0) {
    if (!a || !b) return false;
    return (
      a.minX - pad <= b.maxX &&
      a.maxX + pad >= b.minX &&
      a.minY - pad <= b.maxY &&
      a.maxY + pad >= b.minY
    );
  }

  class TerrainEngine {
    constructor() {
      this.cellSize = CELL;

      // Infinite procedural noise generators (cached once per chunk)
      this.noiseGen = {
        stone: new global.TerrainNoise.Noise2D(7331),
        glacier: new global.TerrainNoise.Noise2D(7331 + 193),
        basalt: new global.TerrainNoise.Noise2D(7331 + 577),
        hills: new global.TerrainNoise.Noise2D(7331 + 1091),
      };
      this.noiseChunkCache = {
        stone: new Map(),
        glacier: new Map(),
        basalt: new Map(),
        hills: new Map(),
      };

      // Per-element sparse-chunk terrain layers with per-chunk segment caching
      this.layers = {};
      for (const key of global.TerrainVoronoi.LAYER_ORDER) {
        const st = global.TerrainVoronoi.STYLES[key];
        this.layers[key] = {
          styleKey: key,
          bakedChunks: new Map(),     // Map<"cx,cy", Float32Array(4096)>
          sharedChunks: new Set(),    // CoW tracking: chunks shared with undo history
          workChunks: new Map(),      // Cached combined SDF chunks
          effChunks: new Map(),       // Cached final (cross-blended + noisy) SDF chunks
          chunkSegs: new Map(),       // Cached per-chunk Marching Squares segments!
          dirtyWorkChunks: new Set(), // Specific chunks needing workChunk rebuild
          dirtyEffChunks: new Set(),  // Specific chunks needing effChunk + chunkSegs rebuild
          allWorkDirty: true,
          allEffDirty: true,
          contoursDirty: true,
          rockiness: st.defaultRockiness,
          smoothIterations: st.defaultSmooth,
          loops: [],
          cliffChains: [],
          topPath: null,
          bbox: null,
          // Up to 8 rising 3D positive clump/hill tiers so Grow keeps stacking higher!
          hillTiers: Array.from({ length: 8 }, () => ({
            chunks: new Map(), chunkSegs: new Map(), loops: [], cliffChains: [], topPath: null, bbox: null,
          })),
          // Grow/Shrink signed clump field (grows up to +8.0; shrinks 2 negative layers then deletes terrain!)
          clumpChunks: new Map(),
          sinkTiers: [
            { chunks: new Map(), chunkSegs: new Map(), loops: [], topPath: null, bbox: null },
            { chunks: new Map(), chunkSegs: new Map(), loops: [], topPath: null, bbox: null },
          ],
          hillShadingChunks: new Map(), // Optional smooth 3D directional shading mode
        };
      }

      // Active stroke sparse chunks
      this.strokeActive = false;
      this.strokeMode = 'add';
      this.strokeStyle = 'stone';
      this.strokeChunks = new Map();

      // Live draggable metaball objects
      this.objects = [];
      this.nextObjId = 1;

      // Hover magnetic preview (fast reusable scratch arrays — zero GC churn)
      this.hoverPreview = null;
      this.hoverLoops = [];
      this.hoverIsCircleOnly = false;
      this._hoverScratch = new Float32Array(128 * 128);

      // Parameters
      this.params = {
        activeStyle: 'stone',
        pullRadius: 52,
        depthScale: 1.0,
        viewAngle: 60, // Isometric pitch angle in degrees (25° low iso -> 60° studio -> 90° flat top-down)
        hillAnomalies: 0.62,
        smoothHills: false,
        outlineWidth: 1.8,
        shadowOpacity: 0.24,
        useTextures: true,
        mesaGround: false,
        waterGround: false,
        showGrid: false,
        showHandles: true,
        livePreview: true,
      };

      // Copy-on-Write Undo / Redo history
      this.undoStack = [];
      this.redoStack = [];
      this.maxHistory = 24;

      // Infinite Procedural Dirt World Mode
      this.infiniteDirtMode = false;
      this.infiniteDirtSeed = 91827;
      this.infiniteDirtGen = new global.TerrainNoise.Noise2D(this.infiniteDirtSeed);
      this.infiniteDirtChunks = new Set();

      // Quarter-res dual offscreen shadow canvases (fast GPU-friendly blur!)
      this.shadowRawCanvas = document.createElement('canvas');
      this.shadowRawCtx = this.shadowRawCanvas.getContext('2d');
      this.shadowBlurCanvas = document.createElement('canvas');
      this.shadowBlurCtx = this.shadowBlurCanvas.getContext('2d');
      this.patternCache = new Map();
    }

    // -------------------------------------------------------------------------
    // Chunk & Copy-on-Write Helpers
    // -------------------------------------------------------------------------
    _getNoiseChunk(profile, cx, cy) {
      const cache = this.noiseChunkCache[profile];
      if (!cache) return null;
      const key = chunkKey(cx, cy);
      let arr = cache.get(key);
      if (arr) return arr;

      arr = new Float32Array(CHUNK_LEN);
      const gen = this.noiseGen[profile];
      const baseX = cx * CHUNK_WORLD;
      const baseY = cy * CHUNK_WORLD;

      if (profile === 'stone') {
        for (let ly = 0; ly < CHUNK_CELLS; ly++) {
          const wy = baseY + ly * CELL;
          const row = ly * CHUNK_CELLS;
          for (let lx = 0; lx < CHUNK_CELLS; lx++) {
            const wx = baseX + lx * CELL;
            const s1 = gen.sample(wx * 0.022, wy * 0.022);
            const s2 = gen.sample(wx * 0.049 + 31.7, wy * 0.049 - 19.3) * 0.48;
            arr[row + lx] = (s1 + s2) / 1.48;
          }
        }
      } else if (profile === 'glacier') {
        for (let ly = 0; ly < CHUNK_CELLS; ly++) {
          const wy = baseY + ly * CELL;
          const row = ly * CHUNK_CELLS;
          for (let lx = 0; lx < CHUNK_CELLS; lx++) {
            const wx = baseX + lx * CELL;
            const g1 = gen.sample(wx * 0.022, wy * 0.022);
            const g2 = (1 - Math.abs(gen.sample(wx * 0.048 + 11.4, wy * 0.048 - 27.1)) * 2) * 0.55;
            arr[row + lx] = (g1 + g2) / 1.55;
          }
        }
      } else if (profile === 'hills') {
        for (let ly = 0; ly < CHUNK_CELLS; ly++) {
          const wy = baseY + ly * CELL;
          const row = ly * CHUNK_CELLS;
          for (let lx = 0; lx < CHUNK_CELLS; lx++) {
            const wx = baseX + lx * CELL;
            // Broad, silky-smooth rolling hill swells (low-frequency only for clean curved terraces)
            const h1 = gen.sample(wx * 0.0062, wy * 0.0062);
            const h2 = gen.sample(wx * 0.0125 + 41.3, wy * 0.0125 - 23.7) * 0.25;
            arr[row + lx] = Math.max(-1, Math.min(1, (h1 + h2) * 1.75));
          }
        }
      } else {
        for (let ly = 0; ly < CHUNK_CELLS; ly++) {
          const wy = baseY + ly * CELL;
          const row = ly * CHUNK_CELLS;
          for (let lx = 0; lx < CHUNK_CELLS; lx++) {
            const wx = baseX + lx * CELL;
            const b1 = gen.sample(wx * 0.024, wy * 0.024);
            const b2 = (1 - Math.abs(gen.sample(wx * 0.056 - 14.2, wy * 0.056 + 42.8)) * 2) * 0.72;
            const b3 = gen.sample(wx * 0.098 + 63.1, wy * 0.098 - 8.5) * 0.48;
            arr[row + lx] = Math.max(-1.25, Math.min(1.25, (b1 + b2 + b3) / 1.45));
          }
        }
      }

      cache.set(key, arr);
      return arr;
    }

    _getOrCreateChunk(map, cx, cy) {
      const key = chunkKey(cx, cy);
      let arr = map.get(key);
      if (!arr) {
        arr = new Float32Array(CHUNK_LEN);
        arr.fill(MAX_DIST);
        map.set(key, arr);
      }
      return arr;
    }

    /**
     * Copy-on-Write mutable chunk getter for layer.bakedChunks
     */
    _getMutableBakedChunk(layer, cx, cy) {
      const key = chunkKey(cx, cy);
      let arr = layer.bakedChunks.get(key);
      if (!arr) {
        arr = new Float32Array(CHUNK_LEN);
        arr.fill(MAX_DIST);
        layer.bakedChunks.set(key, arr);
        layer.sharedChunks.delete(key);
      } else if (layer.sharedChunks.has(key)) {
        arr = new Float32Array(arr);
        layer.bakedChunks.set(key, arr);
        layer.sharedChunks.delete(key);
      }
      return arr;
    }

    _sampleChunkMap(map, gx, gy) {
      const cx = floorDiv(gx, CHUNK_CELLS);
      const cy = floorDiv(gy, CHUNK_CELLS);
      const arr = map.get(chunkKey(cx, cy));
      if (!arr) return MAX_DIST;
      return arr[(gy - cy * CHUNK_CELLS) * CHUNK_CELLS + (gx - cx * CHUNK_CELLS)];
    }

    /**
     * Fast bilinear SDF query in world coordinates (used by WaterSim for silky curved wall collisions)
     */
    sampleLayerSDF(styleKey, wx, wy) {
      const layer = this.layers[styleKey];
      if (!layer || layer.effChunks.size === 0) return MAX_DIST;
      const fx = wx / CELL;
      const fy = wy / CELL;
      const gx = Math.floor(fx);
      const gy = Math.floor(fy);
      const tx = fx - gx;
      const ty = fy - gy;

      const map = layer.effChunks;
      const v00 = this._sampleChunkMap(map, gx, gy);
      const v10 = this._sampleChunkMap(map, gx + 1, gy);
      const v01 = this._sampleChunkMap(map, gx, gy + 1);
      const v11 = this._sampleChunkMap(map, gx + 1, gy + 1);

      const a = v00 + (v10 - v00) * tx;
      const b = v01 + (v11 - v01) * tx;
      return a + (b - a) * ty;
    }

    /**
     * Outward normalized SDF gradient (nx, ny) pointing from inside terrain -> outside
     */
    sampleLayerGradient(styleKey, wx, wy) {
      const eps = CELL;
      const dx = this.sampleLayerSDF(styleKey, wx + eps, wy) - this.sampleLayerSDF(styleKey, wx - eps, wy);
      const dy = this.sampleLayerSDF(styleKey, wx, wy + eps) - this.sampleLayerSDF(styleKey, wx, wy - eps);
      const len = Math.hypot(dx, dy);
      if (len < 1e-5) return { nx: 0, ny: 1 };
      return { nx: dx / len, ny: dy / len };
    }

    getLayer(styleKey = this.params.activeStyle) {
      return this.layers[styleKey] || this.layers.stone;
    }

    getViewMetrics() {
      const deg = Number.isFinite(this.params.viewAngle) ? this.params.viewAngle : 60;
      const rad = (deg * Math.PI) / 180;
      const ySquash = Math.max(0.08, Math.min(1.5, Math.abs(Math.sin(rad)) / 0.8660254));
      const wallFactor = Math.cos(rad) / 0.5;
      return { deg, ySquash, wallFactor };
    }

    getLayerHeight(styleKey = this.params.activeStyle) {
      const style = global.TerrainVoronoi.STYLES[styleKey] || global.TerrainVoronoi.STYLES.stone;
      const { ySquash, wallFactor } = this.getViewMetrics();
      if (style.height <= 0.2) return style.height;
      return (style.height * this.params.depthScale * wallFactor) / Math.max(0.2, ySquash);
    }

    /** Vertical lift (px) for each rising 3D hill tier (0 = lower hill, 1 = mid ridge, 2 = high peak) */
    getHillTierStep(styleKey, tierIdx) {
      const hillAmt = this.params.hillAnomalies || 0;
      const layer = this.layers[styleKey];
      const hasClumps = layer && layer.clumpChunks && layer.clumpChunks.size > 0;
      if (styleKey === 'ice') return 0;
      if (!hasClumps && (Math.abs(hillAmt) <= 0.02 || styleKey === 'cookie' || this.params.smoothHills)) return 0;
      const baseH = this.getLayerHeight(styleKey);
      if (Math.abs(baseH) <= 0.5) return 0;
      const effAmt = hasClumps && Math.abs(hillAmt) <= 0.02 ? 0.68 : hillAmt;
      const sign = effAmt < 0 ? -1 : 1;
      const mag = Math.abs(effAmt);
      const liftScale = 0.5 + Math.min(1.2, mag) * 0.42 + Math.max(0, mag - 1.2) * 0.16;
      const stepBase = Math.max(4.5, baseH * 0.38 * liftScale) * sign;
      return stepBase * Math.max(0.55, 1.0 - tierIdx * 0.08);
    }

    /**
     * Build a cached 64x64 offscreen canvas of silky-smooth 3D directional hill shading for one chunk.
     * Uses a 1-cell border pad from neighbor chunks so hills flow seamlessly across chunk boundaries.
     */
    _rebuildHillShadingChunk(layer, cx, cy, hillAmt) {
      const ck = chunkKey(cx, cy);
      const wArr = layer.workChunks.get(ck);
      if (!wArr || hillAmt <= 0.02 || layer.styleKey === 'ice' || layer.styleKey === 'cookie') {
        layer.hillShadingChunks.delete(ck);
        return;
      }

      // Compute smooth hill heightfield on a 66x66 padded grid (1-cell border eliminates chunk seams)
      const PAD_W = CHUNK_CELLS + 2;
      if (!this._hillScratch) this._hillScratch = new Float32Array(PAD_W * PAD_W);
      const hField = this._hillScratch;

      const thresh = 0.36 - hillAmt * 0.58;
      const baseGx = cx * CHUNK_CELLS;
      const baseGy = cy * CHUNK_CELLS;
      const hGen = this.noiseGen.hills;

      let anyHill = false;
      for (let py = 0; py < PAD_W; py++) {
        const gy = baseGy + py - 1;
        const wy = gy * CELL;
        const pRow = py * PAD_W;
        for (let px = 0; px < PAD_W; px++) {
          const gx = baseGx + px - 1;
          const d = this._sampleChunkMap(layer.workChunks, gx, gy);
          if (d >= -1.0) {
            hField[pRow + px] = 0;
            continue;
          }
          // Gentle edge ramp: 0 at outer cliff edge -> 1 smoothly over 56px so no ridge hugs the rim
          let edge = (-d) / 56;
          if (edge > 1) edge = 1;
          edge = edge * edge * (3 - 2 * edge);

          // Broad, silky-smooth rolling hill swells (low-frequency world-space noise)
          const wx = gx * CELL;
          const n1 = hGen.sample(wx * 0.0058, wy * 0.0058);
          const n2 = hGen.sample(wx * 0.0115 + 41.3, wy * 0.0115 - 23.7) * 0.22;
          const hn = Math.max(-1, Math.min(1, (n1 + n2) * 1.75));

          let anom = (hn - thresh) / 0.82;
          if (anom <= 0) {
            hField[pRow + px] = 0;
            continue;
          }
          if (anom > 1) anom = 1;
          anom = anom * anom * (3 - 2 * anom);

          const h = edge * anom;
          hField[pRow + px] = h;
          if (h > 0.01) anyHill = true;
        }
      }

      if (!anyHill) {
        layer.hillShadingChunks.delete(ck);
        return;
      }

      let canvas = layer.hillShadingChunks.get(ck);
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.width = CHUNK_CELLS;
        canvas.height = CHUNK_CELLS;
        layer.hillShadingChunks.set(ck, canvas);
      }
      const hctx = canvas.getContext('2d');
      const img = hctx.createImageData(CHUNK_CELLS, CHUNK_CELLS);
      const data = img.data;

      // Top-left directional sunlight: uphill gradient (+dhx, +dhy) faces top-left -> sunlit!
      // Downhill gradient (-dhx, -dhy) faces bottom-right -> soft shaded leeward slope!
      const strength = 3.1 * (0.45 + hillAmt * 0.75);
      const peakLift = 0.14 * hillAmt;

      for (let ly = 0; ly < CHUNK_CELLS; ly++) {
        const pRow = (ly + 1) * PAD_W;
        const rowOut = ly * CHUNK_CELLS * 4;
        for (let lx = 0; lx < CHUNK_CELLS; lx++) {
          const idx = pRow + lx + 1;
          const h = hField[idx];
          if (h <= 0.002) continue;

          // Smooth central-difference slope
          const dhx = hField[idx + 1] - hField[idx - 1];
          const dhy = hField[idx + PAD_W] - hField[idx - PAD_W];
          const lit = (dhx * 0.68 + dhy * 0.73) * strength + h * peakLift;

          const o = rowOut + lx * 4;
          if (lit >= 0) {
            const a = Math.min(0.28, lit * 0.48);
            data[o] = 255;
            data[o + 1] = 252;
            data[o + 2] = 238;
            data[o + 3] = (a * 255) | 0;
          } else {
            const a = Math.min(0.25, -lit * 0.52);
            data[o] = 20;
            data[o + 1] = 15;
            data[o + 2] = 10;
            data[o + 3] = (a * 255) | 0;
          }
        }
      }

      hctx.putImageData(img, 0, 0);
    }

    _getObjectChunkRange(obj, pad) {
      let minX, maxX, minY, maxY;
      if (obj.type === 'blob') {
        minX = obj.x - pad; maxX = obj.x + pad;
        minY = obj.y - pad; maxY = obj.y + pad;
      } else {
        minX = Math.min(obj.x1, obj.x2) - pad; maxX = Math.max(obj.x1, obj.x2) + pad;
        minY = Math.min(obj.y1, obj.y2) - pad; maxY = Math.max(obj.y1, obj.y2) + pad;
      }
      return {
        cx0: floorDiv(Math.floor(minX / CELL), CHUNK_CELLS),
        cx1: floorDiv(Math.ceil(maxX / CELL), CHUNK_CELLS),
        cy0: floorDiv(Math.floor(minY / CELL), CHUNK_CELLS),
        cy1: floorDiv(Math.ceil(maxY / CELL), CHUNK_CELLS),
      };
    }

    /**
     * Mark ONLY a specific chunk rectangle dirty (instead of the whole world!)
     */
    markChunkRangeDirty(styleKey, cx0, cx1, cy0, cy1) {
      const layer = this.getLayer(styleKey);
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const ck = chunkKey(cx, cy);
          layer.dirtyWorkChunks.add(ck);
          layer.dirtyEffChunks.add(ck);
        }
      }
      layer.contoursDirty = true;

      // Also mark ONLY those same chunks dirty in close-height neighbor layers!
      for (const otherKey of global.TerrainVoronoi.LAYER_ORDER) {
        if (otherKey === styleKey) continue;
        if (this.getCrossPullRadius(styleKey, otherKey) <= 0.5) continue;
        const other = this.layers[otherKey];
        if (other.workChunks.size === 0 && other.bakedChunks.size === 0) continue;
        let touched = false;
        for (let cy = cy0; cy <= cy1; cy++) {
          for (let cx = cx0; cx <= cx1; cx++) {
            const ck = chunkKey(cx, cy);
            if (other.workChunks.has(ck) || other.bakedChunks.has(ck)) {
              other.dirtyEffChunks.add(ck);
              touched = true;
            }
          }
        }
        if (touched) other.contoursDirty = true;
      }
    }

    markObjectDirty(obj) {
      const pad = obj.r + this.params.pullRadius + CELL * 4;
      const r = this._getObjectChunkRange(obj, pad);
      this.markChunkRangeDirty(obj.styleKey, r.cx0, r.cx1, r.cy0, r.cy1);
    }

    markLayerDirty(styleKey, fieldChanged = true) {
      const layer = this.getLayer(styleKey);
      if (fieldChanged) {
        layer.allWorkDirty = true;
        layer.allEffDirty = true;
        for (const otherKey of global.TerrainVoronoi.LAYER_ORDER) {
          if (otherKey !== styleKey && this.getCrossPullRadius(styleKey, otherKey) > 0.5) {
            this.layers[otherKey].allEffDirty = true;
            this.layers[otherKey].contoursDirty = true;
          }
        }
      } else {
        layer.allEffDirty = true;
      }
      layer.contoursDirty = true;
    }

    markAllDirty(fieldChanged = true) {
      for (const key of global.TerrainVoronoi.LAYER_ORDER) {
        this.markLayerDirty(key, fieldChanged);
      }
    }

    setActiveStyle(styleKey) {
      if (this.layers[styleKey]) this.params.activeStyle = styleKey;
    }

    setLayerRockiness(styleKey, val01) {
      const layer = this.getLayer(styleKey);
      layer.rockiness = Number.isFinite(val01) ? val01 : 0;
      layer.allEffDirty = true;
      layer.contoursDirty = true;
    }

    setLayerSmooth(styleKey, iters) {
      const layer = this.getLayer(styleKey);
      layer.smoothIterations = Math.max(0, Math.min(10, Math.round(iters)));
      layer.contoursDirty = true;
    }

    getCrossPullRadius(styleKeyA, styleKeyB) {
      if (styleKeyA === styleKeyB) return this.params.pullRadius;
      const pullK = this.params.pullRadius;
      if (pullK <= 0.05) return 0;
      const hA = global.TerrainVoronoi.STYLES[styleKeyA].height;
      const hB = global.TerrainVoronoi.STYLES[styleKeyB].height;
      // Flat painted ground elements (like Ice at 0.01) never warp elevated cliffs
      if (hA < 1 || hB < 1) return 0;
      const deltaH = Math.abs(hA - hB);
      const maxDeltaH = 12;
      if (deltaH >= maxDeltaH) return 0;
      const closeness = Math.pow(1 - deltaH / maxDeltaH, 0.85);
      return pullK * 0.62 * closeness;
    }

    toggleGroundMesa(recordHistory = true) {
      if (recordHistory) this.pushHistory();
      this.params.mesaGround = !this.params.mesaGround;
      if (this.params.mesaGround) this.params.waterGround = false;
      return this.params.mesaGround;
    }

    isGroundMesa() {
      return this.params.mesaGround;
    }

    toggleGroundWater(recordHistory = true) {
      if (recordHistory) this.pushHistory();
      this.params.waterGround = !this.params.waterGround;
      if (this.params.waterGround) this.params.mesaGround = false;
      return this.params.waterGround;
    }

    isGroundWater() {
      return !!this.params.waterGround;
    }

    /** World-locked seamless drifting water-blob tile (ported from Infinite Dirt World!) */
    _updateWaterBlobTile(tSec) {
      const S = 256;
      if (!this._waterCanvas) {
        this._waterCanvas = document.createElement('canvas');
        this._waterCanvas.width = S;
        this._waterCanvas.height = S;
        this._waterCtx = this._waterCanvas.getContext('2d');
        this._waterBlobs = Array.from({ length: 18 }, (_, i) => {
          const a = (i * 2.39996) % (Math.PI * 2);
          const spd = 8 + (i % 5) * 4.5;
          return {
            x0: (i * 73.1) % S,
            y0: (i * 131.7) % S,
            vx: Math.cos(a) * spd,
            vy: Math.sin(a) * spd,
            r: 36 + (i % 4) * 18,
            pulsePhase: i * 1.13,
            pulseSpd: 0.7 + (i % 3) * 0.35,
            color: i % 3 === 0
              ? ['rgba(82, 218, 242, 0.44)', 'rgba(34, 152, 192, 0.0)']
              : i % 3 === 1
                ? ['rgba(44, 174, 212, 0.40)', 'rgba(20, 108, 152, 0.0)']
                : ['rgba(12, 62, 102, 0.44)', 'rgba(12, 62, 102, 0.0)'],
          };
        });
      }
      const g = this._waterCtx;
      g.fillStyle = '#186896';
      g.fillRect(0, 0, S, S);
      for (let i = 0; i < this._waterBlobs.length; i++) {
        const b = this._waterBlobs[i];
        const bx = ((b.x0 + b.vx * tSec) % S + S) % S;
        const by = ((b.y0 + b.vy * tSec) % S + S) % S;
        const r = b.r * (0.86 + 0.16 * Math.sin(tSec * b.pulseSpd + b.pulsePhase));
        for (let ox = -S; ox <= S; ox += S) {
          const px = bx + ox;
          if (px + r < 0 || px - r > S) continue;
          for (let oy = -S; oy <= S; oy += S) {
            const py = by + oy;
            if (py + r < 0 || py - r > S) continue;
            const grad = g.createRadialGradient(px, py, r * 0.08, px, py, r);
            grad.addColorStop(0, b.color[0]);
            grad.addColorStop(1, b.color[1]);
            g.fillStyle = grad;
            g.beginPath();
            g.arc(px, py, r, 0, Math.PI * 2);
            g.fill();
          }
        }
      }
      return this._waterCanvas;
    }

    _shadeHexColor(hex, mult) {
      if (!hex || hex[0] !== '#' || hex.length !== 7) return hex;
      const n = parseInt(hex.slice(1), 16);
      const r = Math.max(0, Math.min(255, (((n >> 16) & 255) * mult) | 0));
      const g = Math.max(0, Math.min(255, (((n >> 8) & 255) * mult) | 0));
      const b = Math.max(0, Math.min(255, ((n & 255) * mult) | 0));
      return `rgb(${r},${g},${b})`;
    }

    isInfiniteDirtMode() {
      return !!this.infiniteDirtMode;
    }

    setInfiniteDirtMode(enabled, newSeed = false) {
      this.infiniteDirtMode = !!enabled;
      this.infiniteDirtChunks.clear();
      if (newSeed) {
        this.infiniteDirtSeed = (Math.random() * 999999) | 0;
        this.infiniteDirtGen = new global.TerrainNoise.Noise2D(this.infiniteDirtSeed);
      }
      this.clearAll(false);
      this.undoStack.length = 0;
      this.redoStack.length = 0;
      if (this.infiniteDirtMode) {
        this.params.activeStyle = 'dirt';
      }
    }

    /**
     * Stream infinite seamless procedural dirt chunks around the visible viewport!
     * Uses continuous world-space FBM noise so chunks connect smoothly forever in every direction.
     */
    _ensureInfiniteDirtChunks(visBox) {
      if (!this.infiniteDirtMode) return;
      const layer = this.layers.dirt;
      if (!layer) return;

      const pad = CHUNK_WORLD;
      let cx0 = floorDiv(Math.floor((visBox.minX - pad) / CELL), CHUNK_CELLS);
      let cx1 = floorDiv(Math.ceil((visBox.maxX + pad) / CELL), CHUNK_CELLS);
      let cy0 = floorDiv(Math.floor((visBox.minY - pad) / CELL), CHUNK_CELLS);
      let cy1 = floorDiv(Math.ceil((visBox.maxY + pad) / CELL), CHUNK_CELLS);

      // Cap per-view streaming radius if zoomed extremely far out (keeps 60fps locked!)
      const maxSpan = 8;
      if (cx1 - cx0 > maxSpan) {
        const midX = Math.round((cx0 + cx1) * 0.5);
        cx0 = midX - 4;
        cx1 = midX + 4;
      }
      if (cy1 - cy0 > maxSpan) {
        const midY = Math.round((cy0 + cy1) * 0.5);
        cy0 = midY - 4;
        cy1 = midY + 4;
      }

      const gen = this.infiniteDirtGen;
      let generatedAny = false;

      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const ck = chunkKey(cx, cy);
          if (this.infiniteDirtChunks.has(ck)) continue;
          this.infiniteDirtChunks.add(ck);

          const arr = this._getMutableBakedChunk(layer, cx, cy);
          const baseX = cx * CHUNK_WORLD;
          const baseY = cy * CHUNK_WORLD;

          for (let ly = 0; ly < CHUNK_CELLS; ly++) {
            const wy = baseY + ly * CELL;
            const row = ly * CHUNK_CELLS;
            for (let lx = 0; lx < CHUNK_CELLS; lx++) {
              const wx = baseX + lx * CELL;
              // Smooth multi-octave continents + winding valleys + organic dirt islands
              const n1 = gen.sample(wx * 0.0028, wy * 0.0028);
              const n2 = gen.sample(wx * 0.0064 + 37.1, wy * 0.0064 - 19.4) * 0.45;
              const n3 = gen.sample(wx * 0.0135 - 11.8, wy * 0.0135 + 43.2) * 0.16;
              const val = n1 + n2 + n3;
              // Convert noise to smooth SDF (negative = inside raised dirt, positive = valley)
              const d = (0.03 - val) * 85;
              arr[row + lx] = Math.max(-MAX_DIST, Math.min(MAX_DIST, d));
            }
          }

          layer.dirtyWorkChunks.add(ck);
          layer.dirtyEffChunks.add(ck);
          generatedAny = true;
        }
      }

      if (generatedAny) {
        layer.contoursDirty = true;
      }
    }

    // -------------------------------------------------------------------------
    // Copy-on-Write History (Instant O(1) pushHistory!)
    // -------------------------------------------------------------------------
    _captureSnapshot() {
      const baked = {};
      for (const key of global.TerrainVoronoi.LAYER_ORDER) {
        const layer = this.layers[key];
        if (layer.bakedChunks.size > 0) {
          const refs = new Map();
          for (const [ck, arr] of layer.bakedChunks.entries()) {
            refs.set(ck, arr);
            layer.sharedChunks.add(ck); // Mark shared; cloned lazily only if mutated!
          }
          baked[key] = refs;
        }
      }
      return {
        baked,
        objects: this.objects.map((o) => ({ ...o })),
        mesaGround: this.params.mesaGround,
      };
    }

    _restoreSnapshot(snap) {
      // Group old & new objects per layer so we ONLY dirty layers that actually changed!
      const oldObjs = {};
      const newObjs = {};
      for (const key of global.TerrainVoronoi.LAYER_ORDER) {
        oldObjs[key] = [];
        newObjs[key] = [];
      }
      for (let i = 0; i < this.objects.length; i++) oldObjs[this.objects[i].styleKey].push(this.objects[i]);
      for (let i = 0; i < snap.objects.length; i++) newObjs[snap.objects[i].styleKey].push(snap.objects[i]);

      const objectsEqual = (a, b) => {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
          const oa = a[i], ob = b[i];
          if (oa.id !== ob.id || oa.type !== ob.type || oa.r !== ob.r) return false;
          if (oa.type === 'blob') {
            if (oa.x !== ob.x || oa.y !== ob.y) return false;
          } else if (oa.x1 !== ob.x1 || oa.y1 !== ob.y1 || oa.x2 !== ob.x2 || oa.y2 !== ob.y2) {
            return false;
          }
        }
        return true;
      };

      const changedLayers = [];
      for (const key of global.TerrainVoronoi.LAYER_ORDER) {
        const layer = this.layers[key];
        const snapMap = snap.baked[key];
        const curSize = layer.bakedChunks.size;
        const snapSize = snapMap ? snapMap.size : 0;

        let bakedSame = curSize === snapSize;
        if (bakedSame && snapMap) {
          for (const [ck, arr] of snapMap.entries()) {
            if (layer.bakedChunks.get(ck) !== arr) {
              bakedSame = false;
              break;
            }
          }
        }

        const objsSame = objectsEqual(oldObjs[key], newObjs[key]);
        if (!bakedSame) {
          layer.bakedChunks.clear();
          layer.sharedChunks.clear();
          if (snapMap) {
            for (const [ck, arr] of snapMap.entries()) {
              layer.bakedChunks.set(ck, arr);
              layer.sharedChunks.add(ck);
            }
          }
        }

        if (!bakedSame || !objsSame) {
          changedLayers.push(key);
        }
      }

      this.objects = snap.objects.map((o) => ({ ...o }));
      this.params.mesaGround = !!snap.mesaGround;

      for (let i = 0; i < changedLayers.length; i++) {
        this.markLayerDirty(changedLayers[i], true);
      }
    }

    pushHistory() {
      this.undoStack.push(this._captureSnapshot());
      if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
      this.redoStack.length = 0;
    }

    canUndo() { return this.undoStack.length > 0; }
    canRedo() { return this.redoStack.length > 0; }

    undo() {
      if (!this.undoStack.length) return false;
      this.redoStack.push(this._captureSnapshot());
      this._restoreSnapshot(this.undoStack.pop());
      return true;
    }

    redo() {
      if (!this.redoStack.length) return false;
      this.undoStack.push(this._captureSnapshot());
      this._restoreSnapshot(this.redoStack.pop());
      return true;
    }

    clearAll(recordHistory = true) {
      if (recordHistory) this.pushHistory();
      for (const key of global.TerrainVoronoi.LAYER_ORDER) {
        const layer = this.layers[key];
        layer.bakedChunks.clear();
        layer.sharedChunks.clear();
        layer.workChunks.clear();
        layer.effChunks.clear();
        layer.chunkSegs.clear();
        layer.dirtyWorkChunks.clear();
        layer.dirtyEffChunks.clear();
        layer.loops = [];
        layer.cliffChains = [];
        layer.topPath = null;
        layer.bbox = null;
        layer.allWorkDirty = false;
        layer.allEffDirty = false;
        layer.contoursDirty = false;
      }
      this.objects = [];
      this.strokeActive = false;
      this.strokeChunks.clear();
    }

    // -------------------------------------------------------------------------
    // Draggable Metaball Objects (Dirty-chunk targeted updates!)
    // -------------------------------------------------------------------------
    addBlob(x, y, r, styleKey = this.params.activeStyle, recordHistory = true) {
      if (recordHistory) this.pushHistory();
      const obj = { id: this.nextObjId++, type: 'blob', styleKey, x, y, r };
      this.objects.push(obj);
      this.markObjectDirty(obj);
      return obj;
    }

    addWall(x1, y1, x2, y2, r, styleKey = this.params.activeStyle, recordHistory = true) {
      if (recordHistory) this.pushHistory();
      const obj = { id: this.nextObjId++, type: 'wall', styleKey, x1, y1, x2, y2, r };
      this.objects.push(obj);
      this.markObjectDirty(obj);
      return obj;
    }

    setObjectStyle(objId, newStyleKey, recordHistory = true) {
      const obj = this.objects.find((o) => o.id === objId);
      if (!obj || obj.styleKey === newStyleKey) return false;
      if (recordHistory) this.pushHistory();
      this.markObjectDirty(obj);
      const deltaH = this.getLayerHeight(newStyleKey) - this.getLayerHeight(obj.styleKey);
      if (obj.type === 'blob') obj.y += deltaH;
      else { obj.y1 += deltaH; obj.y2 += deltaH; }
      obj.styleKey = newStyleKey;
      this.markObjectDirty(obj);
      return true;
    }

    removeObject(id, recordHistory = true) {
      const idx = this.objects.findIndex((o) => o.id === id);
      if (idx === -1) return false;
      if (recordHistory) this.pushHistory();
      const [removed] = this.objects.splice(idx, 1);
      this.markObjectDirty(removed);
      return true;
    }

    getObjectDist(obj, x, y) {
      if (obj.type === 'blob') return Math.hypot(x - obj.x, y - obj.y) - obj.r;
      return distToSegment(x, y, obj.x1, obj.y1, obj.x2, obj.y2) - obj.r;
    }

    hitTestObject(wx, wy, hitPad = 10) {
      const order = global.TerrainVoronoi.LAYER_ORDER;
      for (let ti = order.length - 1; ti >= 0; ti--) {
        const key = order[ti];
        const testY = wy + this.getLayerHeight(key);
        for (let i = this.objects.length - 1; i >= 0; i--) {
          const obj = this.objects[i];
          if (obj.styleKey !== key || obj.type !== 'wall') continue;
          const hr = Math.max(12, obj.r * 0.75);
          if (Math.hypot(wx - obj.x1, testY - obj.y1) <= hr) return { obj, part: 'p1' };
          if (Math.hypot(wx - obj.x2, testY - obj.y2) <= hr) return { obj, part: 'p2' };
        }
      }
      for (let ti = order.length - 1; ti >= 0; ti--) {
        const key = order[ti];
        const testY = wy + this.getLayerHeight(key);
        for (let i = this.objects.length - 1; i >= 0; i--) {
          const obj = this.objects[i];
          if (obj.styleKey !== key) continue;
          if (this.getObjectDist(obj, wx, testY) <= hitPad) return { obj, part: 'body' };
        }
      }
      return null;
    }

    _bakeObjectIntoChunks(obj, pullK) {
      const layer = this.getLayer(obj.styleKey);
      const pad = obj.r + Math.max(54, pullK + 18);
      const r = this._getObjectChunkRange(obj, pad);

      for (let cy = r.cy0; cy <= r.cy1; cy++) {
        const baseY = cy * CHUNK_WORLD;
        for (let cx = r.cx0; cx <= r.cx1; cx++) {
          const baseX = cx * CHUNK_WORLD;
          const arr = this._getMutableBakedChunk(layer, cx, cy);
          for (let ly = 0; ly < CHUNK_CELLS; ly++) {
            const wy = baseY + ly * CELL;
            const row = ly * CHUNK_CELLS;
            for (let lx = 0; lx < CHUNK_CELLS; lx++) {
              const d = this.getObjectDist(obj, baseX + lx * CELL, wy);
              const idx = row + lx;
              arr[idx] = Math.max(-MAX_DIST, Math.min(MAX_DIST, smin(arr[idx], d, pullK)));
            }
          }
        }
      }
      this.markChunkRangeDirty(obj.styleKey, r.cx0, r.cx1, r.cy0, r.cy1);
    }

    // -------------------------------------------------------------------------
    // Freehand Sculpting, Carving & Smoothing (O(1) dirty-chunk updates!)
    // -------------------------------------------------------------------------
    beginStroke(mode, styleKey = this.params.activeStyle) {
      this.pushHistory();
      this.strokeActive = true;
      this.strokeMode = mode;
      this.strokeStyle = styleKey;
      this.strokeChunks.clear();
    }

    stampStrokeSegment(ax, ay, bx, by, radius) {
      if (!this.strokeActive) return;

      const shiftY = this.strokeMode === 'add' ? this.getLayerHeight(this.strokeStyle) : 0;
      const sax = ax, say = ay + shiftY, sbx = bx, sby = by + shiftY;
      const pullK = this.params.pullRadius;

      if (this.strokeMode === 'carve' && this.objects.length > 0) {
        const midX = (ax + bx) * 0.5;
        const midY0 = (ay + by) * 0.5;
        const segHalf = Math.hypot(bx - ax, by - ay) * 0.5;
        for (let i = this.objects.length - 1; i >= 0; i--) {
          const obj = this.objects[i];
          const h = this.getLayerHeight(obj.styleKey);
          if (this.getObjectDist(obj, midX, midY0 + h) <= radius + segHalf + 18) {
            this._bakeObjectIntoChunks(obj, pullK);
            this.objects.splice(i, 1);
          }
        }
      }

      // Tight mathematically exact SDF padding (only pullRadius + margin, not whole MAX_DIST!)
      const pad = radius + Math.max(46, pullK + 18);
      const minGx = Math.floor((Math.min(sax, sbx) - pad) / CELL);
      const maxGx = Math.ceil((Math.max(sax, sbx) + pad) / CELL);
      const minGy = Math.floor((Math.min(say, sby) - pad) / CELL);
      const maxGy = Math.ceil((Math.max(say, sby) + pad) / CELL);

      const cx0 = floorDiv(minGx, CHUNK_CELLS);
      const cx1 = floorDiv(maxGx, CHUNK_CELLS);
      const cy0 = floorDiv(minGy, CHUNK_CELLS);
      const cy1 = floorDiv(maxGy, CHUNK_CELLS);

      for (let cy = cy0; cy <= cy1; cy++) {
        const gyStart = Math.max(minGy, cy * CHUNK_CELLS);
        const gyEnd = Math.min(maxGy, (cy + 1) * CHUNK_CELLS - 1);
        for (let cx = cx0; cx <= cx1; cx++) {
          const gxStart = Math.max(minGx, cx * CHUNK_CELLS);
          const gxEnd = Math.min(maxGx, (cx + 1) * CHUNK_CELLS - 1);
          const arr = this._getOrCreateChunk(this.strokeChunks, cx, cy);
          const baseGx = cx * CHUNK_CELLS;
          const baseGy = cy * CHUNK_CELLS;

          for (let gy = gyStart; gy <= gyEnd; gy++) {
            const wy = gy * CELL;
            const row = (gy - baseGy) * CHUNK_CELLS;
            for (let gx = gxStart; gx <= gxEnd; gx++) {
              const d = distToSegment(gx * CELL, wy, sax, say, sbx, sby) - radius;
              const idx = row + (gx - baseGx);
              if (d < arr[idx]) arr[idx] = d < -MAX_DIST ? -MAX_DIST : d;
            }
          }
        }
      }

      if (this.strokeMode === 'add') {
        this.markChunkRangeDirty(this.strokeStyle, cx0, cx1, cy0, cy1);
      } else {
        // Carve: mark ONLY existing chunks actually touched by the eraser in each active layer!
        for (const key of global.TerrainVoronoi.LAYER_ORDER) {
          const ly = this.layers[key];
          if (ly.bakedChunks.size === 0 && ly.workChunks.size === 0) continue;
          const h = this.getLayerHeight(key);
          const lCy0 = floorDiv(Math.floor((Math.min(ay, by) + h - pad) / CELL), CHUNK_CELLS);
          const lCy1 = floorDiv(Math.ceil((Math.max(ay, by) + h + pad) / CELL), CHUNK_CELLS);
          let hitMinX = Infinity, hitMaxX = -Infinity, hitMinY = Infinity, hitMaxY = -Infinity;
          for (let cy = lCy0; cy <= lCy1; cy++) {
            for (let cx = cx0; cx <= cx1; cx++) {
              const ck = chunkKey(cx, cy);
              if (ly.workChunks.has(ck) || ly.bakedChunks.has(ck)) {
                ly.dirtyWorkChunks.add(ck);
                ly.dirtyEffChunks.add(ck);
                if (cx < hitMinX) hitMinX = cx;
                if (cx > hitMaxX) hitMaxX = cx;
                if (cy < hitMinY) hitMinY = cy;
                if (cy > hitMaxY) hitMaxY = cy;
              }
            }
          }
          if (hitMinX <= hitMaxX) {
            ly.contoursDirty = true;
            // Also notify close-height neighbors ONLY for those exact hit chunks
            for (const otherKey of global.TerrainVoronoi.LAYER_ORDER) {
              if (otherKey === key) continue;
              if (this.getCrossPullRadius(key, otherKey) <= 0.5) continue;
              const other = this.layers[otherKey];
              if (other.workChunks.size === 0 && other.bakedChunks.size === 0) continue;
              let nbTouched = false;
              for (let cy = hitMinY; cy <= hitMaxY; cy++) {
                for (let cx = hitMinX; cx <= hitMaxX; cx++) {
                  const ck = chunkKey(cx, cy);
                  if (other.workChunks.has(ck) || other.bakedChunks.has(ck)) {
                    other.dirtyEffChunks.add(ck);
                    nbTouched = true;
                  }
                }
              }
              if (nbTouched) other.contoursDirty = true;
            }
          }
        }
      }
    }

    endStroke() {
      if (!this.strokeActive) return;
      const pullK = this.params.pullRadius;
      const carveK = Math.max(8, pullK * 0.45);

      if (this.strokeMode === 'add') {
        const layer = this.getLayer(this.strokeStyle);
        for (const [ck, sArr] of this.strokeChunks.entries()) {
          const [cx, cy] = parseChunkKey(ck);
          const bArr = this._getMutableBakedChunk(layer, cx, cy);
          for (let i = 0; i < CHUNK_LEN; i++) {
            const sd = sArr[i];
            if (sd < MAX_DIST) {
              bArr[i] = Math.max(-MAX_DIST, Math.min(MAX_DIST, smin(bArr[i], sd, pullK)));
            }
          }
          layer.dirtyWorkChunks.add(ck);
          layer.dirtyEffChunks.add(ck);
        }
        layer.contoursDirty = true;
      } else {
        for (const key of global.TerrainVoronoi.LAYER_ORDER) {
          const layer = this.layers[key];
          if (layer.bakedChunks.size === 0) continue;
          const hCells = Math.round(this.getLayerHeight(key) / CELL);
          let modified = false;

          for (const ck of Array.from(layer.bakedChunks.keys())) {
            const [cx, cy] = parseChunkKey(ck);
            const baseGx = cx * CHUNK_CELLS;
            const baseGy = cy * CHUNK_CELLS;

            // Quick reject if strokeChunks doesn't overlap this chunk's Y-shifted range
            const scy0 = floorDiv(baseGy - hCells, CHUNK_CELLS);
            const scy1 = floorDiv(baseGy + CHUNK_CELLS - 1 - hCells, CHUNK_CELLS);
            let touches = false;
            for (let sy = scy0; sy <= scy1; sy++) {
              if (this.strokeChunks.has(chunkKey(cx, sy))) { touches = true; break; }
            }
            if (!touches) continue;

            const bArr = this._getMutableBakedChunk(layer, cx, cy);
            let allFar = true;
            let chunkModified = false;

            for (let ly = 0; ly < CHUNK_CELLS; ly++) {
              const sGy = baseGy + ly - hCells;
              const scy = floorDiv(sGy, CHUNK_CELLS);
              const sArr = this.strokeChunks.get(chunkKey(cx, scy));
              const row = ly * CHUNK_CELLS;
              if (sArr) {
                const sRow = (sGy - scy * CHUNK_CELLS) * CHUNK_CELLS;
                for (let lx = 0; lx < CHUNK_CELLS; lx++) {
                  const sd = sArr[sRow + lx];
                  if (sd < MAX_DIST) {
                    const idx = row + lx;
                    bArr[idx] = Math.max(-MAX_DIST, Math.min(MAX_DIST, ssub(bArr[idx], sd, carveK)));
                    chunkModified = true;
                  }
                  if (bArr[row + lx] < MAX_DIST - 1) allFar = false;
                }
              } else if (allFar) {
                for (let lx = 0; lx < CHUNK_CELLS; lx++) {
                  if (bArr[row + lx] < MAX_DIST - 1) { allFar = false; break; }
                }
              }
            }
            if (allFar) {
              layer.bakedChunks.delete(ck);
              layer.sharedChunks.delete(ck);
              layer.clumpChunks.delete(ck);
              chunkModified = true;
            }
            if (chunkModified) {
              layer.dirtyWorkChunks.add(ck);
              layer.dirtyEffChunks.add(ck);
              modified = true;
            }
          }
          if (modified) layer.contoursDirty = true;
        }
      }

      this.strokeActive = false;
      this.strokeChunks.clear();
    }

    /**
     * Grow (+1) or Shrink (-1) 3D clumps inside sculpted terrain!
     * - Grow keeps stacking higher and higher (up to 8 positive clump layers!).
     * - Shrink sinks 2 negative clump layers (-1, -2), and if you keep shrinking past -2.0 it deletes/carves the terrain away!
     */
    applyClumpBrush(wx, wy, radius, dir = 1, strength = 0.16) {
      const r = Math.max(12, radius);
      const r2 = r * r;
      const delta = dir * strength;
      const pullK = this.params.pullRadius;

      for (const key of global.TerrainVoronoi.LAYER_ORDER) {
        if (key === 'ice') continue;
        const layer = this.layers[key];
        if (layer.workChunks.size === 0 && layer.bakedChunks.size === 0) continue;

        const sy = wy + this.getLayerHeight(key);

        // If shrinking, bake any draggable metaball objects under the brush so they can be shrunk & deleted!
        if (dir < 0) {
          for (let i = this.objects.length - 1; i >= 0; i--) {
            const obj = this.objects[i];
            if (obj.styleKey === key && this.getObjectDist(obj, wx, sy) <= r) {
              this._bakeObjectIntoChunks(obj, pullK);
              this.objects.splice(i, 1);
            }
          }
        }

        const minGx = Math.floor((wx - r) / CELL);
        const maxGx = Math.ceil((wx + r) / CELL);
        const minGy = Math.floor((sy - r) / CELL);
        const maxGy = Math.ceil((sy + r) / CELL);
        const cx0 = floorDiv(minGx, CHUNK_CELLS);
        const cx1 = floorDiv(maxGx, CHUNK_CELLS);
        const cy0 = floorDiv(minGy, CHUNK_CELLS);
        const cy1 = floorDiv(maxGy, CHUNK_CELLS);

        let touched = false;
        for (let cy = cy0; cy <= cy1; cy++) {
          for (let cx = cx0; cx <= cx1; cx++) {
            const ck = chunkKey(cx, cy);
            if (!layer.workChunks.has(ck) && !layer.bakedChunks.has(ck)) continue;
            let cArr = layer.clumpChunks.get(ck);
            const createdClump = !cArr;
            if (!cArr) {
              cArr = new Float32Array(CHUNK_LEN);
            }
            let bArr = null;
            let chunkModified = false;
            let carvedBaked = false;
            const gxStart = Math.max(minGx, cx * CHUNK_CELLS);
            const gxEnd = Math.min(maxGx, (cx + 1) * CHUNK_CELLS - 1);
            const gyStart = Math.max(minGy, cy * CHUNK_CELLS);
            const gyEnd = Math.min(maxGy, (cy + 1) * CHUNK_CELLS - 1);
            for (let gy = gyStart; gy <= gyEnd; gy++) {
              const dy = gy * CELL - sy;
              const dy2 = dy * dy;
              if (dy2 >= r2) continue;
              const ly = gy - cy * CHUNK_CELLS;
              const row = ly * CHUNK_CELLS;
              for (let gx = gxStart; gx <= gxEnd; gx++) {
                const dx = gx * CELL - wx;
                const d2 = dx * dx + dy2;
                if (d2 >= r2) continue;
                const fall = 1 - d2 / r2;
                const w = fall * fall;
                const lx = gx - cx * CHUNK_CELLS;
                const idx = row + lx;
                const nextVal = cArr[idx] + delta * w;
                if (nextVal < -2.0) {
                  // Past 2 negative layers -> keep shrinking carves/deletes the terrain away!
                  cArr[idx] = -2.0;
                  if (!bArr && layer.bakedChunks.has(ck)) {
                    bArr = this._getMutableBakedChunk(layer, cx, cy);
                  }
                  if (bArr && bArr[idx] < MAX_DIST) {
                    const excess = (-2.0 - nextVal) * 14.0;
                    bArr[idx] = Math.min(MAX_DIST, bArr[idx] + excess);
                    carvedBaked = true;
                  }
                } else {
                  cArr[idx] = Math.min(8.0, nextVal);
                }
                chunkModified = true;
              }
            }
            if (chunkModified) {
              if (createdClump) layer.clumpChunks.set(ck, cArr);
              if (carvedBaked && bArr) {
                let allFar = true;
                for (let i = 0; i < CHUNK_LEN; i++) {
                  if (bArr[i] < MAX_DIST - 1) { allFar = false; break; }
                }
                if (allFar) {
                  layer.bakedChunks.delete(ck);
                  layer.sharedChunks.delete(ck);
                  layer.clumpChunks.delete(ck);
                }
                layer.dirtyWorkChunks.add(ck);
              }
              layer.dirtyEffChunks.add(ck);
              touched = true;
            }
          }
        }
        if (touched) {
          layer.contoursDirty = true;
        }
      }
    }

    applySmoothBrush(wx, wy, radius, strength = 0.42) {
      const pullK = this.params.pullRadius;
      for (let i = this.objects.length - 1; i >= 0; i--) {
        const obj = this.objects[i];
        if (this.getObjectDist(obj, wx, wy + this.getLayerHeight(obj.styleKey)) <= radius) {
          this._bakeObjectIntoChunks(obj, pullK);
          this.objects.splice(i, 1);
        }
      }

      const invR = 1 / Math.max(1, radius);

      for (const key of global.TerrainVoronoi.LAYER_ORDER) {
        const layer = this.layers[key];
        if (layer.bakedChunks.size === 0) continue;

        const sy = wy + this.getLayerHeight(key);
        const minGx = Math.floor((wx - radius) / CELL);
        const maxGx = Math.ceil((wx + radius) / CELL);
        const minGy = Math.floor((sy - radius) / CELL);
        const maxGy = Math.ceil((sy + radius) / CELL);

        const bw = maxGx - minGx + 1;
        const bh = maxGy - minGy + 1;
        if (bw <= 0 || bh <= 0) continue;

        const temp = new Float32Array(bw * bh);
        let touched = false;

        for (let gy = minGy; gy <= maxGy; gy++) {
          const dy = gy * CELL - sy;
          const tRow = (gy - minGy) * bw;
          for (let gx = minGx; gx <= maxGx; gx++) {
            const dx = gx * CELL - wx;
            const dist = Math.hypot(dx, dy) * invR;
            const cVal = this._sampleChunkMap(layer.bakedChunks, gx, gy);
            if (dist >= 1) {
              temp[tRow + (gx - minGx)] = cVal;
              continue;
            }
            if (cVal < 40) touched = true;
            const w = (1 - dist * dist) * strength;
            const avg =
              (cVal * 4 +
                this._sampleChunkMap(layer.bakedChunks, gx - 1, gy) * 2 +
                this._sampleChunkMap(layer.bakedChunks, gx + 1, gy) * 2 +
                this._sampleChunkMap(layer.bakedChunks, gx, gy - 1) * 2 +
                this._sampleChunkMap(layer.bakedChunks, gx, gy + 1) * 2 +
                this._sampleChunkMap(layer.bakedChunks, gx - 1, gy - 1) +
                this._sampleChunkMap(layer.bakedChunks, gx + 1, gy - 1) +
                this._sampleChunkMap(layer.bakedChunks, gx - 1, gy + 1) +
                this._sampleChunkMap(layer.bakedChunks, gx + 1, gy + 1)) /
              16;
            temp[tRow + (gx - minGx)] = cVal + (avg - cVal) * w;
          }
        }

        if (touched) {
          for (let gy = minGy; gy <= maxGy; gy++) {
            const tRow = (gy - minGy) * bw;
            for (let gx = minGx; gx <= maxGx; gx++) {
              const v = temp[tRow + (gx - minGx)];
              if (v < MAX_DIST - 0.5) {
                const cx = floorDiv(gx, CHUNK_CELLS);
                const cy = floorDiv(gy, CHUNK_CELLS);
                const arr = this._getMutableBakedChunk(layer, cx, cy);
                arr[(gy - cy * CHUNK_CELLS) * CHUNK_CELLS + (gx - cx * CHUNK_CELLS)] = v;
              }
            }
          }
          this.markChunkRangeDirty(
            key,
            floorDiv(minGx, CHUNK_CELLS),
            floorDiv(maxGx, CHUNK_CELLS),
            floorDiv(minGy, CHUNK_CELLS),
            floorDiv(maxGy, CHUNK_CELLS)
          );
        }
      }
    }

    bakePolyline(points, radius, pullK = 36, mode = 'add', styleKey = this.params.activeStyle) {
      const layer = this.getLayer(styleKey);
      const localChunks = new Map();

      for (let i = 0; i < points.length - 1; i++) {
        const a = points[i];
        const b = points[i + 1];
        const rA = a.r !== undefined ? a.r : radius;
        const rB = b.r !== undefined ? b.r : radius;
        const pad = Math.max(rA, rB) + Math.max(54, pullK + 18);

        const minGx = Math.floor((Math.min(a.x, b.x) - pad) / CELL);
        const maxGx = Math.ceil((Math.max(a.x, b.x) + pad) / CELL);
        const minGy = Math.floor((Math.min(a.y, b.y) - pad) / CELL);
        const maxGy = Math.ceil((Math.max(a.y, b.y) + pad) / CELL);

        const cx0 = floorDiv(minGx, CHUNK_CELLS);
        const cx1 = floorDiv(maxGx, CHUNK_CELLS);
        const cy0 = floorDiv(minGy, CHUNK_CELLS);
        const cy1 = floorDiv(maxGy, CHUNK_CELLS);

        const vx = b.x - a.x, vy = b.y - a.y;
        const lenSq = vx * vx + vy * vy;

        for (let cy = cy0; cy <= cy1; cy++) {
          const gyStart = Math.max(minGy, cy * CHUNK_CELLS);
          const gyEnd = Math.min(maxGy, (cy + 1) * CHUNK_CELLS - 1);
          for (let cx = cx0; cx <= cx1; cx++) {
            const gxStart = Math.max(minGx, cx * CHUNK_CELLS);
            const gxEnd = Math.min(maxGx, (cx + 1) * CHUNK_CELLS - 1);
            const arr = this._getOrCreateChunk(localChunks, cx, cy);
            const baseGx = cx * CHUNK_CELLS;
            const baseGy = cy * CHUNK_CELLS;

            for (let gy = gyStart; gy <= gyEnd; gy++) {
              const wy = gy * CELL;
              const row = (gy - baseGy) * CHUNK_CELLS;
              for (let gx = gxStart; gx <= gxEnd; gx++) {
                const wx = gx * CELL;
                let t = lenSq > 1e-6 ? ((wx - a.x) * vx + (wy - a.y) * vy) / lenSq : 0;
                if (t < 0) t = 0;
                else if (t > 1) t = 1;
                const d = Math.hypot(wx - (a.x + vx * t), wy - (a.y + vy * t)) - (rA + (rB - rA) * t);
                const idx = row + (gx - baseGx);
                if (d < arr[idx]) arr[idx] = d;
              }
            }
          }
        }
      }

      for (const [ck, lArr] of localChunks.entries()) {
        const [cx, cy] = parseChunkKey(ck);
        const bArr = this._getMutableBakedChunk(layer, cx, cy);
        if (mode === 'add') {
          for (let i = 0; i < CHUNK_LEN; i++) {
            if (lArr[i] < MAX_DIST) {
              bArr[i] = Math.max(-MAX_DIST, Math.min(MAX_DIST, smin(bArr[i], lArr[i], pullK)));
            }
          }
        } else {
          for (let i = 0; i < CHUNK_LEN; i++) {
            if (lArr[i] < MAX_DIST) {
              bArr[i] = Math.max(-MAX_DIST, Math.min(MAX_DIST, ssub(bArr[i], lArr[i], pullK)));
            }
          }
        }
        layer.dirtyWorkChunks.add(ck);
        layer.dirtyEffChunks.add(ck);
      }
      layer.contoursDirty = true;
    }

    // -------------------------------------------------------------------------
    // Incremental Per-Chunk SDF & Marching Squares Caching!
    // -------------------------------------------------------------------------
    _rebuildSingleWorkChunk(layer, ck, styleObjs) {
      const [cx, cy] = parseChunkKey(ck);
      const baseX = cx * CHUNK_WORLD;
      const baseY = cy * CHUNK_WORLD;
      const pullK = this.params.pullRadius;

      const baked = layer.bakedChunks.get(ck);
      const strokeAdd = this.strokeActive && this.strokeMode === 'add' && this.strokeStyle === layer.styleKey
        ? this.strokeChunks.get(ck)
        : null;

      // Filter only objects overlapping this specific chunk
      const cMinX = baseX, cMaxX = baseX + CHUNK_WORLD;
      const cMinY = baseY, cMaxY = baseY + CHUNK_WORLD;
      const padBase = pullK + CELL * 4;
      const localObjs = [];
      for (let i = 0; i < styleObjs.length; i++) {
        const o = styleObjs[i];
        const pad = o.r + padBase;
        if (o.type === 'blob') {
          if (o.x + pad >= cMinX && o.x - pad <= cMaxX && o.y + pad >= cMinY && o.y - pad <= cMaxY) {
            localObjs.push(o);
          }
        } else {
          if (
            Math.max(o.x1, o.x2) + pad >= cMinX &&
            Math.min(o.x1, o.x2) - pad <= cMaxX &&
            Math.max(o.y1, o.y2) + pad >= cMinY &&
            Math.min(o.y1, o.y2) - pad <= cMaxY
          ) {
            localObjs.push(o);
          }
        }
      }

      if (!baked && !strokeAdd && localObjs.length === 0) {
        layer.workChunks.delete(ck);
        return;
      }

      let arr = layer.workChunks.get(ck);
      if (!arr) {
        arr = new Float32Array(CHUNK_LEN);
        layer.workChunks.set(ck, arr);
      }

      if (baked) arr.set(baked);
      else arr.fill(MAX_DIST);

      // Blend local objects
      for (let i = 0; i < localObjs.length; i++) {
        const obj = localObjs[i];
        if (obj.type === 'blob') {
          const ox = obj.x, oy = obj.y, or = obj.r;
          for (let ly = 0; ly < CHUNK_CELLS; ly++) {
            const dy = baseY + ly * CELL - oy;
            const row = ly * CHUNK_CELLS;
            for (let lx = 0; lx < CHUNK_CELLS; lx++) {
              const d = Math.hypot(baseX + lx * CELL - ox, dy) - or;
              arr[row + lx] = smin(arr[row + lx], d, pullK);
            }
          }
        } else {
          const ax = obj.x1, ay = obj.y1, bx = obj.x2, by = obj.y2, or = obj.r;
          const vx = bx - ax, vy = by - ay;
          const lenSq = vx * vx + vy * vy;
          const invLenSq = lenSq > 1e-6 ? 1 / lenSq : 0;
          for (let ly = 0; ly < CHUNK_CELLS; ly++) {
            const wy = baseY + ly * CELL;
            const row = ly * CHUNK_CELLS;
            for (let lx = 0; lx < CHUNK_CELLS; lx++) {
              const wx = baseX + lx * CELL;
              let t = invLenSq > 0 ? ((wx - ax) * vx + (wy - ay) * vy) * invLenSq : 0;
              if (t < 0) t = 0;
              else if (t > 1) t = 1;
              const d = Math.hypot(wx - (ax + vx * t), wy - (ay + vy * t)) - or;
              arr[row + lx] = smin(arr[row + lx], d, pullK);
            }
          }
        }
      }

      if (strokeAdd) {
        for (let i = 0; i < CHUNK_LEN; i++) {
          const sd = strokeAdd[i];
          if (sd < MAX_DIST) arr[i] = smin(arr[i], sd, pullK);
        }
      }

      if (this.strokeActive && this.strokeMode === 'carve') {
        const carveK = Math.max(8, pullK * 0.45);
        const hCells = Math.round(this.getLayerHeight(layer.styleKey) / CELL);
        const baseGx = cx * CHUNK_CELLS;
        const baseGy = cy * CHUNK_CELLS;
        const scy0 = floorDiv(baseGy - hCells, CHUNK_CELLS);
        const scy1 = floorDiv(baseGy + CHUNK_CELLS - 1 - hCells, CHUNK_CELLS);
        let touches = false;
        for (let sy = scy0; sy <= scy1; sy++) {
          if (this.strokeChunks.has(chunkKey(cx, sy))) { touches = true; break; }
        }
        if (touches) {
          for (let ly = 0; ly < CHUNK_CELLS; ly++) {
            const sGy = baseGy + ly - hCells;
            const scy = floorDiv(sGy, CHUNK_CELLS);
            const sArr = this.strokeChunks.get(chunkKey(cx, scy));
            if (!sArr) continue;
            const sRow = (sGy - scy * CHUNK_CELLS) * CHUNK_CELLS;
            const row = ly * CHUNK_CELLS;
            for (let lx = 0; lx < CHUNK_CELLS; lx++) {
              const sd = sArr[sRow + lx];
              if (sd < MAX_DIST) arr[row + lx] = ssub(arr[row + lx], sd, carveK);
            }
          }
        }
      }
    }

    _getNoiseConfigForLayer(layer) {
      const style = global.TerrainVoronoi.STYLES[layer.styleKey];
      if (Math.abs(layer.rockiness) <= 0.005) {
        return { profile: null, amp: 0 };
      }
      if (style.noiseProfile === 'basalt') return { profile: 'basalt', amp: layer.rockiness * 10.5 };
      if (style.noiseProfile === 'glacier') return { profile: 'glacier', amp: layer.rockiness * 7.0 };
      return { profile: 'stone', amp: layer.rockiness * 5.8 };
    }

    /**
     * Extract Marching Squares segments for ONE single chunk (cx, cy) and cache as flat typed arrays!
     */
    _extractSingleChunkSegs(effChunks, cx, cy) {
      const c00 = effChunks.get(chunkKey(cx, cy));
      const c10 = effChunks.get(chunkKey(cx + 1, cy));
      const c01 = effChunks.get(chunkKey(cx, cy + 1));
      const c11 = effChunks.get(chunkKey(cx + 1, cy + 1));
      if (!c00 && !c10 && !c01 && !c11) return null;

      const fromIds = [];
      const toIds = [];
      const fxList = [];
      const fyList = [];

      const addSeg = (fromId, fx, fy, toId) => {
        fromIds.push(fromId);
        toIds.push(toId);
        fxList.push(fx);
        fyList.push(fy);
      };

      const interp = (a, b) => {
        const denom = a - b;
        if (Math.abs(denom) < 1e-6) return 0.5;
        let t = a / denom;
        if (t < 0.002) t = 0.002;
        else if (t > 0.998) t = 0.998;
        return t;
      };

      const baseGx = cx * CHUNK_CELLS;
      const baseGy = cy * CHUNK_CELLS;

      for (let ly = 0; ly < CHUNK_CELLS; ly++) {
        const gy = baseGy + ly;
        const y0 = gy * CELL;
        const y1 = y0 + CELL;
        const isLastY = ly === CHUNK_CELLS - 1;
        const row0 = ly * CHUNK_CELLS;
        const row1 = row0 + CHUNK_CELLS;

        for (let lx = 0; lx < CHUNK_CELLS; lx++) {
          const isLastX = lx === CHUNK_CELLS - 1;
          const v0 = c00 ? c00[row0 + lx] : MAX_DIST;
          const v1 = !isLastX ? (c00 ? c00[row0 + lx + 1] : MAX_DIST) : (c10 ? c10[row0] : MAX_DIST);
          const v3 = !isLastY ? (c00 ? c00[row1 + lx] : MAX_DIST) : (c01 ? c01[lx] : MAX_DIST);
          const v2 = !isLastX && !isLastY
            ? (c00 ? c00[row1 + lx + 1] : MAX_DIST)
            : isLastX && !isLastY
            ? (c10 ? c10[row1] : MAX_DIST)
            : !isLastX && isLastY
            ? (c01 ? c01[lx + 1] : MAX_DIST)
            : (c11 ? c11[0] : MAX_DIST);

          const mask = (v0 < 0 ? 8 : 0) | (v1 < 0 ? 4 : 0) | (v2 < 0 ? 2 : 0) | (v3 < 0 ? 1 : 0);
          if (mask === 0 || mask === 15) continue;

          const gx = baseGx + lx;
          const x0 = gx * CELL;
          const x1 = x0 + CELL;

          const p00 = (gy + EDGE_BIAS) * EDGE_STRIDE + (gx + EDGE_BIAS);
          const topId = p00 * 2;
          const leftId = topId + 1;
          const botId = (p00 + EDGE_STRIDE) * 2;
          const rightId = (p00 + 1) * 2 + 1;

          let tx, ty, rx, ry, bx, by, lx0, ly0;
          const getTop = () => { tx = x0 + interp(v0, v1) * CELL; ty = y0; };
          const getRight = () => { rx = x1; ry = y0 + interp(v1, v2) * CELL; };
          const getBot = () => { bx = x0 + interp(v3, v2) * CELL; by = y1; };
          const getLeft = () => { lx0 = x0; ly0 = y0 + interp(v0, v3) * CELL; };

          switch (mask) {
            case 1: getLeft(); addSeg(leftId, lx0, ly0, botId); break;
            case 2: getBot(); addSeg(botId, bx, by, rightId); break;
            case 3: getLeft(); addSeg(leftId, lx0, ly0, rightId); break;
            case 4: getRight(); addSeg(rightId, rx, ry, topId); break;
            case 5: {
              const avg = (v0 + v1 + v2 + v3) * 0.25;
              getLeft(); getRight();
              if (avg < 0) { addSeg(leftId, lx0, ly0, topId); addSeg(rightId, rx, ry, botId); }
              else { addSeg(leftId, lx0, ly0, botId); addSeg(rightId, rx, ry, topId); }
              break;
            }
            case 6: getBot(); addSeg(botId, bx, by, topId); break;
            case 7: getLeft(); addSeg(leftId, lx0, ly0, topId); break;
            case 8: getTop(); addSeg(topId, tx, ty, leftId); break;
            case 9: getTop(); addSeg(topId, tx, ty, botId); break;
            case 10: {
              const avg = (v0 + v1 + v2 + v3) * 0.25;
              getTop(); getBot();
              if (avg < 0) { addSeg(topId, tx, ty, rightId); addSeg(botId, bx, by, leftId); }
              else { addSeg(topId, tx, ty, leftId); addSeg(botId, bx, by, rightId); }
              break;
            }
            case 11: getTop(); addSeg(topId, tx, ty, rightId); break;
            case 12: getRight(); addSeg(rightId, rx, ry, leftId); break;
            case 13: getRight(); addSeg(rightId, rx, ry, botId); break;
            case 14: getBot(); addSeg(botId, bx, by, leftId); break;
          }
        }
      }

      if (fromIds.length === 0) return null;
      return {
        len: fromIds.length,
        from: Float64Array.from(fromIds),
        to: Float64Array.from(toIds),
        fx: Float32Array.from(fxList),
        fy: Float32Array.from(fyList),
      };
    }

    _stitchChunkSegs(chunkSegsMap, smoothIters) {
      // Single-pass flat buffer + single Map lookup (3x faster than 3 Maps + Set!)
      let total = 0;
      for (const seg of chunkSegsMap.values()) total += seg.len;
      if (total === 0) return [];

      const allTo = new Float64Array(total);
      const allFx = new Float32Array(total);
      const allFy = new Float32Array(total);
      const visited = new Uint8Array(total);
      const idToIdx = new Map();

      let offset = 0;
      for (const seg of chunkSegsMap.values()) {
        const { len, from, to, fx, fy } = seg;
        for (let i = 0; i < len; i++) {
          const idx = offset + i;
          idToIdx.set(from[i], idx);
          allTo[idx] = to[i];
          allFx[idx] = fx[i];
          allFy[idx] = fy[i];
        }
        offset += len;
      }

      const loops = [];
      for (let startIdx = 0; startIdx < total; startIdx++) {
        if (visited[startIdx]) continue;
        const pts = [];
        let currIdx = startIdx;
        let guard = 0;
        while (currIdx !== undefined && !visited[currIdx] && guard < 200000) {
          visited[currIdx] = 1;
          pts.push({ x: allFx[currIdx], y: allFy[currIdx] });
          currIdx = idToIdx.get(allTo[currIdx]);
          guard++;
        }
        if (pts.length >= 4 && currIdx === startIdx) {
          loops.push(pts);
        }
      }

      if (smoothIters > 0) {
        for (let i = 0; i < loops.length; i++) {
          this._taubinSmooth(loops[i], smoothIters);
        }
      }

      return loops;
    }

    _taubinSmooth(pts, iterations) {
      const n = pts.length;
      if (n < 5) return;
      const tx = new Float32Array(n);
      const ty = new Float32Array(n);
      const lambda = 0.42;
      const mu = -0.43;

      for (let iter = 0; iter < iterations; iter++) {
        for (let i = 0; i < n; i++) {
          const prev = pts[(i - 1 + n) % n];
          const curr = pts[i];
          const next = pts[(i + 1) % n];
          tx[i] = curr.x + lambda * ((prev.x + next.x) * 0.5 - curr.x);
          ty[i] = curr.y + lambda * ((prev.y + next.y) * 0.5 - curr.y);
        }
        for (let i = 0; i < n; i++) { pts[i].x = tx[i]; pts[i].y = ty[i]; }
        for (let i = 0; i < n; i++) {
          const prev = pts[(i - 1 + n) % n];
          const curr = pts[i];
          const next = pts[(i + 1) % n];
          tx[i] = curr.x + mu * ((prev.x + next.x) * 0.5 - curr.x);
          ty[i] = curr.y + mu * ((prev.y + next.y) * 0.5 - curr.y);
        }
        for (let i = 0; i < n; i++) { pts[i].x = tx[i]; pts[i].y = ty[i]; }
      }
    }

    _extractCliffChains(loops, styleKey) {
      const chains = [];
      for (let l = 0; l < loops.length; l++) {
        const pts = loops[l];
        const n = pts.length;
        if (n < 3) continue;

        const isFront = new Uint8Array(n);
        let nonFrontIdx = -1;
        for (let i = 0; i < n; i++) {
          if (pts[(i + 1) % n].x < pts[i].x) isFront[i] = 1;
          else nonFrontIdx = i;
        }
        if (nonFrontIdx === -1) continue;

        for (let i = 0; i < n; i++) {
          if (!isFront[i]) {
            const prevF = isFront[(i - 1 + n) % n];
            const nextF = isFront[(i + 1) % n];
            if (prevF && nextF && Math.abs(pts[(i + 1) % n].x - pts[i].x) < 0.6) {
              isFront[i] = 1;
            }
          }
        }

        nonFrontIdx = -1;
        for (let i = 0; i < n; i++) {
          if (!isFront[i]) { nonFrontIdx = i; break; }
        }
        if (nonFrontIdx === -1) continue;

        let idx = (nonFrontIdx + 1) % n;
        let walked = 0;
        while (walked < n) {
          if (isFront[idx]) {
            const chain = [pts[idx]];
            let sumY = pts[idx].y;
            let minX = pts[idx].x, maxX = pts[idx].x;
            let minY = pts[idx].y, maxY = pts[idx].y;
            while (walked < n && isFront[idx]) {
              const nextIdx = (idx + 1) % n;
              const p = pts[nextIdx];
              chain.push(p);
              sumY += p.y;
              if (p.x < minX) minX = p.x;
              if (p.x > maxX) maxX = p.x;
              if (p.y < minY) minY = p.y;
              if (p.y > maxY) maxY = p.y;
              idx = nextIdx;
              walked++;
            }
            if (chain.length >= 2 && Math.abs(chain[0].x - chain[chain.length - 1].x) >= 0.7) {
              // Subdivide cliff chains into ~6-vertex (~30px) local pieces for exact painter's Y-sort
              const MAX_SEG = 6;
              if (chain.length <= MAX_SEG + 2) {
                chains.push({
                  pts: chain,
                  sortY: sumY / chain.length,
                  styleKey,
                  minX, maxX, minY, maxY,
                  drawRightEdge: true,
                  drawLeftEdge: true,
                });
              } else {
                for (let s = 0; s < chain.length - 1; s += MAX_SEG) {
                  const end = Math.min(chain.length - 1, s + MAX_SEG);
                  const sub = chain.slice(s, end + 1);
                  let sSumY = 0, sMinX = Infinity, sMaxX = -Infinity, sMinY = Infinity, sMaxY = -Infinity;
                  for (let k = 0; k < sub.length; k++) {
                    const sp = sub[k];
                    sSumY += sp.y;
                    if (sp.x < sMinX) sMinX = sp.x;
                    if (sp.x > sMaxX) sMaxX = sp.x;
                    if (sp.y < sMinY) sMinY = sp.y;
                    if (sp.y > sMaxY) sMaxY = sp.y;
                  }
                  chains.push({
                    pts: sub,
                    sortY: sSumY / sub.length,
                    styleKey,
                    minX: sMinX, maxX: sMaxX, minY: sMinY, maxY: sMaxY,
                    drawRightEdge: s === 0,
                    drawLeftEdge: end === chain.length - 1,
                  });
                }
              }
            }
          } else {
            idx = (idx + 1) % n;
            walked++;
          }
        }
      }
      chains.sort((a, b) => a.sortY - b.sortY);
      return chains;
    }

    ensureGeometry() {
      const order = global.TerrainVoronoi.LAYER_ORDER;
      const pullK = this.params.pullRadius;

      // Group objects by styleKey once
      const objsByStyle = {};
      for (let i = 0; i < order.length; i++) objsByStyle[order[i]] = [];
      for (let i = 0; i < this.objects.length; i++) {
        objsByStyle[this.objects[i].styleKey].push(this.objects[i]);
      }

      // Pass 1: Incrementally rebuild ONLY dirty workChunks
      for (let k = 0; k < order.length; k++) {
        const key = order[k];
        const layer = this.layers[key];
        const styleObjs = objsByStyle[key];

        if (layer.allWorkDirty) {
          layer.workChunks.clear();
          const allKeys = new Set(layer.bakedChunks.keys());
          const padBase = pullK + CELL * 4;
          for (let i = 0; i < styleObjs.length; i++) {
            const r = this._getObjectChunkRange(styleObjs[i], styleObjs[i].r + padBase);
            for (let cy = r.cy0; cy <= r.cy1; cy++) {
              for (let cx = r.cx0; cx <= r.cx1; cx++) allKeys.add(chunkKey(cx, cy));
            }
          }
          if (this.strokeActive && this.strokeMode === 'add' && this.strokeStyle === key) {
            for (const ck of this.strokeChunks.keys()) allKeys.add(ck);
          }
          for (const ck of allKeys) {
            this._rebuildSingleWorkChunk(layer, ck, styleObjs);
          }
          layer.allWorkDirty = false;
          layer.dirtyWorkChunks.clear();
        } else if (layer.dirtyWorkChunks.size > 0) {
          for (const ck of layer.dirtyWorkChunks) {
            this._rebuildSingleWorkChunk(layer, ck, styleObjs);
          }
          layer.dirtyWorkChunks.clear();
        }
      }

      // Pass 2: Incrementally rebuild ONLY dirty effChunks + ONLY dirty chunkSegs, then stitch!
      for (let k = 0; k < order.length; k++) {
        const key = order[k];
        const layer = this.layers[key];
        if (!layer.contoursDirty && !layer.allEffDirty && layer.dirtyEffChunks.size === 0) continue;

        if (layer.workChunks.size === 0) {
          layer.effChunks.clear();
          layer.chunkSegs.clear();
          layer.hillShadingChunks.clear();
          layer.clumpChunks.clear();
          layer.dirtyEffChunks.clear();
          layer.allEffDirty = false;
          layer.loops = [];
          layer.cliffChains = [];
          layer.topPath = null;
          layer.bbox = null;
          for (let t = 0; t < layer.hillTiers.length; t++) {
            const ht = layer.hillTiers[t];
            ht.chunks.clear();
            ht.chunkSegs.clear();
            ht.loops = [];
            ht.cliffChains = [];
            ht.topPath = null;
            ht.bbox = null;
          }
          for (let t = 0; t < layer.sinkTiers.length; t++) {
            const st = layer.sinkTiers[t];
            st.chunks.clear();
            st.chunkSegs.clear();
            st.loops = [];
            st.topPath = null;
            st.bbox = null;
          }
          layer.contoursDirty = false;
          continue;
        }

        const { profile, amp: rockAmp } = this._getNoiseConfigForLayer(layer);
        const attenRange = Math.max(16, Math.abs(rockAmp) * 2.1);

        const neighbors = [];
        for (let m = 0; m < order.length; m++) {
          const otherKey = order[m];
          if (otherKey === key) continue;
          const otherLayer = this.layers[otherKey];
          if (otherLayer.workChunks.size === 0) continue;
          const kCross = this.getCrossPullRadius(key, otherKey);
          if (kCross > 0.5) neighbors.push({ chunks: otherLayer.workChunks, kCross });
        }

        // Determine which chunks need effChunk recomputed
        const hillAmt = this.params.hillAnomalies || 0;
        const absHill = Math.abs(hillAmt);
        const hasClumps = layer.clumpChunks && layer.clumpChunks.size > 0;
        const noHills = key === 'ice' || (key === 'cookie' && !hasClumps);
        const useSmoothHills = !noHills && absHill > 0.02 && this.params.smoothHills;
        const useRaisedHills = (!noHills && absHill > 0.02 && !this.params.smoothHills) || hasClumps;
        // Keep thresholds positive so hills stay localized anomalies instead of lifting the whole plateau!
        const spread = Math.min(1.0, absHill);
        const thresh1 = 0.56 - spread * 0.42;
        const thresh2 = thresh1 + 0.28;
        const thresh3 = thresh2 + 0.26;
        let effToRebuild;
        if (layer.allEffDirty) {
          layer.effChunks.clear();
          layer.chunkSegs.clear();
          layer.hillShadingChunks.clear();
          for (let t = 0; t < layer.hillTiers.length; t++) {
            layer.hillTiers[t].chunks.clear();
            layer.hillTiers[t].chunkSegs.clear();
          }
          for (let t = 0; t < layer.sinkTiers.length; t++) {
            layer.sinkTiers[t].chunks.clear();
            layer.sinkTiers[t].chunkSegs.clear();
          }
          effToRebuild = new Set(layer.workChunks.keys());
          layer.allEffDirty = false;
        } else {
          effToRebuild = new Set(layer.dirtyEffChunks);
        }
        layer.dirtyEffChunks.clear();

        // Update effChunks ONLY for changed chunks
        const segsToRebuild = new Set();
        const hillsToRebuild = new Set();
        for (const ck of effToRebuild) {
          const [cx, cy] = parseChunkKey(ck);
          const wArr = layer.workChunks.get(ck);
          if (!wArr) {
            layer.effChunks.delete(ck);
            layer.hillShadingChunks.delete(ck);
            for (let t = 0; t < layer.hillTiers.length; t++) layer.hillTiers[t].chunks.delete(ck);
            for (let t = 0; t < layer.sinkTiers.length; t++) layer.sinkTiers[t].chunks.delete(ck);
          } else {
            let eArr = layer.effChunks.get(ck);
            if (!eArr) {
              eArr = new Float32Array(CHUNK_LEN);
              layer.effChunks.set(ck, eArr);
            }
            const nArr = profile && Math.abs(rockAmp) > 0.01 ? this._getNoiseChunk(profile, cx, cy) : null;
            const hArr = (!noHills && absHill > 0.02 && !this.params.smoothHills) ? this._getNoiseChunk('hills', cx, cy) : null;
            const cArr = hasClumps ? layer.clumpChunks.get(ck) : null;

            // Fast pre-scan: only allocate & compute hillTiers/sinkTiers that can actually appear inside terrain!
            let maxHn = -999;
            let minCv = 0;
            if (useRaisedHills || cArr) {
              for (let i = 0; i < CHUNK_LEN; i++) {
                if (wArr[i] > 12) continue;
                const cv = cArr ? cArr[i] : 0;
                if (cv < minCv) minCv = cv;
                if (useRaisedHills) {
                  const hn = (hArr ? hArr[i] : 0) + cv * 0.88;
                  if (hn > maxHn) maxHn = hn;
                }
              }
            }

            const activeHillTiers = [];
            if (useRaisedHills) {
              for (let t = 0; t < layer.hillTiers.length; t++) {
                const tThresh = thresh1 + t * 0.34;
                if (maxHn > tThresh - 0.12) {
                  let ha = layer.hillTiers[t].chunks.get(ck);
                  if (!ha) { ha = new Float32Array(CHUNK_LEN); layer.hillTiers[t].chunks.set(ck, ha); }
                  activeHillTiers.push({ t, arr: ha, thresh: tThresh, inset: 5.5 + t * 5.0, k: Math.max(6, 14 - t) });
                } else {
                  layer.hillTiers[t].chunks.delete(ck);
                  layer.hillTiers[t].chunkSegs.delete(ck);
                }
              }
            }
            let s1Arr = null, s2Arr = null;
            if (hasClumps) {
              if (cArr && minCv < -0.25) {
                s1Arr = layer.sinkTiers[0].chunks.get(ck);
                if (!s1Arr) { s1Arr = new Float32Array(CHUNK_LEN); layer.sinkTiers[0].chunks.set(ck, s1Arr); }
              } else {
                layer.sinkTiers[0].chunks.delete(ck);
                layer.sinkTiers[0].chunkSegs.delete(ck);
              }
              if (cArr && minCv < -1.05) {
                s2Arr = layer.sinkTiers[1].chunks.get(ck);
                if (!s2Arr) { s2Arr = new Float32Array(CHUNK_LEN); layer.sinkTiers[1].chunks.set(ck, s2Arr); }
              } else {
                layer.sinkTiers[1].chunks.delete(ck);
                layer.sinkTiers[1].chunkSegs.delete(ck);
              }
            }
            const nbArrs = [];
            for (let n = 0; n < neighbors.length; n++) {
              const arr = neighbors[n].chunks.get(ck);
              if (arr) nbArrs.push({ arr, kC: neighbors[n].kCross });
            }
            const nbCount = nbArrs.length;
            const activeHillCount = activeHillTiers.length;

            for (let i = 0; i < CHUNK_LEN; i++) {
              let d = wArr[i];
              for (let n = 0; n < nbCount; n++) {
                const dOther = nbArrs[n].arr[i];
                const kC = nbArrs[n].kC;
                const diff = d > dOther ? d - dOther : dOther - d;
                if (diff < kC) {
                  const h = (kC - diff) / kC;
                  d -= h * h * kC * 0.25;
                }
              }
              if (nArr) {
                const atten = d > 0 ? Math.max(0, 1 - d / attenRange) : 1;
                eArr[i] = d + nArr[i] * rockAmp * atten;
              } else {
                eArr[i] = d;
              }

              const cv = cArr ? cArr[i] : 0;
              if (activeHillCount > 0) {
                const hn = (hArr ? hArr[i] : 0) + cv * 0.88;
                for (let j = 0; j < activeHillCount; j++) {
                  const ht = activeHillTiers[j];
                  ht.arr[i] = smax(d + ht.inset, (ht.thresh - hn) * 44, ht.k);
                }
              }
              if (s1Arr) {
                s1Arr[i] = smax(d + 5.5, (cv + 0.35) * 44, 12);
              }
              if (s2Arr) {
                s2Arr[i] = smax(d + 12.5, (cv + 1.15) * 44, 10);
              }
            }
            if (useSmoothHills) hillsToRebuild.add(ck);
          }

          // Re-extract Marching Squares ONLY for this chunk and its left/top/diag-top-left neighbors
          segsToRebuild.add(ck);
          segsToRebuild.add(chunkKey(cx - 1, cy));
          segsToRebuild.add(chunkKey(cx, cy - 1));
          segsToRebuild.add(chunkKey(cx - 1, cy - 1));
        }

        for (const sck of segsToRebuild) {
          const [scx, scy] = parseChunkKey(sck);
          const seg = this._extractSingleChunkSegs(layer.effChunks, scx, scy);
          if (seg) layer.chunkSegs.set(sck, seg);
          else layer.chunkSegs.delete(sck);

          if (useRaisedHills) {
            for (let t = 0; t < layer.hillTiers.length; t++) {
              const ht = layer.hillTiers[t];
              if (ht.chunks.size === 0) {
                if (ht.chunkSegs.size > 0) ht.chunkSegs.clear();
                continue;
              }
              if (!ht.chunks.has(sck) && !ht.chunks.has(chunkKey(scx + 1, scy)) && !ht.chunks.has(chunkKey(scx, scy + 1)) && !ht.chunks.has(chunkKey(scx + 1, scy + 1))) {
                ht.chunkSegs.delete(sck);
                continue;
              }
              const hseg = this._extractSingleChunkSegs(ht.chunks, scx, scy);
              if (hseg) ht.chunkSegs.set(sck, hseg);
              else ht.chunkSegs.delete(sck);
            }
          }
          if (hasClumps) {
            for (let t = 0; t < layer.sinkTiers.length; t++) {
              const st = layer.sinkTiers[t];
              if (st.chunks.size === 0) {
                if (st.chunkSegs.size > 0) st.chunkSegs.clear();
                continue;
              }
              if (!st.chunks.has(sck) && !st.chunks.has(chunkKey(scx + 1, scy)) && !st.chunks.has(chunkKey(scx, scy + 1)) && !st.chunks.has(chunkKey(scx + 1, scy + 1))) {
                st.chunkSegs.delete(sck);
                continue;
              }
              const sseg = this._extractSingleChunkSegs(st.chunks, scx, scy);
              if (sseg) st.chunkSegs.set(sck, sseg);
              else st.chunkSegs.delete(sck);
            }
          }
        }

        if (useSmoothHills) {
          for (const hck of hillsToRebuild) {
            const [hcx, hcy] = parseChunkKey(hck);
            this._rebuildHillShadingChunk(layer, hcx, hcy, hillAmt);
          }
        } else {
          layer.hillShadingChunks.clear();
        }

        // Stitch ONLY cached boundary segments into closed loops
        layer.loops = this._stitchChunkSegs(layer.chunkSegs, layer.smoothIterations);
        layer.cliffChains = this._extractCliffChains(layer.loops, key);

        if (layer.loops.length > 0) {
          const path = new Path2D();
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          for (let i = 0; i < layer.loops.length; i++) {
            const pts = layer.loops[i];
            path.moveTo(pts[0].x, pts[0].y);
            if (pts[0].x < minX) minX = pts[0].x;
            if (pts[0].x > maxX) maxX = pts[0].x;
            if (pts[0].y < minY) minY = pts[0].y;
            if (pts[0].y > maxY) maxY = pts[0].y;
            for (let j = 1; j < pts.length; j++) {
              const px = pts[j].x, py = pts[j].y;
              path.lineTo(px, py);
              if (px < minX) minX = px;
              if (px > maxX) maxX = px;
              if (py < minY) minY = py;
              if (py > maxY) maxY = py;
            }
            path.closePath();
          }
          layer.topPath = path;
          layer.bbox = { minX, minY, maxX, maxY };
        } else {
          layer.topPath = null;
          layer.bbox = null;
        }

        // Stitch 3-tier raised 3D hills
        for (let t = 0; t < layer.hillTiers.length; t++) {
          const ht = layer.hillTiers[t];
          if (!useRaisedHills || ht.chunkSegs.size === 0) {
            ht.loops = [];
            ht.cliffChains = [];
            ht.topPath = null;
            ht.bbox = null;
            continue;
          }
          const rawHillLoops = this._stitchChunkSegs(ht.chunkSegs, Math.min(5, Math.max(3, layer.smoothIterations + 2)));
          ht.loops = rawHillLoops.filter((pts) => pts.length >= 10);
          ht.cliffChains = this._extractCliffChains(ht.loops, key);
          if (ht.loops.length > 0) {
            const hp = new Path2D();
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (let i = 0; i < ht.loops.length; i++) {
              const pts = ht.loops[i];
              hp.moveTo(pts[0].x, pts[0].y);
              if (pts[0].x < minX) minX = pts[0].x;
              if (pts[0].x > maxX) maxX = pts[0].x;
              if (pts[0].y < minY) minY = pts[0].y;
              if (pts[0].y > maxY) maxY = pts[0].y;
              for (let j = 1; j < pts.length; j++) {
                const px = pts[j].x, py = pts[j].y;
                hp.lineTo(px, py);
                if (px < minX) minX = px;
                if (px > maxX) maxX = px;
                if (py < minY) minY = py;
                if (py > maxY) maxY = py;
              }
              hp.closePath();
            }
            ht.topPath = hp;
            ht.bbox = { minX, minY, maxX, maxY };
          } else {
            ht.topPath = null;
            ht.bbox = null;
          }
        }

        // Stitch 2-layer MAX negative clumps (indented recessed basins!)
        for (let t = 0; t < layer.sinkTiers.length; t++) {
          const st = layer.sinkTiers[t];
          if (!hasClumps || st.chunkSegs.size === 0) {
            st.loops = [];
            st.topPath = null;
            st.bbox = null;
            continue;
          }
          const rawSinkLoops = this._stitchChunkSegs(st.chunkSegs, Math.min(5, Math.max(3, layer.smoothIterations + 2)));
          st.loops = rawSinkLoops.filter((pts) => pts.length >= 10);
          if (st.loops.length > 0) {
            const sp = new Path2D();
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (let i = 0; i < st.loops.length; i++) {
              const pts = st.loops[i];
              sp.moveTo(pts[0].x, pts[0].y);
              if (pts[0].x < minX) minX = pts[0].x;
              if (pts[0].x > maxX) maxX = pts[0].x;
              if (pts[0].y < minY) minY = pts[0].y;
              if (pts[0].y > maxY) maxY = pts[0].y;
              for (let j = 1; j < pts.length; j++) {
                const px = pts[j].x, py = pts[j].y;
                sp.lineTo(px, py);
                if (px < minX) minX = px;
                if (px > maxX) maxX = px;
                if (py < minY) minY = py;
                if (py > maxY) maxY = py;
              }
              sp.closePath();
            }
            st.topPath = sp;
            st.bbox = { minX, minY, maxX, maxY };
          } else {
            st.topPath = null;
            st.bbox = null;
          }
        }
        layer.contoursDirty = false;
      }
    }

    /**
     * Ultra-fast hover magnetic preview using a compact local flat grid (zero chunk allocations!)
     */
    updateHoverPreview(wx, wy, radius) {
      if (!this.params.livePreview || wx === null) {
        this.hoverPreview = null;
        this.hoverLoops = [];
        this.hoverIsCircleOnly = false;
        return;
      }

      this.ensureGeometry();
      const layer = this.getLayer(this.params.activeStyle);
      const h = this.getLayerHeight(layer.styleKey);
      const footX = wx;
      const footY = wy + h;
      this.hoverPreview = { x: footX, y: footY, r: radius, styleKey: layer.styleKey };

      const pullK = this.params.pullRadius;
      const reach = radius + pullK + 18;
      const hoverBox = { minX: footX - reach, maxX: footX + reach, minY: footY - reach, maxY: footY + reach };

      // Fast path: if cursor isn't near ANY active terrain of this layer or close-height neighbors,
      // skip Marching Squares completely and draw a clean circle!
      let nearTerrain = boxesOverlap(hoverBox, layer.bbox, 16);
      const neighbors = [];
      for (const otherKey of global.TerrainVoronoi.LAYER_ORDER) {
        if (otherKey === layer.styleKey) continue;
        const otherLayer = this.layers[otherKey];
        if (!otherLayer.bbox) continue;
        const kCross = this.getCrossPullRadius(layer.styleKey, otherKey);
        if (kCross > 0.5 && boxesOverlap(hoverBox, otherLayer.bbox, 12)) {
          neighbors.push({ chunks: otherLayer.workChunks, kCross });
          nearTerrain = true;
        }
      }

      if (!nearTerrain) {
        this.hoverIsCircleOnly = true;
        this.hoverLoops = [];
        return;
      }
      this.hoverIsCircleOnly = false;

      const { profile, amp: rockAmp } = this._getNoiseConfigForLayer(layer);
      const attenRange = Math.max(16, rockAmp * 2.1);

      const minGx = Math.floor((footX - reach) / CELL);
      const maxGx = Math.ceil((footX + reach) / CELL);
      const minGy = Math.floor((footY - reach) / CELL);
      const maxGy = Math.ceil((footY + reach) / CELL);
      const bw = maxGx - minGx + 1;
      const bh = maxGy - minGy + 1;

      if (bw * bh > this._hoverScratch.length) {
        this._hoverScratch = new Float32Array(bw * bh);
      }
      const field = this._hoverScratch;

      for (let gy = minGy; gy <= maxGy; gy++) {
        const py = gy * CELL;
        const cy = floorDiv(gy, CHUNK_CELLS);
        const ly = gy - cy * CHUNK_CELLS;
        const isEdgeY = gy === minGy || gy === maxGy;
        const row = (gy - minGy) * bw;

        for (let gx = minGx; gx <= maxGx; gx++) {
          const idx = row + (gx - minGx);
          if (isEdgeY || gx === minGx || gx === maxGx) {
            field[idx] = 12;
            continue;
          }
          const px = gx * CELL;
          const cx = floorDiv(gx, CHUNK_CELLS);
          const lx = gx - cx * CHUNK_CELLS;
          const ck = chunkKey(cx, cy);
          const cIdx = ly * CHUNK_CELLS + lx;

          const wArr = layer.workChunks.get(ck);
          const baseD = wArr ? wArr[cIdx] : MAX_DIST;
          const hd = Math.hypot(px - footX, py - footY) - radius;
          let merged = smin(baseD, hd, pullK);

          for (let n = 0; n < neighbors.length; n++) {
            const nbArr = neighbors[n].chunks.get(ck);
            if (!nbArr) continue;
            const dOther = nbArr[cIdx];
            const kC = neighbors[n].kCross;
            const diff = merged > dOther ? merged - dOther : dOther - merged;
            if (diff < kC) {
              const hh = (kC - diff) / kC;
              merged -= hh * hh * kC * 0.25;
            }
          }

          if (profile && rockAmp > 0.01) {
            const nArr = this._getNoiseChunk(profile, cx, cy);
            const atten = merged > 0 ? Math.max(0, 1 - merged / attenRange) : 1;
            field[idx] = merged + nArr[cIdx] * rockAmp * atten;
          } else {
            field[idx] = merged;
          }
        }
      }

      // Fast local Marching Squares over bw x bh
      const nextEdge = new Map();
      const edgeX = new Map();
      const edgeY = new Map();
      const addSeg = (fid, fx, fy, tid) => {
        nextEdge.set(fid, tid);
        edgeX.set(fid, fx);
        edgeY.set(fid, fy);
      };
      const interp = (a, b) => {
        const d = a - b;
        if (Math.abs(d) < 1e-6) return 0.5;
        return Math.max(0.002, Math.min(0.998, a / d));
      };

      for (let ly = 0; ly < bh - 1; ly++) {
        const r0 = ly * bw;
        const r1 = r0 + bw;
        const y0 = (minGy + ly) * CELL;
        const y1 = y0 + CELL;
        for (let lx = 0; lx < bw - 1; lx++) {
          const v0 = field[r0 + lx];
          const v1 = field[r0 + lx + 1];
          const v2 = field[r1 + lx + 1];
          const v3 = field[r1 + lx];
          const mask = (v0 < 0 ? 8 : 0) | (v1 < 0 ? 4 : 0) | (v2 < 0 ? 2 : 0) | (v3 < 0 ? 1 : 0);
          if (mask === 0 || mask === 15) continue;

          const x0 = (minGx + lx) * CELL;
          const x1 = x0 + CELL;
          const topId = (r0 + lx) * 2;
          const leftId = topId + 1;
          const botId = (r1 + lx) * 2;
          const rightId = (r0 + lx + 1) * 2 + 1;

          let tx, ty, rx, ry, bx, by, lx0, ly0;
          const getTop = () => { tx = x0 + interp(v0, v1) * CELL; ty = y0; };
          const getRight = () => { rx = x1; ry = y0 + interp(v1, v2) * CELL; };
          const getBot = () => { bx = x0 + interp(v3, v2) * CELL; by = y1; };
          const getLeft = () => { lx0 = x0; ly0 = y0 + interp(v0, v3) * CELL; };

          switch (mask) {
            case 1: getLeft(); addSeg(leftId, lx0, ly0, botId); break;
            case 2: getBot(); addSeg(botId, bx, by, rightId); break;
            case 3: getLeft(); addSeg(leftId, lx0, ly0, rightId); break;
            case 4: getRight(); addSeg(rightId, rx, ry, topId); break;
            case 5: {
              const avg = (v0 + v1 + v2 + v3) * 0.25;
              getLeft(); getRight();
              if (avg < 0) { addSeg(leftId, lx0, ly0, topId); addSeg(rightId, rx, ry, botId); }
              else { addSeg(leftId, lx0, ly0, botId); addSeg(rightId, rx, ry, topId); }
              break;
            }
            case 6: getBot(); addSeg(botId, bx, by, topId); break;
            case 7: getLeft(); addSeg(leftId, lx0, ly0, topId); break;
            case 8: getTop(); addSeg(topId, tx, ty, leftId); break;
            case 9: getTop(); addSeg(topId, tx, ty, botId); break;
            case 10: {
              const avg = (v0 + v1 + v2 + v3) * 0.25;
              getTop(); getBot();
              if (avg < 0) { addSeg(topId, tx, ty, rightId); addSeg(botId, bx, by, leftId); }
              else { addSeg(topId, tx, ty, leftId); addSeg(botId, bx, by, rightId); }
              break;
            }
            case 11: getTop(); addSeg(topId, tx, ty, rightId); break;
            case 12: getRight(); addSeg(rightId, rx, ry, leftId); break;
            case 13: getRight(); addSeg(rightId, rx, ry, botId); break;
            case 14: getBot(); addSeg(botId, bx, by, leftId); break;
          }
        }
      }

      const visited = new Set();
      const loops = [];
      for (const startId of nextEdge.keys()) {
        if (visited.has(startId)) continue;
        const pts = [];
        let curr = startId;
        let guard = 0;
        while (curr !== undefined && !visited.has(curr) && guard < 10000) {
          visited.add(curr);
          pts.push({ x: edgeX.get(curr), y: edgeY.get(curr) });
          curr = nextEdge.get(curr);
          guard++;
        }
        if (pts.length >= 4 && curr === startId) loops.push(pts);
      }
      if (layer.smoothIterations > 0) {
        const iters = Math.min(2, layer.smoothIterations);
        for (let i = 0; i < loops.length; i++) this._taubinSmooth(loops[i], iters);
      }
      this.hoverLoops = loops;
    }

    // -------------------------------------------------------------------------
    // Fast Quarter-Res Blurred Shadow + Batched 3D Sliced Elevation Renderer
    // -------------------------------------------------------------------------
    _getPattern(ctx, styleKey, useTextures) {
      const key = `${styleKey}_${useTextures ? 1 : 0}`;
      if (!this.patternCache.has(key)) {
        const tile = global.TerrainVoronoi.getPatternTile(styleKey, useTextures);
        this.patternCache.set(key, ctx.createPattern(tile, 'repeat'));
      }
      return this.patternCache.get(key);
    }

    /**
     * Blurs on a tiny 0.25x offscreen canvas (~64x fewer pixels than blurring main canvas!)
     * and composites cleanly with zero ctx.filter overhead on the main viewport!
     */
    _renderShadowPass(ctx, viewW, viewH, camera, pathsWithY, offsetX, offsetY, blurBase, opacity, clipPath, clipY) {
      if (pathsWithY.length === 0 || opacity <= 0.005) return;

      const scale = 0.2;
      const sw = Math.max(1, Math.ceil(viewW * scale));
      const sh = Math.max(1, Math.ceil(viewH * scale));
      if (this.shadowRawCanvas.width !== sw || this.shadowRawCanvas.height !== sh) {
        this.shadowRawCanvas.width = sw;
        this.shadowRawCanvas.height = sh;
        this.shadowBlurCanvas.width = sw;
        this.shadowBlurCanvas.height = sh;
      }

      const { ySquash } = this.getViewMetrics();
      const zy = camera.zoom * ySquash;
      const rctx = this.shadowRawCtx;
      rctx.setTransform(1, 0, 0, 1, 0, 0);
      rctx.clearRect(0, 0, sw, sh);
      rctx.save();
      rctx.scale(scale, scale);
      rctx.translate(camera.x, camera.y);
      rctx.scale(camera.zoom, zy);
      rctx.fillStyle = '#000000';
      for (let i = 0; i < pathsWithY.length; i++) {
        const item = pathsWithY[i];
        rctx.save();
        rctx.translate(0, item.yShift);
        rctx.fill(item.path, 'evenodd');
        rctx.restore();
      }
      rctx.restore();

      // Blur on the tiny quarter-res canvas (blazingly fast!)
      const bctx = this.shadowBlurCtx;
      const smallBlur = Math.max(0.6, Math.min(5.0, blurBase * camera.zoom * scale));
      bctx.setTransform(1, 0, 0, 1, 0, 0);
      bctx.clearRect(0, 0, sw, sh);
      bctx.save();
      if ('filter' in bctx) {
        bctx.filter = `blur(${smallBlur.toFixed(1)}px)`;
        bctx.drawImage(this.shadowRawCanvas, 0, 0);
      } else {
        bctx.shadowColor = '#000000';
        bctx.shadowBlur = smallBlur * 2;
        bctx.shadowOffsetY = 10000;
        bctx.drawImage(this.shadowRawCanvas, 0, -10000);
      }
      bctx.restore();

      // Composite onto main canvas with ZERO main-canvas filter!
      ctx.save();
      if (clipPath) {
        ctx.save();
        ctx.translate(camera.x, camera.y);
        ctx.scale(camera.zoom, zy);
        ctx.translate(0, clipY);
        ctx.clip(clipPath, 'evenodd');
        const tr = ctx.getTransform();
        ctx.setTransform(tr.a / camera.zoom, 0, 0, tr.d / zy, 0, 0);
      }

      ctx.globalAlpha = opacity;
      ctx.drawImage(this.shadowBlurCanvas, offsetX * camera.zoom, offsetY * zy, viewW, viewH);

      if (clipPath) ctx.restore();
      ctx.restore();
    }

    render(ctx, viewW, viewH, camera, uiState = {}) {
      const order = global.TerrainVoronoi.LAYER_ORDER;
      const outlineW = this.params.outlineWidth;
      const shadowAlpha = this.params.shadowOpacity;
      const { ySquash } = this.getViewMetrics();
      const zy = camera.zoom * ySquash;

      // Visible world viewport bounds (for frustum culling offscreen cliffs & infinite dirt streaming!)
      const viewPad = 80 / Math.max(0.1, camera.zoom);
      const viewPadY = 120 / Math.max(0.1, zy);
      const visBox = {
        minX: -camera.x / camera.zoom - viewPad,
        maxX: (viewW - camera.x) / camera.zoom + viewPad,
        minY: -camera.y / zy - viewPadY,
        maxY: (viewH - camera.y) / zy + viewPadY + 80,
      };

      if (this.infiniteDirtMode) {
        this._ensureInfiniteDirtChunks(visBox);
      }

      this.ensureGeometry();

      // 1. Background
      ctx.save();
      if (this.params.waterGround) {
        // World-locked animated drifting water-blob ocean (ported from Infinite Dirt World!)
        const wCanvas = this._updateWaterBlobTile(performance.now() * 0.001);
        const wPat = ctx.createPattern(wCanvas, 'repeat');
        ctx.fillStyle = '#186896';
        ctx.fillRect(0, 0, viewW, viewH);
        if (wPat) {
          ctx.save();
          ctx.translate(camera.x, camera.y);
          ctx.scale(camera.zoom * 2.0, zy * 2.0);
          ctx.fillStyle = wPat;
          const vx = -camera.x / (camera.zoom * 2.0);
          const vy = -camera.y / (zy * 2.0);
          ctx.fillRect(vx - 10, vy - 10, viewW / (camera.zoom * 2.0) + 20, viewH / (zy * 2.0) + 20);
          ctx.restore();
        }
        // Soft turquoise shoreline foam halo hugging all sculpted islands!
        ctx.save();
        ctx.translate(camera.x, camera.y);
        ctx.scale(camera.zoom, zy);
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        for (let i = 0; i < order.length; i++) {
          const lay = this.layers[order[i]];
          if (!lay.topPath || !boxesOverlap(lay.bbox, visBox, 40)) continue;
          ctx.strokeStyle = 'rgba(130, 232, 248, 0.34)';
          ctx.lineWidth = 14;
          ctx.stroke(lay.topPath);
          ctx.strokeStyle = 'rgba(225, 248, 255, 0.62)';
          ctx.lineWidth = 5;
          ctx.stroke(lay.topPath);
        }
        ctx.restore();
      } else if (this.params.mesaGround) {
        const mesaPat = this._getPattern(ctx, 'mesa', this.params.useTextures);
        ctx.fillStyle = '#cda97e';
        ctx.fillRect(0, 0, viewW, viewH);
        if (mesaPat) {
          ctx.save();
          ctx.translate(camera.x, camera.y);
          ctx.scale(camera.zoom, zy);
          const vx = -camera.x / camera.zoom;
          const vy = -camera.y / zy;
          ctx.fillStyle = mesaPat;
          ctx.fillRect(vx - 10, vy - 10, viewW / camera.zoom + 20, viewH / zy + 20);
          ctx.restore();
        }
      } else if (this.infiniteDirtMode) {
        ctx.fillStyle = '#efe7dc';
        ctx.fillRect(0, 0, viewW, viewH);
      } else {
        ctx.fillStyle = this.params.bgColor || '#ffffff';
        ctx.fillRect(0, 0, viewW, viewH);
      }

      if (this.params.showGrid) {
        this._renderGrid(ctx, viewW, viewH, camera, 'rgba(20, 24, 32, 0.07)');
      }

      // 2. Ground drop shadow (z = 0) — only elevated tiers (h > 0.2) cast shadows onto the floor!
      if (shadowAlpha > 0.005) {
        const groundShadows = [];
        for (let i = 0; i < order.length; i++) {
          const ly = this.layers[order[i]];
          if (ly.topPath && this.getLayerHeight(order[i]) > 0.2 && boxesOverlap(ly.bbox, visBox, 40)) {
            groundShadows.push({ path: ly.topPath, yShift: 0 });
          }
        }
        this._renderShadowPass(ctx, viewW, viewH, camera, groundShadows, 4.5, 5.5, 5.5, shadowAlpha, null, 0);
      }

      // 3. True 3D Sliced Elevation Bands (batched clipping + bbox overlap culling!)
      let prevHeight = 0;
      let prevPath = null;
      let prevBbox = null;

      for (let b = 0; b < order.length; b++) {
        const currKey = order[b];
        const currLayer = this.layers[currKey];
        const currHeight = this.getLayerHeight(currKey);
        const dz = currHeight - prevHeight;

        const upperLayers = [];
        for (let i = b; i < order.length; i++) {
          const ly = this.layers[order[i]];
          if (ly.topPath && boxesOverlap(ly.bbox, visBox, 50)) {
            upperLayers.push({ layer: ly, key: order[i], h: this.getLayerHeight(order[i]) });
          }
        }

        if (upperLayers.length > 0) {
          // 3a. Tier Contact Shadow — ONLY run if an upper layer actually overlaps prevLayer's bbox!
          if (b > 0 && prevPath && prevBbox && shadowAlpha > 0.005) {
            const overlappingUpper = [];
            for (let u = 0; u < upperLayers.length; u++) {
              if (boxesOverlap(upperLayers[u].layer.bbox, prevBbox, 20)) {
                overlappingUpper.push({ path: upperLayers[u].layer.topPath, yShift: -prevHeight });
              }
            }
            if (overlappingUpper.length > 0) {
              this._renderShadowPass(
                ctx,
                viewW,
                viewH,
                camera,
                overlappingUpper,
                4.0,
                5.0,
                4.2,
                Math.min(0.42, shadowAlpha * 1.28),
                prevPath,
                -prevHeight
              );
            }
          }

          // 3b. Draw vertical cliff slices [y - currHeight .. y - prevHeight]
          if (Math.abs(dz) > 0.1) {
            ctx.save();
            ctx.translate(camera.x, camera.y);
            ctx.scale(camera.zoom, zy);
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';

            const sliceChains = [];
            for (let u = 0; u < upperLayers.length; u++) {
              const ul = upperLayers[u];
              const chains = ul.layer.cliffChains;
              for (let c = 0; c < chains.length; c++) {
                const ch = chains[c];
                // Frustum cull offscreen cliff chains
                if (ch.maxX < visBox.minX || ch.minX > visBox.maxX || ch.maxY < visBox.minY || ch.minY > visBox.maxY) {
                  continue;
                }
                sliceChains.push({ ch, styleKey: ul.key, fullH: ul.h });
              }
            }
            if (upperLayers.length > 1) {
              // Deterministic Y-sort with elevation-tier tiebreaker (eliminates cliff z-fighting!)
              sliceChains.sort((a, b2) => {
                const dy = a.ch.sortY - b2.ch.sortY;
                return Math.abs(dy) > 1.5 ? dy : a.fullH - b2.fullH;
              });
            }

            const overlapBot = prevHeight > 0.2 ? 0.65 : 0;
            const topYShift = -currHeight;
            const botYShift = -prevHeight + overlapBot;
            const contactOutlines = [];
            const isGroundBase = prevHeight <= 0.2;

            for (let c = 0; c < sliceChains.length; c++) {
              const sc = sliceChains[c];
              const style = global.TerrainVoronoi.STYLES[sc.styleKey];
              const pts = sc.ch.pts;
              const len = pts.length;

              ctx.beginPath();
              ctx.moveTo(pts[0].x, pts[0].y + topYShift);
              for (let j = 1; j < len; j++) ctx.lineTo(pts[j].x, pts[j].y + topYShift);
              for (let j = len - 1; j >= 0; j--) ctx.lineTo(pts[j].x, pts[j].y + botYShift);
              ctx.closePath();

              const midZ = (prevHeight + currHeight) * 0.5;
              // Directional top-left sunlight shading per cliff chain (ported from Infinite Dirt World!)
              const cdx = pts[len - 1].x - pts[0].x;
              const cdy = pts[len - 1].y - pts[0].y;
              const clen = Math.hypot(cdx, cdy) || 1;
              const cnx = -cdy / clen;
              const cny = cdx / clen;
              const sunDot = cnx * -0.72 + cny * -0.69;
              const sunMult = 0.84 + 0.28 * ((sunDot + 1) * 0.5);

              if (sc.styleKey === 'cookie' && this.params.useTextures) {
                let edgePat = this.patternCache.get('cookie_edge');
                if (!edgePat && global.TerrainVoronoi.getCookieEdgeTile) {
                  edgePat = ctx.createPattern(global.TerrainVoronoi.getCookieEdgeTile(), 'repeat');
                  if (edgePat) this.patternCache.set('cookie_edge', edgePat);
                }
                ctx.fillStyle = edgePat || style.wallColor;
                ctx.fill();
                // Warm toasted shadow tint on the vertical cookie side so it reads as a 3D baked crust wall
                ctx.fillStyle = midZ < sc.fullH * 0.48 ? 'rgba(92, 46, 12, 0.34)' : 'rgba(116, 60, 18, 0.22)';
                ctx.fill();
              } else {
                const rawWall = midZ < sc.fullH * 0.48 ? style.wallBottomColor : style.wallColor;
                ctx.fillStyle = this._shadeHexColor(rawWall, sunMult);
                ctx.fill();

                // Biome-specific cliff wall details (ported from Infinite Dirt World!)
                if (dz >= 5 && sc.styleKey === currKey) {
                  if (sc.styleKey === 'basalt') {
                    // Hexagonal volcanic basalt vertical column fractures
                    ctx.save();
                    ctx.clip();
                    const stepX = 11;
                    const xMin = Math.min(pts[0].x, pts[len - 1].x);
                    const xMax = Math.max(pts[0].x, pts[len - 1].x);
                    ctx.beginPath();
                    for (let cxw = Math.ceil(xMin / stepX) * stepX; cxw < xMax; cxw += stepX) {
                      ctx.moveTo(cxw, sc.ch.minY + topYShift);
                      ctx.lineTo(cxw, sc.ch.maxY + botYShift);
                    }
                    ctx.strokeStyle = 'rgba(4, 6, 12, 0.36)';
                    ctx.lineWidth = 1.0;
                    ctx.stroke();
                    ctx.restore();
                  } else if (sc.styleKey === 'stone') {
                    // Mid-cliff rock ledge shadow
                    const midS = topYShift + dz * 0.50;
                    ctx.beginPath();
                    ctx.moveTo(pts[0].x, pts[0].y + midS);
                    for (let j = 1; j < len; j++) ctx.lineTo(pts[j].x, pts[j].y + midS);
                    for (let j = len - 1; j >= 0; j--) ctx.lineTo(pts[j].x, pts[j].y + midS + 2.0);
                    ctx.closePath();
                    ctx.fillStyle = 'rgba(14, 16, 22, 0.16)';
                    ctx.fill();
                  } else if (sc.styleKey === 'mesa') {
                    // Second terracotta sandstone strata band
                    const ms0 = topYShift + dz * 0.66;
                    const ms1 = topYShift + dz * 0.82;
                    ctx.beginPath();
                    ctx.moveTo(pts[0].x, pts[0].y + ms0);
                    for (let j = 1; j < len; j++) ctx.lineTo(pts[j].x, pts[j].y + ms0);
                    for (let j = len - 1; j >= 0; j--) ctx.lineTo(pts[j].x, pts[j].y + ms1);
                    ctx.closePath();
                    ctx.fillStyle = 'rgba(74, 26, 14, 0.24)';
                    ctx.fill();
                  } else if (sc.styleKey === 'moss') {
                    // Rich earthy topsoil bank right below the green grassy lip
                    const lipEnd = topYShift + Math.min(3.8, dz * 0.65);
                    ctx.beginPath();
                    ctx.moveTo(pts[0].x, pts[0].y + lipEnd);
                    for (let j = 1; j < len; j++) ctx.lineTo(pts[j].x, pts[j].y + lipEnd);
                    for (let j = len - 1; j >= 0; j--) ctx.lineTo(pts[j].x, pts[j].y + botYShift);
                    ctx.closePath();
                    ctx.fillStyle = 'rgba(72, 46, 26, 0.34)';
                    ctx.fill();
                  } else if (sc.styleKey === 'glacier') {
                    // Soft glacial-blue shadow band along base of ice cliff
                    const gs0 = topYShift + dz * 0.64;
                    ctx.beginPath();
                    ctx.moveTo(pts[0].x, pts[0].y + gs0);
                    for (let j = 1; j < len; j++) ctx.lineTo(pts[j].x, pts[j].y + gs0);
                    for (let j = len - 1; j >= 0; j--) ctx.lineTo(pts[j].x, pts[j].y + botYShift);
                    ctx.closePath();
                    ctx.fillStyle = 'rgba(62, 118, 168, 0.22)';
                    ctx.fill();
                  }
                }
              }

              if (style.wallLipColor && sc.styleKey === currKey && dz >= 3) {
                const lipH = Math.min(3.8, dz * 0.65);
                ctx.beginPath();
                ctx.moveTo(pts[0].x, pts[0].y + topYShift);
                for (let j = 1; j < len; j++) ctx.lineTo(pts[j].x, pts[j].y + topYShift);
                for (let j = len - 1; j >= 0; j--) ctx.lineTo(pts[j].x, pts[j].y + topYShift + lipH);
                ctx.closePath();
                ctx.fillStyle = style.wallLipColor;
                ctx.fill();
              }

              if (style.wallStripeColor && sc.styleKey === currKey && dz >= 4) {
                const s0 = topYShift + dz * 0.30;
                const s1 = topYShift + dz * 0.56;
                ctx.beginPath();
                ctx.moveTo(pts[0].x, pts[0].y + s0);
                for (let j = 1; j < len; j++) ctx.lineTo(pts[j].x, pts[j].y + s0);
                for (let j = len - 1; j >= 0; j--) ctx.lineTo(pts[j].x, pts[j].y + s1);
                ctx.closePath();
                ctx.fillStyle = style.wallStripeColor;
                ctx.fill();
              }

              if (outlineW > 0.05) {
                if (sc.ch.drawRightEdge || sc.ch.drawLeftEdge) {
                  ctx.beginPath();
                  if (sc.ch.drawRightEdge) {
                    ctx.moveTo(pts[0].x, pts[0].y + topYShift);
                    ctx.lineTo(pts[0].x, pts[0].y - prevHeight);
                  }
                  if (sc.ch.drawLeftEdge) {
                    ctx.moveTo(pts[len - 1].x, pts[len - 1].y + topYShift);
                    ctx.lineTo(pts[len - 1].x, pts[len - 1].y - prevHeight);
                  }
                  ctx.strokeStyle = style.outlineColor;
                  ctx.lineWidth = outlineW;
                  ctx.stroke();
                }

                if (isGroundBase) {
                  ctx.beginPath();
                  ctx.moveTo(pts[0].x, pts[0].y);
                  for (let j = 1; j < len; j++) ctx.lineTo(pts[j].x, pts[j].y);
                  ctx.strokeStyle = style.outlineColor;
                  ctx.lineWidth = outlineW;
                  ctx.stroke();
                } else if (prevPath && prevBbox && boxesOverlap(sc.ch, prevBbox, 6)) {
                  contactOutlines.push({ pts, color: style.outlineColor });
                }
              }
            }

            // BATCHED single ctx.clip(prevPath) for ALL elevated contact outlines in this band!
            if (contactOutlines.length > 0 && prevPath) {
              ctx.save();
              ctx.translate(0, -prevHeight);
              ctx.clip(prevPath, 'evenodd');
              ctx.lineWidth = outlineW * 0.95;
              for (let i = 0; i < contactOutlines.length; i++) {
                const co = contactOutlines[i];
                const pts = co.pts;
                ctx.beginPath();
                ctx.moveTo(pts[0].x, pts[0].y);
                for (let j = 1; j < pts.length; j++) ctx.lineTo(pts[j].x, pts[j].y);
                ctx.strokeStyle = co.color;
                ctx.stroke();
              }
              ctx.restore();
            }

            ctx.restore();
          }
        }

        // 3c. Draw this tier's Top Face at y - currHeight
        if (currLayer.topPath && boxesOverlap(currLayer.bbox, visBox, 50)) {
          const style = global.TerrainVoronoi.STYLES[currKey];
          const pattern = this._getPattern(ctx, currKey, this.params.useTextures);

          ctx.save();
          ctx.translate(camera.x, camera.y);
          ctx.scale(camera.zoom, zy);
          ctx.translate(0, -currHeight);

          ctx.save();
          ctx.fillStyle = pattern || style.baseColor;
          ctx.fill(currLayer.topPath, 'evenodd');

          // Cookie baked golden-brown crust rim sampled from the outer edge of cookie.png!
          if (currKey === 'cookie' && this.params.useTextures) {
            ctx.save();
            ctx.clip(currLayer.topPath, 'evenodd');
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            let edgePat = this.patternCache.get('cookie_edge');
            if (!edgePat && global.TerrainVoronoi.getCookieEdgeTile) {
              edgePat = ctx.createPattern(global.TerrainVoronoi.getCookieEdgeTile(), 'repeat');
              if (edgePat) this.patternCache.set('cookie_edge', edgePat);
            }
            if (edgePat) {
              ctx.globalAlpha = 0.62;
              ctx.strokeStyle = edgePat;
              ctx.lineWidth = 28;
              ctx.stroke(currLayer.topPath);
              ctx.globalAlpha = 0.94;
              ctx.lineWidth = 15;
              ctx.stroke(currLayer.topPath);
            }
            ctx.globalAlpha = 1;
            ctx.strokeStyle = 'rgba(138, 72, 22, 0.38)';
            ctx.lineWidth = 6.5;
            ctx.stroke(currLayer.topPath);
            ctx.restore();
          }

          // Silky-smooth 3D rolling hill shading clipped cleanly inside the top face
          if (currLayer.hillShadingChunks && currLayer.hillShadingChunks.size > 0) {
            ctx.save();
            ctx.clip(currLayer.topPath, 'evenodd');
            ctx.imageSmoothingEnabled = true;
            if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
            for (const [hck, hCanvas] of currLayer.hillShadingChunks.entries()) {
              const [hcx, hcy] = parseChunkKey(hck);
              const bx = hcx * CHUNK_WORLD;
              const by = hcy * CHUNK_WORLD;
              if (bx + CHUNK_WORLD < visBox.minX || bx > visBox.maxX || by + CHUNK_WORLD < visBox.minY || by > visBox.maxY) {
                continue;
              }
              ctx.drawImage(hCanvas, bx, by, CHUNK_WORLD, CHUNK_WORLD);
            }
            ctx.restore();
          }

          if (style.highlightColor) {
            ctx.clip(currLayer.topPath, 'evenodd');
            ctx.translate(0, 1.3);
            ctx.strokeStyle = style.highlightColor;
            ctx.lineWidth = currKey === 'moss' ? 3.0 : 1.9;
            ctx.lineJoin = 'round';
            ctx.stroke(currLayer.topPath);
          }
          ctx.restore();

          if (outlineW > 0.05) {
            ctx.strokeStyle = style.outlineColor;
            ctx.lineWidth = currKey === 'ice' ? outlineW * 0.8 : currKey === 'moss' ? outlineW * 0.92 : outlineW;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            ctx.stroke(currLayer.topPath);
          }

          // 3c-ii. Draw Indented Negative Clumps (strictly MAX 2 layers down inside the plateau!)
          if (currLayer.sinkTiers) {
            for (let s = 0; s < currLayer.sinkTiers.length; s++) {
              const st = currLayer.sinkTiers[s];
              if (!st.topPath || !boxesOverlap(st.bbox, visBox, 50)) continue;
              const sinkDepth = (s === 0 ? 5.5 : 10.5) * Math.max(0.4, this.params.depthScale);

              ctx.save();
              ctx.clip(st.topPath, 'evenodd');
              // Recessed inner shadow cliff wall (north rim dropping down into the pit!)
              ctx.fillStyle = s === 0 ? style.wallColor : style.wallBottomColor;
              ctx.fill(st.topPath, 'evenodd');

              // Sunken floor shifted DOWN inside the clipped crater so the top inner cliff wall shows!
              ctx.save();
              ctx.translate(0, sinkDepth);
              ctx.fillStyle = pattern || style.baseColor;
              ctx.fill(st.topPath, 'evenodd');
              ctx.fillStyle = s === 0 ? 'rgba(14, 10, 6, 0.16)' : 'rgba(10, 8, 6, 0.28)';
              ctx.fill(st.topPath, 'evenodd');
              ctx.restore();
              ctx.restore();

              if (outlineW > 0.05) {
                ctx.strokeStyle = style.outlineColor;
                ctx.lineWidth = outlineW * 0.86;
                ctx.lineJoin = 'round';
                ctx.stroke(st.topPath);
              }
            }
          }
          ctx.restore();

          // 3d. Draw Real 3D Rising Hill Tiers / Grown Positive Clumps!
          const hasGrownClumps = currLayer.clumpChunks && currLayer.clumpChunks.size > 0;
          if (currKey !== 'ice' && ((currKey !== 'cookie' && Math.abs(this.params.hillAnomalies || 0) > 0.02 && !this.params.smoothHills) || hasGrownClumps)) {
            let baseH = currHeight;
            let parentPath = currLayer.topPath;
            for (let t = 0; t < currLayer.hillTiers.length; t++) {
              const ht = currLayer.hillTiers[t];
              const stepDz = this.getHillTierStep(currKey, t);
              if (!ht.topPath || Math.abs(stepDz) <= 0.3 || !boxesOverlap(ht.bbox, visBox, 50)) continue;

              const topH = baseH + stepDz;

              // Contact shadow onto the plateau below
              if (shadowAlpha > 0.005) {
                this._renderShadowPass(
                  ctx,
                  viewW,
                  viewH,
                  camera,
                  [{ path: ht.topPath, yShift: -baseH }],
                  3.2,
                  4.4,
                  3.8,
                  Math.min(0.38, shadowAlpha * 1.18),
                  parentPath,
                  -baseH
                );
              }

              // Rising 3D cliff wall [y - topH .. y - baseH]
              ctx.save();
              ctx.translate(camera.x, camera.y);
              ctx.scale(camera.zoom, zy);
              ctx.lineJoin = 'round';
              ctx.lineCap = 'round';

              const topYShift = -topH;
              const botYShift = -baseH + 0.55;
              const chains = ht.cliffChains;
              for (let c = 0; c < chains.length; c++) {
                const ch = chains[c];
                if (ch.maxX < visBox.minX || ch.minX > visBox.maxX || ch.maxY < visBox.minY || ch.minY > visBox.maxY) {
                  continue;
                }
                const pts = ch.pts;
                const len = pts.length;
                ctx.beginPath();
                ctx.moveTo(pts[0].x, pts[0].y + topYShift);
                for (let j = 1; j < len; j++) ctx.lineTo(pts[j].x, pts[j].y + topYShift);
                for (let j = len - 1; j >= 0; j--) ctx.lineTo(pts[j].x, pts[j].y + botYShift);
                ctx.closePath();
                ctx.fillStyle = t === 0 ? style.wallColor : style.wallBottomColor;
                ctx.fill();

                if (style.wallLipColor && stepDz >= 3) {
                  const lipH = Math.min(3.4, stepDz * 0.52);
                  ctx.beginPath();
                  ctx.moveTo(pts[0].x, pts[0].y + topYShift);
                  for (let j = 1; j < len; j++) ctx.lineTo(pts[j].x, pts[j].y + topYShift);
                  for (let j = len - 1; j >= 0; j--) ctx.lineTo(pts[j].x, pts[j].y + topYShift + lipH);
                  ctx.closePath();
                  ctx.fillStyle = style.wallLipColor;
                  ctx.fill();
                }

                if (outlineW > 0.05) {
                  ctx.strokeStyle = style.outlineColor;
                  ctx.lineWidth = outlineW * 0.88;
                  if (ch.drawRightEdge || ch.drawLeftEdge) {
                    ctx.beginPath();
                    if (ch.drawRightEdge) {
                      ctx.moveTo(pts[0].x, pts[0].y + topYShift);
                      ctx.lineTo(pts[0].x, pts[0].y - baseH);
                    }
                    if (ch.drawLeftEdge) {
                      ctx.moveTo(pts[len - 1].x, pts[len - 1].y + topYShift);
                      ctx.lineTo(pts[len - 1].x, pts[len - 1].y - baseH);
                    }
                    ctx.stroke();
                  }
                  ctx.beginPath();
                  ctx.moveTo(pts[0].x, pts[0].y - baseH);
                  for (let j = 1; j < len; j++) ctx.lineTo(pts[j].x, pts[j].y - baseH);
                  ctx.stroke();
                }
              }

              // Raised top face (gets progressively brighter/sunlit as it rises higher!)
              ctx.translate(0, -topH);
              ctx.save();
              ctx.fillStyle = pattern || style.baseColor;
              ctx.fill(ht.topPath, 'evenodd');
              ctx.fillStyle =
                t === 0
                  ? 'rgba(255, 250, 238, 0.06)'
                  : t === 1
                  ? 'rgba(255, 250, 238, 0.12)'
                  : 'rgba(255, 252, 240, 0.18)';
              ctx.fill(ht.topPath, 'evenodd');
              if (style.highlightColor) {
                ctx.clip(ht.topPath, 'evenodd');
                ctx.translate(0, 1.2);
                ctx.strokeStyle = style.highlightColor;
                ctx.lineWidth = 1.8;
                ctx.stroke(ht.topPath);
              }
              ctx.restore();

              if (outlineW > 0.05) {
                ctx.strokeStyle = style.outlineColor;
                ctx.lineWidth = outlineW * 0.9;
                ctx.stroke(ht.topPath);
              }
              ctx.restore();

              baseH = topH;
              parentPath = ht.topPath;
            }
          }
        }

        prevHeight = currHeight;
        prevPath = currLayer.topPath;
        prevBbox = currLayer.bbox;
      }

      // 4. World-Space Overlays
      ctx.translate(camera.x, camera.y);
      ctx.scale(camera.zoom, zy);

      if (uiState.showHoverPreview && this.hoverPreview) {
        const pStyle = global.TerrainVoronoi.STYLES[this.params.activeStyle];
        const ph = this.getLayerHeight(this.params.activeStyle);
        ctx.save();
        ctx.translate(0, -ph);
        ctx.beginPath();
        if (this.hoverIsCircleOnly) {
          ctx.arc(this.hoverPreview.x, this.hoverPreview.y, this.hoverPreview.r, 0, Math.PI * 2);
        } else {
          for (let i = 0; i < this.hoverLoops.length; i++) {
            const pts = this.hoverLoops[i];
            ctx.moveTo(pts[0].x, pts[0].y);
            for (let j = 1; j < pts.length; j++) ctx.lineTo(pts[j].x, pts[j].y);
            ctx.closePath();
          }
        }
        ctx.globalAlpha = 0.22;
        ctx.fillStyle = pStyle.baseColor;
        ctx.fill('evenodd');
        ctx.globalAlpha = 0.72;
        ctx.strokeStyle = pStyle.outlineColor;
        ctx.lineWidth = 1.5 / camera.zoom;
        ctx.setLineDash([5 / camera.zoom, 4 / camera.zoom]);
        ctx.stroke();
        ctx.restore();
      }

      if (uiState.wallDraft) {
        const wd = uiState.wallDraft;
        ctx.save();
        ctx.strokeStyle = 'rgba(59, 130, 246, 0.75)';
        ctx.lineWidth = 2 / camera.zoom;
        ctx.setLineDash([6 / camera.zoom, 5 / camera.zoom]);
        ctx.beginPath();
        ctx.moveTo(wd.x1, wd.y1);
        ctx.lineTo(wd.x2, wd.y2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#3b82f6';
        ctx.beginPath();
        ctx.arc(wd.x1, wd.y1, 4.5 / camera.zoom, 0, Math.PI * 2);
        ctx.arc(wd.x2, wd.y2, 4.5 / camera.zoom, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      if (this.params.showHandles && (uiState.tool === 'move' || uiState.selectedObjId || uiState.hoveredObjId)) {
        this._renderObjectHandles(ctx, camera, uiState);
      }

      ctx.restore();
    }

    _renderGrid(ctx, viewW, viewH, camera, color) {
      let spacing = 40 * camera.zoom;
      while (spacing < 18) spacing *= 2;
      while (spacing > 80) spacing *= 0.5;

      const offsetX = ((camera.x % spacing) + spacing) % spacing;
      const offsetY = ((camera.y % spacing) + spacing) % spacing;

      ctx.save();
      ctx.fillStyle = color;
      const dotR = Math.max(1, Math.min(1.8, camera.zoom * 1.25));
      for (let x = offsetX; x < viewW; x += spacing) {
        for (let y = offsetY; y < viewH; y += spacing) {
          ctx.fillRect(x - dotR * 0.5, y - dotR * 0.5, dotR, dotR);
        }
      }
      ctx.restore();
    }

    _renderObjectHandles(ctx, camera, uiState) {
      const invZ = 1 / camera.zoom;
      const showAll = uiState.tool === 'move';

      ctx.save();
      for (let i = 0; i < this.objects.length; i++) {
        const obj = this.objects[i];
        const isSelected = obj.id === uiState.selectedObjId;
        const isHovered = obj.id === uiState.hoveredObjId;
        if (!showAll && !isSelected && !isHovered) continue;

        const h = this.getLayerHeight(obj.styleKey);
        const accent = isSelected ? '#2563eb' : isHovered ? '#3b82f6' : 'rgba(255, 255, 255, 0.88)';
        const stroke = isSelected || isHovered ? '#ffffff' : 'rgba(20, 24, 32, 0.62)';

        if (obj.type === 'blob') {
          const vy = obj.y - h;
          if (isSelected || isHovered) {
            ctx.beginPath();
            ctx.arc(obj.x, vy, obj.r, 0, Math.PI * 2);
            ctx.strokeStyle = 'rgba(59, 130, 246, 0.45)';
            ctx.lineWidth = 1.5 * invZ;
            ctx.setLineDash([4 * invZ, 3 * invZ]);
            ctx.stroke();
            ctx.setLineDash([]);
          }
          ctx.beginPath();
          ctx.arc(obj.x, vy, (isSelected ? 5.5 : 4.2) * invZ, 0, Math.PI * 2);
          ctx.fillStyle = accent;
          ctx.fill();
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 1.5 * invZ;
          ctx.stroke();
        } else {
          const vy1 = obj.y1 - h;
          const vy2 = obj.y2 - h;
          ctx.beginPath();
          ctx.moveTo(obj.x1, vy1);
          ctx.lineTo(obj.x2, vy2);
          ctx.strokeStyle = isSelected
            ? 'rgba(37, 99, 235, 0.82)'
            : isHovered
            ? 'rgba(59, 130, 246, 0.65)'
            : 'rgba(255, 255, 255, 0.62)';
          ctx.lineWidth = (isSelected ? 2.2 : 1.5) * invZ;
          ctx.setLineDash([5 * invZ, 4 * invZ]);
          ctx.stroke();
          ctx.setLineDash([]);

          const rDot = (isSelected ? 5.5 : 4.3) * invZ;
          for (const [px, py] of [[obj.x1, vy1], [obj.x2, vy2]]) {
            ctx.beginPath();
            ctx.arc(px, py, rDot, 0, Math.PI * 2);
            ctx.fillStyle = accent;
            ctx.fill();
            ctx.strokeStyle = stroke;
            ctx.lineWidth = 1.5 * invZ;
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    // -------------------------------------------------------------------------
    // Starter Scenes
    // -------------------------------------------------------------------------
    loadScene(sceneName) {
      this.pushHistory();
      this.clearAll(false);
      this.params.mesaGround = false;

      if (sceneName === 'reference') this._buildReferenceScene();
      else if (sceneName === 'multi') this._buildMultiBiomeScene();
      else if (sceneName === 'metaballs') this._buildMetaballLabScene();
      else this._buildRandomMultiScene(Math.floor(Math.random() * 99999));

      this.markAllDirty(true);
    }

    _buildMultiBiomeScene() {
      this.addWall(-310, 115, 115, 115, 48, 'mesa', false);
      this.addBlob(-195, 185, 58, 'mesa', false);
      this.addBlob(20, 190, 48, 'mesa', false);

      this.addBlob(-215, 102, 64, 'moss', false);
      this.addBlob(-95, 112, 54, 'moss', false);
      this.addBlob(-335, -125, 56, 'moss', false);
      this.addBlob(-230, -95, 44, 'moss', false);

      this.bakePolyline(
        [
          { x: -330, y: -155, r: 16 }, { x: -260, y: -220, r: 17 },
          { x: -165, y: -190, r: 16 }, { x: -95, y: -230, r: 18 },
          { x: -25, y: -175, r: 16 }, { x: -95, y: -115, r: 16 },
          { x: -175, y: -145, r: 15 }, { x: -165, y: -40, r: 16 },
          { x: -75, y: -5, r: 17 }, { x: -120, y: 92, r: 19 },
        ],
        16, 38, 'add', 'stone'
      );
      this.addBlob(-18, 52, 24, 'stone', false);

      this.addWall(135, -165, 295, -110, 26, 'glacier', false);
      this.addBlob(195, -20, 52, 'glacier', false);
      this.addBlob(298, 2, 36, 'glacier', false);

      this.addBlob(165, -40, 24, 'basalt', false);
      this.bakePolyline(
        [
          { x: 185, y: 135, r: 36 }, { x: 285, y: 175, r: 42 }, { x: 365, y: 155, r: 30 },
        ],
        36, 42, 'add', 'basalt'
      );
      this.addBlob(-315, 165, 30, 'basalt', false);

      this.addBlob(76, -52, 24, 'matte', false);
      this.addBlob(96, 34, 20, 'matte', false);
    }

    _buildReferenceScene() {
      const ox = -640, oy = -410;
      this.bakePolyline(
        [
          { x: ox + 310, y: oy + 240, r: 42 }, { x: ox + 305, y: oy + 315, r: 52 },
          { x: ox + 282, y: oy + 405, r: 58 }, { x: ox + 245, y: oy + 505, r: 52 },
          { x: ox + 215, y: oy + 610, r: 48 }, { x: ox + 205, y: oy + 715, r: 52 },
          { x: ox + 245, y: oy + 815, r: 54 },
        ],
        50, 42, 'add', 'stone'
      );
      this.bakePolyline([{ x: ox + 318, y: oy + 432, r: 17 }, { x: ox + 362, y: oy + 412, r: 16 }], 16, 24, 'add', 'stone');
      this.bakePolyline([{ x: ox + 344, y: oy + 366, r: 23 }, { x: ox + 378, y: oy + 358, r: 24 }], 24, 16, 'carve', 'stone');
      this.bakePolyline(
        [
          { x: ox + 492, y: oy + 205, r: 15 }, { x: ox + 492, y: oy + 150, r: 16 },
          { x: ox + 538, y: oy + 115, r: 18 }, { x: ox + 602, y: oy + 140, r: 15 },
          { x: ox + 662, y: oy + 178, r: 15 }, { x: ox + 755, y: oy + 175, r: 15 },
          { x: ox + 845, y: oy + 138, r: 16 }, { x: ox + 905, y: oy + 135, r: 17 },
        ],
        15, 36, 'add', 'stone'
      );
      this.bakePolyline(
        [
          { x: ox + 648, y: oy + 188, r: 15 }, { x: ox + 685, y: oy + 248, r: 15 },
          { x: ox + 752, y: oy + 286, r: 16 }, { x: ox + 842, y: oy + 266, r: 16 },
          { x: ox + 932, y: oy + 266, r: 17 },
        ],
        15, 36, 'add', 'stone'
      );
      this.bakePolyline(
        [
          { x: ox + 412, y: oy + 652, r: 15 }, { x: ox + 528, y: oy + 608, r: 17 },
          { x: ox + 690, y: oy + 610, r: 17 }, { x: ox + 840, y: oy + 652, r: 16 },
          { x: ox + 1005, y: oy + 712, r: 17 },
        ],
        16, 36, 'add', 'stone'
      );
      this.bakePolyline(
        [
          { x: ox + 785, y: oy + 870, r: 18 }, { x: ox + 812, y: oy + 802, r: 18 },
          { x: ox + 895, y: oy + 782, r: 19 }, { x: ox + 985, y: oy + 808, r: 18 },
          { x: ox + 1020, y: oy + 872, r: 18 },
        ],
        18, 36, 'add', 'stone'
      );
      this.addWall(ox + 462, oy + 368, ox + 948, oy + 362, 17, 'stone', false);
      const pillars = [
        [ox + 938, oy + 190, 12], [ox + 994, oy + 190, 14], [ox + 1068, oy + 198, 12],
        [ox + 1020, oy + 378, 14], [ox + 534, oy + 448, 11], [ox + 455, oy + 492, 13],
        [ox + 510, oy + 506, 15], [ox + 498, oy + 542, 14], [ox + 662, oy + 482, 15],
        [ox + 580, oy + 546, 13], [ox + 872, oy + 478, 11], [ox + 412, oy + 575, 12],
        [ox + 332, oy + 588, 12],
      ];
      for (const [x, y, r] of pillars) this.addBlob(x, y, r, 'stone', false);
    }

    _buildMetaballLabScene() {
      this.addBlob(-220, -45, 56, 'stone', false);
      this.addBlob(-92, -45, 56, 'stone', false);
      this.addBlob(135, -95, 48, 'moss', false);
      this.addBlob(228, -52, 40, 'moss', false);
      this.addWall(-240, 145, 55, 145, 24, 'mesa', false);
      this.addBlob(145, 95, 52, 'glacier', false);
      this.addBlob(115, 72, 22, 'basalt', false);
      this.addBlob(-185, 140, 26, 'moss', false);
      this.addBlob(-315, -125, 26, 'basalt', false);
    }

    _buildRandomMultiScene(seed) {
      const rand = global.TerrainNoise.mulberry32(seed);
      const keys = global.TerrainVoronoi.LAYER_ORDER;
      for (let w = 0; w < 3; w++) {
        const styleKey = keys[Math.floor(rand() * keys.length)];
        const pts = [];
        let x = (rand() * 2 - 1) * 380, y = (rand() * 2 - 1) * 230, angle = rand() * Math.PI * 2;
        const steps = 4 + Math.floor(rand() * 3), baseR = 16 + rand() * 14;
        for (let s = 0; s < steps; s++) {
          pts.push({ x, y, r: baseR + (rand() - 0.5) * 6 });
          angle += (rand() - 0.5) * 0.9;
          const stepLen = 60 + rand() * 55;
          x += Math.cos(angle) * stepLen;
          y += Math.sin(angle) * stepLen;
        }
        this.bakePolyline(pts, baseR, 42, 'add', styleKey);
      }
      for (let i = 0; i < 3; i++) {
        const styleKey = keys[Math.floor(rand() * keys.length)];
        const x1 = (rand() * 2 - 1) * 360, y1 = (rand() * 2 - 1) * 210;
        const a = (rand() - 0.5) * 0.9, len = 130 + rand() * 160;
        this.addWall(x1, y1, x1 + Math.cos(a) * len, y1 + Math.sin(a) * len, 18 + rand() * 8, styleKey, false);
      }
      for (let i = 0; i < 9; i++) {
        const styleKey = keys[Math.floor(rand() * keys.length)];
        this.addBlob((rand() * 2 - 1) * 440, (rand() * 2 - 1) * 250, 16 + rand() * 22, styleKey, false);
      }
    }

    // -------------------------------------------------------------------------
    // Export Helpers
    // -------------------------------------------------------------------------
    exportPNG(viewW, viewH, camera) {
      const dpr = Math.min(2, window.devicePixelRatio || 2);
      const out = document.createElement('canvas');
      out.width = Math.round(viewW * dpr);
      out.height = Math.round(viewH * dpr);
      const ctx = out.getContext('2d');
      ctx.scale(dpr, dpr);

      const prevHandles = this.params.showHandles;
      this.params.showHandles = false;
      this.render(ctx, viewW, viewH, camera, { tool: 'pan', showHoverPreview: false });
      this.params.showHandles = prevHandles;

      return out.toDataURL('image/png');
    }

    exportSVG(viewW, viewH, camera) {
      this.ensureGeometry();
      const outlineW = this.params.outlineWidth;
      const vx = -camera.x / camera.zoom, vy = -camera.y / camera.zoom;
      const vw = viewW / camera.zoom, vh = viewH / camera.zoom;

      const defsParts = [];
      let bgFill = '#ffffff';
      if (this.params.mesaGround) {
        const mp = global.TerrainVoronoi.buildSvgPattern('mesa', this.params.useTextures);
        if (mp.defs) defsParts.push(mp.defs);
        bgFill = mp.fillAttr;
      }

      const tierGroups = [];
      const order = global.TerrainVoronoi.LAYER_ORDER;
      let prevH = 0;

      for (let b = 0; b < order.length; b++) {
        const key = order[b];
        const layer = this.layers[key];
        const currH = this.getLayerHeight(key);
        const dz = currH - prevH;
        const parts = [];

        if (dz > 0.1) {
          for (let i = b; i < order.length; i++) {
            const uKey = order[i];
            const uLayer = this.layers[uKey];
            if (!uLayer.cliffChains.length) continue;
            const uStyle = global.TerrainVoronoi.STYLES[uKey];
            const fullH = this.getLayerHeight(uKey);
            const fillCol = (prevH + currH) * 0.5 < fullH * 0.48 ? uStyle.wallBottomColor : uStyle.wallColor;
            for (const chain of uLayer.cliffChains) {
              const pts = chain.pts;
              let polyD = `M${pts[0].x.toFixed(1)},${(pts[0].y - currH).toFixed(1)}`;
              for (let j = 1; j < pts.length; j++) polyD += `L${pts[j].x.toFixed(1)},${(pts[j].y - currH).toFixed(1)}`;
              for (let j = pts.length - 1; j >= 0; j--) polyD += `L${pts[j].x.toFixed(1)},${(pts[j].y - prevH).toFixed(1)}`;
              polyD += 'Z';
              parts.push(`<path d="${polyD}" fill="${fillCol}"/>`);
            }
          }
        }

        if (layer.loops.length) {
          const style = global.TerrainVoronoi.STYLES[key];
          const pat = global.TerrainVoronoi.buildSvgPattern(key, this.params.useTextures);
          if (pat.defs && !(key === 'mesa' && this.params.mesaGround)) defsParts.push(pat.defs);
          const topD = layer.loops
            .map((pts) => {
              let s = `M${pts[0].x.toFixed(1)},${(pts[0].y - currH).toFixed(1)}`;
              for (let i = 1; i < pts.length; i++) s += `L${pts[i].x.toFixed(1)},${(pts[i].y - currH).toFixed(1)}`;
              return s + 'Z';
            })
            .join(' ');
          const sw = key === 'moss' ? outlineW * 0.92 : outlineW;
          parts.push(`<path d="${topD}" fill="${pat.fillAttr}" fill-rule="evenodd" stroke="${sw > 0.05 ? style.outlineColor : 'none'}" stroke-width="${sw.toFixed(2)}" stroke-linejoin="round" stroke-linecap="round"/>`);
        }

        if (parts.length) tierGroups.push(`<g id="band-${key}">\n    ${parts.join('\n    ')}\n  </g>`);
        prevH = currH;
      }

      return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx.toFixed(1)} ${vy.toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}" width="${Math.round(viewW)}" height="${Math.round(viewH)}">
  <defs>
    ${defsParts.join('\n    ')}
  </defs>
  <rect x="${vx.toFixed(1)}" y="${vy.toFixed(1)}" width="${vw.toFixed(1)}" height="${vh.toFixed(1)}" fill="${bgFill}"/>
  ${tierGroups.join('\n  ')}
</svg>`;
    }
  }

  global.TerrainEngine = TerrainEngine;
})(window);
