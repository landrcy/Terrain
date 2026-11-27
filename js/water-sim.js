/**
 * Unlimited 3D Colliding & Stacking Water Balls (Position-Based Dynamics + Metaball Liquid)
 *
 * Physics:
 * - Every water particle is a real 3D sphere of radius BALL_R (diameter 16 world px).
 * - Multi-iteration Position-Based Dynamics (PBD) hard 3D sphere-sphere collision guarantees
 *   balls CANNOT pass through each other — they collide, roll off each other, and physically
 *   stack layer-upon-layer in 3D inside basins until they crest and spill over walls!
 * - Gentle mid-range liquid cohesion pulls nearby balls into cohesive pools & streams.
 * - Dynamic auto-growing typed buffers (2048 -> 4096 -> 8192 -> ...) — NO particle limit!
 *
 * Rendering:
 * - Silky anti-aliased metaball alpha-threshold LUT smoothly connects nearby balls into liquid.
 * - Soft 3D glossy sphere highlight/shade pass gives stacked balls unmistakable 3D volume.
 * - Hysteresis-stabilized 3D elevation bands integrate cleanly with terrain cliffs (zero z-fighting).
 */
(function (global) {
  'use strict';

  const INITIAL_CAPACITY = 2048;
  const HASH_SIZE = 16384;
  const HASH_MASK = HASH_SIZE - 1;

  // True 3D Ball physical dimensions (world px)
  const BALL_R = 8.0;
  const MIN_DIST = BALL_R * 2.0;        // 16px center-to-center hard collision diameter
  const MIN_DIST_SQ = MIN_DIST * MIN_DIST;
  const COHESION_R = 25.0;              // Liquid bridge/attraction reach between nearby balls
  const COHESION_SQ = COHESION_R * COHESION_R;
  const CELL_SIZE = COHESION_R;         // Spatial hash cell size >= COHESION_R

  const GRAVITY = 380;                  // 3D downward gravity in Z (world px/s^2)
  const MAX_HORIZ_SPEED = 155;          // Calm liquid flow speed (prevents popcorn blasts!)
  const MAX_UP_SPEED = 42;              // Prevents overlapping balls from shooting upward
  const MAX_FALL_SPEED = 240;
  const MAX_NEIGHBORS = 28;

  // Matches LAYER_ORDER heights: Mesa 6, Grass 11, Matte 15, Stone 20, Glacier 28, Basalt 38
  const BAND_THRESHOLDS = [5.2, 10.2, 14.2, 19.0, 26.8, 36.5];
  const BAND_HYSTERESIS = 1.1;

  class WaterSim {
    constructor(engine) {
      this.engine = engine;
      this.count = 0;
      this.capacity = INITIAL_CAPACITY;
      this._allocBuffers(this.capacity);

      // Zero-allocation flat Int32Array spatial hash table
      this.hashHead = new Int32Array(HASH_SIZE);
      this.hashHead.fill(-1);
      this.touchedBuckets = new Int32Array(HASH_SIZE);
      this.touchedCount = 0;

      // Offscreen metaball canvas + sprites
      this.metaCanvas = document.createElement('canvas');
      this.metaCtx = this.metaCanvas.getContext('2d', { willReadFrequently: true });
      this.dropSprite = this._createDropSprite(48);
      this.sphereShadeSprite = this._createSphereShadeSprite(48);

      // Smooth anti-aliased water LUTs per elevation band (brighter sunlit aqua on higher stacks!)
      this.bandLUTs = [];
      for (let b = 0; b <= BAND_THRESHOLDS.length; b++) {
        this.bandLUTs.push(this._buildWaterLUT(b / BAND_THRESHOLDS.length));
      }
    }

    _allocBuffers(cap) {
      this.px = new Float32Array(cap);
      this.py = new Float32Array(cap);
      this.pz = new Float32Array(cap);     // Bottom of 3D ball in Z (0 = ground)
      this.oldX = new Float32Array(cap);
      this.oldY = new Float32Array(cap);
      this.oldZ = new Float32Array(cap);
      this.vx = new Float32Array(cap);
      this.vy = new Float32Array(cap);
      this.vz = new Float32Array(cap);
      this.visZ = new Float32Array(cap);   // Smooth visual elevation (eliminates jitter)
      this.band = new Uint8Array(cap);     // Hysteresis-stabilized render band (zero z-fighting)
      this.grounded = new Uint8Array(cap); // 1 if supported by floor or another ball below
      this.nextInCell = new Int32Array(cap);
    }

    _growBuffers() {
      const nextCap = this.capacity * 2;
      const growF32 = (oldArr) => { const n = new Float32Array(nextCap); n.set(oldArr); return n; };
      const growI32 = (oldArr) => { const n = new Int32Array(nextCap); n.set(oldArr); return n; };
      const growU8  = (oldArr) => { const n = new Uint8Array(nextCap); n.set(oldArr); return n; };

      this.px = growF32(this.px);
      this.py = growF32(this.py);
      this.pz = growF32(this.pz);
      this.oldX = growF32(this.oldX);
      this.oldY = growF32(this.oldY);
      this.oldZ = growF32(this.oldZ);
      this.vx = growF32(this.vx);
      this.vy = growF32(this.vy);
      this.vz = growF32(this.vz);
      this.visZ = growF32(this.visZ);
      this.band = growU8(this.band);
      this.grounded = growU8(this.grounded);
      this.nextInCell = growI32(this.nextInCell);
      this.capacity = nextCap;
    }

    _buildWaterLUT(elevFactor) {
      const lut = new Uint32Array(256);
      const pack = (r, g, b, a) =>
        ((Math.round(a) & 255) << 24) |
        ((Math.round(b) & 255) << 16) |
        ((Math.round(g) & 255) << 8) |
        (Math.round(r) & 255);
      const lerp = (a, b, t) => a + (b - a) * t;
      const smooth = (edge0, edge1, x) => {
        const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
        return t * t * (3 - 2 * t);
      };

      const lift = elevFactor * 26;
      const rimAlpha = elevFactor > 0.05 ? 185 : 225;

      for (let a = 0; a < 256; a++) {
        if (a < 82) {
          lut[a] = 0;
          continue;
        }
        if (a < 102) {
          const t = smooth(82, 102, a);
          lut[a] = pack(22 + lift * 0.8, 94 + lift * 0.9, 140 + lift * 0.7, t * rimAlpha);
        } else if (a < 118) {
          const t = smooth(102, 118, a);
          lut[a] = pack(
            lerp(22 + lift * 0.8, 198 + lift * 0.5, t),
            lerp(94 + lift * 0.9, 238 + lift * 0.3, t),
            lerp(140 + lift * 0.7, 254, t),
            lerp(rimAlpha, 224, t)
          );
        } else if (a < 142) {
          const t = smooth(118, 142, a);
          lut[a] = pack(
            lerp(198 + lift * 0.5, 54 + lift, t),
            lerp(238 + lift * 0.3, 170 + lift * 0.9, t),
            lerp(254, 230 + lift * 0.5, t),
            lerp(224, 214, t)
          );
        } else {
          const t = smooth(142, 232, a);
          lut[a] = pack(
            lerp(54 + lift, 30 + lift * 0.85, t),
            lerp(170 + lift * 0.9, 134 + lift * 0.8, t),
            lerp(230 + lift * 0.5, 206 + lift * 0.5, t),
            lerp(214, 232, t)
          );
        }
      }
      return lut;
    }

    _createDropSprite(size) {
      const c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      const g = c.getContext('2d');
      const half = size * 0.5;
      const grad = g.createRadialGradient(half, half, 0, half, half, half);
      grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.95)');
      grad.addColorStop(0.38, 'rgba(255, 255, 255, 0.65)');
      grad.addColorStop(0.70, 'rgba(255, 255, 255, 0.22)');
      grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, size, size);
      return c;
    }

    /**
     * Soft 3D glossy water-sphere lighting overlay (top-left specular orb highlight + subtle underside shade)
     */
    _createSphereShadeSprite(size) {
      const c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      const g = c.getContext('2d');
      const half = size * 0.5;
      const r = half * 0.88;

      // Subtle underside spherical depth shadow
      const shadeGrad = g.createRadialGradient(half * 0.78, half * 0.72, r * 0.15, half, half, r);
      shadeGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.0)');
      shadeGrad.addColorStop(0.62, 'rgba(14, 66, 108, 0.04)');
      shadeGrad.addColorStop(0.92, 'rgba(12, 56, 94, 0.24)');
      shadeGrad.addColorStop(1.0, 'rgba(12, 56, 94, 0.0)');
      g.fillStyle = shadeGrad;
      g.beginPath();
      g.arc(half, half, r, 0, Math.PI * 2);
      g.fill();

      // Glossy top-left 3D sphere specular highlight
      const specGrad = g.createRadialGradient(half * 0.72, half * 0.66, 0, half * 0.72, half * 0.66, r * 0.52);
      specGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.62)');
      specGrad.addColorStop(0.45, 'rgba(235, 250, 255, 0.24)');
      specGrad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
      g.fillStyle = specGrad;
      g.beginPath();
      g.arc(half * 0.72, half * 0.66, r * 0.52, 0, Math.PI * 2);
      g.fill();

      return c;
    }

    clear() {
      this.count = 0;
    }

    hasWater() {
      return this.count > 0;
    }

    _computeBandInitial(z) {
      for (let b = 0; b < BAND_THRESHOLDS.length; b++) {
        if (z < BAND_THRESHOLDS[b]) return b;
      }
      return BAND_THRESHOLDS.length;
    }

    _updateBandHysteresis(curBand, z) {
      let b = curBand;
      while (b < BAND_THRESHOLDS.length && z > BAND_THRESHOLDS[b] + BAND_HYSTERESIS) b++;
      while (b > 0 && z < BAND_THRESHOLDS[b - 1] - BAND_HYSTERESIS) b--;
      return b;
    }

    /**
     * Spawn 3D water balls at visual world coords (wx, wy) with NO particle limit!
     * Drops them right above existing terrain or existing water balls so they stack naturally!
     */
    pourAt(wx, wy, brushRadius, amount = 3) {
      const eng = this.engine;
      eng.ensureGeometry();

      const order = global.TerrainVoronoi.LAYER_ORDER;
      let surfaceZ = 0;
      let footY = wy;
      for (let i = order.length - 1; i >= 0; i--) {
        const key = order[i];
        const h = eng.getLayerHeight(key);
        if (eng.sampleLayerSDF(key, wx, wy + h) < 0) {
          surfaceZ = h;
          footY = wy + h;
          break;
        }
      }

      // Check ONLY settled/grounded water balls under cursor so new balls drop cleanly on top of the stack
      // (never climbing skyward on mid-air falling drops!)
      let topBallZ = surfaceZ;
      const checkR = Math.max(18, brushRadius * 0.65);
      const checkRSq = checkR * checkR;
      for (let i = 0; i < this.count; i++) {
        if (!this.grounded[i]) continue;
        const dx = this.px[i] - wx;
        const dy = (this.py[i] - this.visZ[i]) - wy;
        if (dx * dx + dy * dy <= checkRSq) {
          if (this.pz[i] + MIN_DIST * 0.75 > topBallZ) {
            topBallZ = this.pz[i] + MIN_DIST * 0.75;
          }
        }
      }
      if (topBallZ > surfaceZ) {
        surfaceZ = Math.min(topBallZ, surfaceZ + 52);
        footY = wy + surfaceZ;
      }

      const spread = Math.max(10, Math.min(brushRadius * 0.8, 52));
      const minSpawnGapSq = (MIN_DIST * 0.82) * (MIN_DIST * 0.82);

      for (let k = 0; k < amount; k++) {
        // Pick a non-overlapping spawn spot (up to 6 tries) so newly placed balls never pop apart!
        let bx = wx, by = footY, bz = surfaceZ + 1.5;
        let placedClean = false;

        for (let attempt = 0; attempt < 6; attempt++) {
          const angle = Math.random() * Math.PI * 2;
          const dist = Math.sqrt(Math.random()) * spread;
          const cx = wx + Math.cos(angle) * dist;
          const cy = footY + Math.sin(angle) * dist;
          let cz = surfaceZ + 1.5;

          let blocked = false;
          for (let i = Math.max(0, this.count - 120); i < this.count; i++) {
            const dx = cx - this.px[i];
            const dy = cy - this.py[i];
            const dz = cz - this.pz[i];
            if (dx * dx + dy * dy + dz * dz < minSpawnGapSq) {
              // Stack gently on top if directly overlapping an existing ball
              cz = Math.max(cz, this.pz[i] + MIN_DIST * 0.96);
              if (cz > surfaceZ + 44) {
                blocked = true;
                break;
              }
            }
          }
          if (!blocked) {
            bx = cx; by = cy; bz = cz;
            placedClean = true;
            break;
          }
        }
        if (!placedClean) continue;

        if (this.count >= this.capacity) this._growBuffers();
        const idx = this.count++;

        this.px[idx] = bx;
        this.py[idx] = by;
        this.pz[idx] = bz;
        this.oldX[idx] = bx;
        this.oldY[idx] = by;
        this.oldZ[idx] = bz;
        this.vx[idx] = (Math.random() - 0.5) * 10;
        this.vy[idx] = (Math.random() - 0.5) * 10;
        this.vz[idx] = -8;
        this.visZ[idx] = bz;
        this.band[idx] = this._computeBandInitial(bz);
        this.grounded[idx] = 0;
      }
    }

    drainAt(wx, wy, radius) {
      if (this.count === 0) return false;
      const rSq = (radius + 10) * (radius + 10);
      let removed = false;
      let i = 0;
      while (i < this.count) {
        const dx = this.px[i] - wx;
        const dy = (this.py[i] - this.visZ[i]) - wy;
        if (dx * dx + dy * dy <= rSq) {
          const last = --this.count;
          if (i < last) {
            this.px[i] = this.px[last];
            this.py[i] = this.py[last];
            this.pz[i] = this.pz[last];
            this.oldX[i] = this.oldX[last];
            this.oldY[i] = this.oldY[last];
            this.oldZ[i] = this.oldZ[last];
            this.vx[i] = this.vx[last];
            this.vy[i] = this.vy[last];
            this.vz[i] = this.vz[last];
            this.visZ[i] = this.visZ[last];
            this.band[i] = this.band[last];
            this.grounded[i] = this.grounded[last];
          }
          removed = true;
        } else {
          i++;
        }
      }
      return removed;
    }

    _bucketHash(cx, cy) {
      return (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663)) & HASH_MASK;
    }

    _rebuildSpatialHash() {
      const n = this.count;
      const px = this.px, py = this.py;
      const hashHead = this.hashHead;
      const next = this.nextInCell;
      const touched = this.touchedBuckets;

      for (let t = 0; t < this.touchedCount; t++) {
        hashHead[touched[t]] = -1;
      }
      this.touchedCount = 0;

      for (let i = 0; i < n; i++) {
        const cx = Math.floor(px[i] / CELL_SIZE);
        const cy = Math.floor(py[i] / CELL_SIZE);
        const b = this._bucketHash(cx, cy);
        const oldHead = hashHead[b];
        if (oldHead === -1) touched[this.touchedCount++] = b;
        next[i] = oldHead;
        hashHead[b] = i;
      }
    }

    /**
     * Position-Based 3D Sphere Collision + Stacking + Terrain Wall Solver
     */
    step(dt) {
      const n = this.count;
      if (n === 0) return;

      const clampedDt = Math.min(dt, 0.025);
      const px = this.px, py = this.py, pz = this.pz;
      const oldX = this.oldX, oldY = this.oldY, oldZ = this.oldZ;
      const vx = this.vx, vy = this.vy, vz = this.vz;
      const visZ = this.visZ, band = this.band, grounded = this.grounded;

      // 1. Save previous positions & predict free-fall / momentum
      for (let i = 0; i < n; i++) {
        oldX[i] = px[i];
        oldY[i] = py[i];
        oldZ[i] = pz[i];

        const damp = grounded[i] ? 0.955 : 0.99;
        vx[i] *= damp;
        vy[i] *= damp;
        vz[i] = Math.max(-360, vz[i] - GRAVITY * clampedDt);

        px[i] += vx[i] * clampedDt;
        py[i] += vy[i] * clampedDt;
        pz[i] += vz[i] * clampedDt;
        grounded[i] = 0;
      }

      // 2. Rebuild flat spatial hash
      this._rebuildSpatialHash();

      const hashHead = this.hashHead;
      const next = this.nextInCell;
      const eng = this.engine;
      const order = global.TerrainVoronoi.LAYER_ORDER;
      const layerCount = order.length;

      // 3. Multi-pass Position-Based Dynamics (PBD) hard 3D ball-vs-ball & terrain constraints!
      const solverIters = n > 2000 ? 3 : 4;

      for (let iter = 0; iter < solverIters; iter++) {
        const doCohesion = iter === 0;

        // 3a. Hard 3D Sphere-vs-Sphere Collision (prevents balls from ever passing through each other!)
        for (let i = 0; i < n; i++) {
          let xi = px[i], yi = py[i], zi = pz[i];
          const cx = Math.floor(xi / CELL_SIZE);
          const cy = Math.floor(yi / CELL_SIZE);
          let seen = 0;

          for (let oy = -1; oy <= 1 && seen < MAX_NEIGHBORS; oy++) {
            for (let ox = -1; ox <= 1 && seen < MAX_NEIGHBORS; ox++) {
              let j = hashHead[this._bucketHash(cx + ox, cy + oy)];
              while (j !== -1 && seen < MAX_NEIGHBORS) {
                if (j > i) {
                  const dx = xi - px[j];
                  const dy = yi - py[j];
                  const dz = zi - pz[j];
                  const dSq = dx * dx + dy * dy + dz * dz;

                  if (dSq < MIN_DIST_SQ) {
                    let nx, ny, nz, dist;
                    if (dSq < 1e-4) {
                      nx = ((i & 7) - 3.5) * 0.06;
                      ny = (((i >> 3) & 7) - 3.5) * 0.06;
                      nz = 1.0;
                      const inv = 1 / Math.hypot(nx, ny, nz);
                      nx *= inv; ny *= inv; nz *= inv;
                      dist = 0;
                    } else {
                      dist = Math.sqrt(dSq);
                      const inv = 1 / dist;
                      nx = dx * inv; ny = dy * inv; nz = dz * inv;
                    }

                    const pen = MIN_DIST - dist;
                    // Grounded lower balls carry slightly higher effective mass so stacks stay super stable!
                    const wI = grounded[i] ? 0.35 : 0.5;
                    const wJ = grounded[j] ? 0.35 : 0.5;
                    const invSum = 0.92 / (wI + wJ);
                    const corrI = pen * wI * invSum;
                    const corrJ = pen * wJ * invSum;

                    xi += nx * corrI;
                    yi += ny * corrI;
                    zi += nz * corrI;
                    px[j] -= nx * corrJ;
                    py[j] -= ny * corrJ;
                    pz[j] -= nz * corrJ;

                    // If one ball sits mostly above the other, mark upper ball as supported/grounded!
                    if (nz > 0.55) grounded[i] = 1;
                    else if (nz < -0.55) grounded[j] = 1;

                    seen++;
                  } else if (doCohesion && dSq < COHESION_SQ) {
                    // Subtle horizontal liquid cohesion so nearby balls hug together cleanly!
                    const dist = Math.sqrt(dSq);
                    const t = 1 - (dist - MIN_DIST) / (COHESION_R - MIN_DIST);
                    const pull = t * (1 - t) * 0.32;
                    const inv = 1 / dist;
                    xi -= dx * inv * pull;
                    yi -= dy * inv * pull;
                    px[j] += dx * inv * pull;
                    py[j] += dy * inv * pull;
                    seen++;
                  }
                }
                j = next[j];
              }
            }
          }

          px[i] = xi;
          py[i] = yi;
          pz[i] = zi;
        }

        // 3b. Hard 3D Terrain Floor & Wall Collisions
        for (let i = 0; i < n; i++) {
          let xi = px[i], yi = py[i], zi = pz[i];

          if (zi <= 0) {
            zi = 0;
            grounded[i] = 1;
          }

          for (let k = layerCount - 1; k >= 0; k--) {
            const key = order[k];
            const layer = eng.layers[key];
            if (layer.effChunks.size === 0) continue;

            const h = eng.getLayerHeight(key);
            const d = eng.sampleLayerSDF(key, xi, yi);

            if (h > zi + BALL_R * 0.55) {
              // Wall is taller than ball -> solid side-wall collision (pushes ball cleanly out!)
              if (d < BALL_R) {
                const grad = eng.sampleLayerGradient(key, xi, yi);
                const push = BALL_R - d;
                xi += grad.nx * push;
                yi += grad.ny * push;
              }
            } else {
              // Ball has stacked high enough to clear this terrain height -> rests & rolls ON TOP of it!
              if (d < 0 && zi <= h) {
                zi = h;
                grounded[i] = 1;
                // Gentle roll-off nudge right at cliff edge
                if (d > -BALL_R && iter === 0) {
                  const grad = eng.sampleLayerGradient(key, xi, yi);
                  const roll = (BALL_R + d) * 0.08;
                  xi += grad.nx * roll;
                  yi += grad.ny * roll;
                }
                break;
              }
            }
          }

          px[i] = xi;
          py[i] = yi;
          pz[i] = zi;
        }
      }

      // 4. Derive smooth calm velocities from resolved PBD positions (no explosive kick!)
      const invDt = 1 / clampedDt;
      for (let i = 0; i < n; i++) {
        // Blend slightly with previous velocity so large single-frame PBD depenetration never explodes
        const rawVx = (px[i] - oldX[i]) * invDt;
        const rawVy = (py[i] - oldY[i]) * invDt;
        const rawVz = (pz[i] - oldZ[i]) * invDt;

        let nvx = vx[i] * 0.28 + rawVx * 0.72;
        let nvy = vy[i] * 0.28 + rawVy * 0.72;
        let nvz = vz[i] * 0.20 + rawVz * 0.80;

        // Calm micro-jitter on settled stacked balls
        const hSpdSq = nvx * nvx + nvy * nvy;
        if (hSpdSq + nvz * nvz < 20) {
          nvx *= 0.6;
          nvy *= 0.6;
          nvz *= 0.45;
        } else if (hSpdSq > MAX_HORIZ_SPEED * MAX_HORIZ_SPEED) {
          const s = MAX_HORIZ_SPEED / Math.sqrt(hSpdSq);
          nvx *= s;
          nvy *= s;
        }

        if (nvz > MAX_UP_SPEED) nvz = MAX_UP_SPEED;
        else if (nvz < -MAX_FALL_SPEED) nvz = -MAX_FALL_SPEED;

        vx[i] = nvx;
        vy[i] = nvy;
        vz[i] = nvz;

        const nextVisZ = visZ[i] + (pz[i] - visZ[i]) * 0.35;
        visZ[i] = nextVisZ;
        band[i] = this._updateBandHysteresis(band[i], nextVisZ);
      }
    }

    /**
     * Render all 3D water balls in a hysteresis-stabilized elevation band:
     * 1. Connected anti-aliased metaball liquid body (nearby balls smoothly bridge together!)
     * 2. Subtle back-to-front 3D glossy sphere shading on each ball so stacked balls read clearly in 3D!
     */
    renderBand(ctx, viewW, viewH, camera, bandIndex) {
      const n = this.count;
      if (n === 0) return;

      const scale = n > 2500 ? 0.5 : 0.64;
      const sw = Math.max(1, Math.ceil(viewW * scale));
      const sh = Math.max(1, Math.ceil(viewH * scale));
      // 19.5 world px radius connects balls sitting 16px apart smoothly while keeping crisp ball silhouettes!
      const dropR = Math.max(4.5, 19.5 * camera.zoom * scale);
      const dropD = dropR * 2;
      const pad = dropR + 4;

      let minSx = sw, minSy = sh, maxSx = 0, maxSy = 0;
      const visibleBalls = [];

      const px = this.px, py = this.py, visZ = this.visZ, band = this.band;
      const camX = camera.x, camY = camera.y, zoom = camera.zoom;

      for (let i = 0; i < n; i++) {
        if (band[i] !== bandIndex) continue;
        // Center of 3D ball is at visual Y = py - visZ - BALL_R * 0.5
        const screenX = px[i] * zoom + camX;
        const screenY = (py[i] - visZ[i] - BALL_R * 0.45) * zoom + camY;
        const sx = screenX * scale;
        const sy = screenY * scale;
        if (sx < -pad || sx > sw + pad || sy < -pad || sy > sh + pad) continue;

        if (visibleBalls.length === 0) {
          if (this.metaCanvas.width !== sw || this.metaCanvas.height !== sh) {
            this.metaCanvas.width = sw;
            this.metaCanvas.height = sh;
          }
          this.metaCtx.clearRect(0, 0, sw, sh);
        }

        this.metaCtx.drawImage(this.dropSprite, sx - dropR, sy - dropR, dropD, dropD);
        visibleBalls.push(i);
        if (sx - pad < minSx) minSx = sx - pad;
        if (sy - pad < minSy) minSy = sy - pad;
        if (sx + pad > maxSx) maxSx = sx + pad;
        if (sy + pad > maxSy) maxSy = sy + pad;
      }

      if (visibleBalls.length === 0) return;

      // Smooth anti-aliased liquid metaball LUT
      const rx0 = Math.max(0, Math.floor(minSx));
      const ry0 = Math.max(0, Math.floor(minSy));
      const rx1 = Math.min(sw, Math.ceil(maxSx));
      const ry1 = Math.min(sh, Math.ceil(maxSy));
      const rw = rx1 - rx0;
      const rh = ry1 - ry0;
      if (rw <= 0 || rh <= 0) return;

      const img = this.metaCtx.getImageData(rx0, ry0, rw, rh);
      const buf32 = new Uint32Array(img.data.buffer);
      const len = buf32.length;
      const lut = this.bandLUTs[bandIndex] || this.bandLUTs[0];

      for (let p = 0; p < len; p++) {
        buf32[p] = lut[buf32[p] >>> 24];
      }
      this.metaCtx.putImageData(img, rx0, ry0);

      // Composite connected liquid surface
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(
        this.metaCanvas,
        rx0, ry0, rw, rh,
        rx0 / scale, ry0 / scale, rw / scale, rh / scale
      );

      // Sort visible balls in this band back-to-front by (visZ, py) and draw subtle 3D spherical lighting!
      visibleBalls.sort((a, b) => {
        const dz = visZ[a] - visZ[b];
        return Math.abs(dz) > 2.5 ? dz : py[a] - py[b];
      });

      const ballDrawR = Math.max(3, BALL_R * 1.18 * zoom);
      const ballDrawD = ballDrawR * 2;
      ctx.globalAlpha = 0.72;
      for (let k = 0; k < visibleBalls.length; k++) {
        const idx = visibleBalls[k];
        const bx = px[idx] * zoom + camX;
        const by = (py[idx] - visZ[idx] - BALL_R * 0.45) * zoom + camY;
        ctx.drawImage(this.sphereShadeSprite, bx - ballDrawR, by - ballDrawR, ballDrawD, ballDrawD);
      }

      ctx.restore();
    }
  }

  global.WaterSim = WaterSim;
})(window);
