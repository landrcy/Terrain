/**
 * Unlimited 3D-Stacking Liquid Water Simulation (SPH / Position-Based Fluid)
 *
 * Key Upgrades:
 * - NO particle cap: dynamic power-of-two typed array buffers grow seamlessly (2048 -> 4096 -> 8192 -> ...)
 * - True 3D particle stacking: crowded water builds vertical 3D pressure & physically stacks particle-on-particle,
 *   visibly raising the water level inside deep reservoirs until it crests and overflows ANY wall height!
 * - Zero z-fighting: smooth damped visual elevation + band hysteresis + seamless depth-tinted elevation bands
 * - Zero-allocation Int32Array spatial hash grid for fast O(N) performance even with thousands of particles
 */
(function (global) {
  'use strict';

  const INITIAL_CAPACITY = 2048;
  const HASH_SIZE = 16384; // Power-of-two flat hash table (zero Map GC!)
  const HASH_MASK = HASH_SIZE - 1;

  const H_RADIUS = 25;
  const H_SQ = H_RADIUS * H_RADIUS;
  const H_Z = 14;              // Vertical 3D neighbor coupling radius
  const REST_DENSITY = 1.6;
  const STIFFNESS = 34;
  const COHESION = 0.042;
  const VISCOSITY = 0.14;
  const DAMPING = 0.982;
  const MAX_SPEED = 420;
  const PARTICLE_WALL_R = 7.5;

  // Matches LAYER_ORDER heights: Mesa 6, Grass 11, Matte 15, Stone 20, Glacier 28, Basalt 38
  const BAND_THRESHOLDS = [5.2, 10.2, 14.2, 19.0, 26.8, 36.5];
  const BAND_HYSTERESIS = 0.9; // Prevents flickering across band boundaries!

  class WaterSim {
    constructor(engine) {
      this.engine = engine;
      this.count = 0;
      this.capacity = INITIAL_CAPACITY;

      this._allocBuffers(this.capacity);

      // Zero-allocation spatial hash table
      this.hashHead = new Int32Array(HASH_SIZE);
      this.hashHead.fill(-1);
      this.touchedBuckets = new Int32Array(HASH_SIZE);
      this.touchedCount = 0;

      // Offscreen metaball alpha-threshold canvas + smooth droplet sprite
      this.metaCanvas = document.createElement('canvas');
      this.metaCtx = this.metaCanvas.getContext('2d', { willReadFrequently: true });
      this.dropSprite = this._createDropSprite(48);

      // Smooth anti-aliased RGBA lookup tables (slightly brighter/fresher aqua on higher stacked water!)
      this.bandLUTs = [];
      for (let b = 0; b <= BAND_THRESHOLDS.length; b++) {
        this.bandLUTs.push(this._buildWaterLUT(b / BAND_THRESHOLDS.length));
      }
    }

    _allocBuffers(cap) {
      this.px = new Float32Array(cap);
      this.py = new Float32Array(cap);
      this.vx = new Float32Array(cap);
      this.vy = new Float32Array(cap);
      this.pz = new Float32Array(cap);       // True 3D physical elevation Z
      this.vz = new Float32Array(cap);       // Vertical 3D velocity
      this.visZ = new Float32Array(cap);     // Smoothly damped visual Z (eliminates flicker)
      this.band = new Uint8Array(cap);       // Hysteresis-stabilized render band (zero z-fighting!)
      this.density = new Float32Array(cap);
      this.pressure = new Float32Array(cap);
      this.fx = new Float32Array(cap);
      this.fy = new Float32Array(cap);
      this.fz = new Float32Array(cap);
      this.nextInCell = new Int32Array(cap);
    }

    _growBuffers() {
      const nextCap = this.capacity * 2;
      const growF32 = (oldArr) => {
        const next = new Float32Array(nextCap);
        next.set(oldArr);
        return next;
      };
      const growI32 = (oldArr) => {
        const next = new Int32Array(nextCap);
        next.set(oldArr);
        return next;
      };
      const growU8 = (oldArr) => {
        const next = new Uint8Array(nextCap);
        next.set(oldArr);
        return next;
      };

      this.px = growF32(this.px);
      this.py = growF32(this.py);
      this.vx = growF32(this.vx);
      this.vy = growF32(this.vy);
      this.pz = growF32(this.pz);
      this.vz = growF32(this.vz);
      this.visZ = growF32(this.visZ);
      this.band = growU8(this.band);
      this.density = growF32(this.density);
      this.pressure = growF32(this.pressure);
      this.fx = growF32(this.fx);
      this.fy = growF32(this.fy);
      this.fz = growF32(this.fz);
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

      // Subtle elevation brightness shift; softer outer rim on upper stacked layers so pools stay glassy!
      const lift = elevFactor * 22;
      const rimAlpha = elevFactor > 0.05 ? 165 : 220;

      for (let a = 0; a < 256; a++) {
        if (a < 84) {
          lut[a] = 0;
          continue;
        }
        if (a < 104) {
          const t = smooth(84, 104, a);
          lut[a] = pack(24 + lift * 1.1, 102 + lift * 1.1, 148 + lift * 0.8, t * rimAlpha);
        } else if (a < 120) {
          const t = smooth(104, 120, a);
          lut[a] = pack(
            lerp(24 + lift * 1.1, 204 + lift * 0.5, t),
            lerp(102 + lift * 1.1, 240 + lift * 0.3, t),
            lerp(148 + lift * 0.8, 253, t),
            lerp(rimAlpha, 218, t)
          );
        } else if (a < 142) {
          const t = smooth(120, 142, a);
          lut[a] = pack(
            lerp(204 + lift * 0.5, 56 + lift, t),
            lerp(240 + lift * 0.3, 172 + lift * 0.85, t),
            lerp(253, 228 + lift * 0.5, t),
            lerp(218, 204, t)
          );
        } else {
          const t = smooth(142, 232, a);
          lut[a] = pack(
            lerp(56 + lift, 32 + lift * 0.75, t),
            lerp(172 + lift * 0.85, 134 + lift * 0.75, t),
            lerp(228 + lift * 0.5, 202 + lift * 0.5, t),
            lerp(204, 222, t)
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
      grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.92)');
      grad.addColorStop(0.35, 'rgba(255, 255, 255, 0.62)');
      grad.addColorStop(0.68, 'rgba(255, 255, 255, 0.22)');
      grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, size, size);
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
      while (b < BAND_THRESHOLDS.length && z > BAND_THRESHOLDS[b] + BAND_HYSTERESIS) {
        b++;
      }
      while (b > 0 && z < BAND_THRESHOLDS[b - 1] - BAND_HYSTERESIS) {
        b--;
      }
      return b;
    }

    /**
     * Spawn water particles at visual world coords (wx, wy) with NO particle cap!
     * Automatically stacks on top of BOTH existing terrain AND existing pooled water under the cursor!
     */
    pourAt(wx, wy, brushRadius, amount = 4) {
      const eng = this.engine;
      eng.ensureGeometry();

      // 1. Check highest terrain surface right under cursor
      const order = global.TerrainVoronoi.LAYER_ORDER;
      let spawnZ = 0;
      let footY = wy;
      for (let i = order.length - 1; i >= 0; i--) {
        const key = order[i];
        const h = eng.getLayerHeight(key);
        if (eng.sampleLayerSDF(key, wx, wy + h) < 0) {
          spawnZ = h;
          footY = wy + h;
          break;
        }
      }

      // 2. Also check existing water surface under cursor so pouring stacks RIGHT ON TOP of water!
      let topWaterZ = spawnZ;
      const checkR = Math.max(16, brushRadius * 0.6);
      const checkRSq = checkR * checkR;
      for (let i = 0; i < this.count; i++) {
        const dx = this.px[i] - wx;
        const dy = (this.py[i] - this.visZ[i]) - wy;
        if (dx * dx + dy * dy <= checkRSq) {
          if (this.pz[i] + 3.0 > topWaterZ) {
            topWaterZ = this.pz[i] + 3.0;
          }
        }
      }
      if (topWaterZ > spawnZ) {
        spawnZ = Math.min(topWaterZ, 56);
        footY = wy + spawnZ;
      }

      const spread = Math.max(6, Math.min(brushRadius * 0.72, 48));
      for (let k = 0; k < amount; k++) {
        if (this.count >= this.capacity) {
          this._growBuffers();
        }
        const idx = this.count++;
        const angle = Math.random() * Math.PI * 2;
        const dist = Math.sqrt(Math.random()) * spread;
        this.px[idx] = wx + Math.cos(angle) * dist;
        this.py[idx] = footY + Math.sin(angle) * dist;
        this.vx[idx] = (Math.random() - 0.5) * 42;
        this.vy[idx] = (Math.random() - 0.5) * 42;
        this.pz[idx] = spawnZ + Math.random() * 1.5;
        this.vz[idx] = 0;
        this.visZ[idx] = this.pz[idx];
        this.band[idx] = this._computeBandInitial(this.visZ[idx]);
        this.density[idx] = REST_DENSITY;
        this.pressure[idx] = 0;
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
            this.vx[i] = this.vx[last];
            this.vy[i] = this.vy[last];
            this.pz[i] = this.pz[last];
            this.vz[i] = this.vz[last];
            this.visZ[i] = this.visZ[last];
            this.band[i] = this.band[last];
            this.density[i] = this.density[last];
            this.pressure[i] = this.pressure[last];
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

    step(dt) {
      const n = this.count;
      if (n === 0) return;

      const clampedDt = Math.min(dt, 0.032);
      // Adaptive substeps keeps 60fps smooth even with 3,000+ unlimited particles!
      const subSteps = n <= 1600 ? 2 : 1;
      const subDt = clampedDt / subSteps;

      for (let s = 0; s < subSteps; s++) {
        this._substep(subDt);
      }
    }

    _substep(dt) {
      const n = this.count;
      const px = this.px, py = this.py, vx = this.vx, vy = this.vy;
      const pz = this.pz, vz = this.vz, visZ = this.visZ, band = this.band;
      const density = this.density, pressure = this.pressure;
      const fx = this.fx, fy = this.fy, fz = this.fz;
      const hashHead = this.hashHead;
      const next = this.nextInCell;
      const touched = this.touchedBuckets;
      const cs = H_RADIUS;

      // 1. Fast O(N) clear & rebuild of flat Int32Array spatial hash
      for (let t = 0; t < this.touchedCount; t++) {
        hashHead[touched[t]] = -1;
      }
      this.touchedCount = 0;

      for (let i = 0; i < n; i++) {
        const cx = Math.floor(px[i] / cs);
        const cy = Math.floor(py[i] / cs);
        const b = this._bucketHash(cx, cy);
        const oldHead = hashHead[b];
        if (oldHead === -1) {
          touched[this.touchedCount++] = b;
        }
        next[i] = oldHead;
        hashHead[b] = i;
      }

      // 2. Compute true 3D fluid density & pressure
      const invH = 1 / H_RADIUS;
      const invHZ = 1 / H_Z;
      const MAX_NEIGHBORS = 28;

      for (let i = 0; i < n; i++) {
        const xi = px[i], yi = py[i], zi = pz[i];
        const cx = Math.floor(xi / cs);
        const cy = Math.floor(yi / cs);
        let rho = 0.45;
        let seen = 0;

        for (let oy = -1; oy <= 1 && seen < MAX_NEIGHBORS; oy++) {
          for (let ox = -1; ox <= 1 && seen < MAX_NEIGHBORS; ox++) {
            let j = hashHead[this._bucketHash(cx + ox, cy + oy)];
            while (j !== -1 && seen < MAX_NEIGHBORS) {
              if (j !== i) {
                const dx = xi - px[j];
                const dy = yi - py[j];
                const d2 = dx * dx + dy * dy;
                if (d2 < H_SQ) {
                  const dz = (zi - pz[j]) * (H_RADIUS * invHZ);
                  const d3Sq = d2 + dz * dz;
                  if (d3Sq < H_SQ) {
                    const q = 1 - Math.sqrt(d3Sq) * invH;
                    rho += q * q;
                    seen++;
                  }
                }
              }
              j = next[j];
            }
          }
        }

        density[i] = rho;
        const over = rho - REST_DENSITY;
        pressure[i] = over > 0 ? over * STIFFNESS : 0;
      }

      // 3. True 3D pressure forces (horizontal spread + vertical stacking lift!) + cohesion + viscosity
      const zScale = H_RADIUS * invHZ;
      for (let i = 0; i < n; i++) {
        const xi = px[i], yi = py[i], zi = pz[i];
        const vxi = vx[i], vyi = vy[i], vzi = vz[i];
        const pi = pressure[i];
        const cx = Math.floor(xi / cs);
        const cy = Math.floor(yi / cs);

        let ax = 0, ay = 0, az = 0;
        let seen = 0;

        for (let oy = -1; oy <= 1 && seen < MAX_NEIGHBORS; oy++) {
          for (let ox = -1; ox <= 1 && seen < MAX_NEIGHBORS; ox++) {
            let j = hashHead[this._bucketHash(cx + ox, cy + oy)];
            while (j !== -1 && seen < MAX_NEIGHBORS) {
              if (j !== i) {
                const dx = xi - px[j];
                const dy = yi - py[j];
                const d2 = dx * dx + dy * dy;
                if (d2 < H_SQ) {
                  const dzRaw = zi - pz[j];
                  const dzScaled = dzRaw * zScale;
                  const d3Sq = d2 + dzScaled * dzScaled;
                  if (d3Sq < H_SQ && d3Sq > 0.0001) {
                    const dist3 = Math.sqrt(d3Sq);
                    const q = 1 - dist3 * invH;
                    const invD3 = 1 / dist3;
                    const nx = dx * invD3;
                    const ny = dy * invD3;
                    const nz = dzScaled * invD3;

                    const pForce = (pi + pressure[j]) * 0.5 * q * 17.5;
                    const nearPush = q * q * q * 225;
                    const pull = q > 0.14 && q < 0.68 ? -COHESION * 360 * q * (1 - q) : 0;

                    const fMag = pForce + nearPush + pull;
                    ax += nx * fMag;
                    ay += ny * fMag;

                    if (dzRaw >= -2.0 && (pForce + nearPush) > 0) {
                      const upBias = Math.max(0.32, nz);
                      az += upBias * (pForce * 0.48 + nearPush * 0.36);
                    } else {
                      az += nz * fMag * 0.32;
                    }

                    const visc = VISCOSITY * q * 12;
                    ax += (vx[j] - vxi) * visc;
                    ay += (vy[j] - vyi) * visc;
                    az += (vz[j] - vzi) * visc * 0.8;
                    seen++;
                  }
                }
              }
              j = next[j];
            }
          }
        }

        fx[i] = ax;
        fy[i] = ay;
        fz[i] = az;
      }

      // 4. Integrate 3D positions & resolve 3D terrain walls + genuine water-level overflow!
      const eng = this.engine;
      const order = global.TerrainVoronoi.LAYER_ORDER;
      const layerCount = order.length;

      for (let i = 0; i < n; i++) {
        let nvx = (vx[i] + fx[i] * dt) * DAMPING;
        let nvy = (vy[i] + fy[i] * dt) * DAMPING;
        // Gravity pulls stacked water downward until supported by floor OR water stacked below it!
        let nvz = (vz[i] + (fz[i] - 135) * dt) * 0.90;

        const spdSq = nvx * nvx + nvy * nvy;
        if (spdSq > MAX_SPEED * MAX_SPEED) {
          const s = MAX_SPEED / Math.sqrt(spdSq);
          nvx *= s;
          nvy *= s;
        }
        if (nvz > 180) nvz = 180;
        else if (nvz < -260) nvz = -260;

        let npx = px[i] + nvx * dt;
        let npy = py[i] + nvy * dt;
        let npz = pz[i] + nvz * dt;
        if (npz < 0) {
          npz = 0;
          if (nvz < 0) nvz = 0;
        }
        if (npz > 64) {
          npz = 64;
          if (nvz > 0) nvz = 0;
        }

        // Actual physical water height + tiny surface crest allowance lets stacked pools spill over rims!
        const effectiveZ = npz + (pressure[i] > 0 ? Math.min(3.2, pressure[i] * 0.08) : 0);

        let floorZ = 0;
        let floorLayerKey = null;

        for (let k = layerCount - 1; k >= 0; k--) {
          const key = order[k];
          const layer = eng.layers[key];
          if (layer.effChunks.size === 0) continue;

          const h = eng.getLayerHeight(key);
          const d = eng.sampleLayerSDF(key, npx, npy);

          if (h > effectiveZ + 1.0) {
            // Wall is taller than this particle's actual 3D stacked height -> solid retaining wall!
            if (d < PARTICLE_WALL_R) {
              const grad = eng.sampleLayerGradient(key, npx, npy);
              const push = PARTICLE_WALL_R - d;
              npx += grad.nx * push;
              npy += grad.ny * push;

              const vn = nvx * grad.nx + nvy * grad.ny;
              if (vn < 0) {
                nvx -= grad.nx * vn * 1.15;
                nvy -= grad.ny * vn * 1.15;
              }
            }
          } else {
            // Water has physically stacked tall enough to clear this terrain tier -> flows RIGHT OVER IT!
            if (d < 0 && h > floorZ) {
              floorZ = h;
              floorLayerKey = key;
              break;
            }
          }
        }

        // Support particle cleanly on top of terrain floor
        if (npz < floorZ) {
          npz = floorZ;
          if (nvz < 0) nvz = 0;
        }

        // Gentle waterfall rim nudge when water is right at an elevated cliff edge
        if (floorZ > 0 && floorLayerKey && npz <= floorZ + 4) {
          const dEdge = eng.sampleLayerSDF(floorLayerKey, npx, npy);
          if (dEdge > -10 && dEdge < 0) {
            const grad = eng.sampleLayerGradient(floorLayerKey, npx, npy);
            const edgePush = (10 + dEdge) * 14 * dt;
            nvx += grad.nx * edgePush;
            nvy += grad.ny * edgePush;
          }
        }

        px[i] = npx;
        py[i] = npy;
        vx[i] = nvx;
        vy[i] = nvy;
        pz[i] = npz;
        vz[i] = nvz;

        // Smooth visual Z + hysteresis band (completely eliminates band popping & z-fighting!)
        const nextVisZ = visZ[i] + (npz - visZ[i]) * 0.28;
        visZ[i] = nextVisZ;
        band[i] = this._updateBandHysteresis(band[i], nextVisZ);
      }
    }

    /**
     * Render all water particles in a specific hysteresis-stabilized 3D elevation band
     * with silky anti-aliased metaball LUT & zero z-fighting!
     */
    renderBand(ctx, viewW, viewH, camera, bandIndex) {
      const n = this.count;
      if (n === 0) return;

      // Adaptive resolution keeps rendering fast even with giant screen-filling lakes
      const scale = n > 2500 ? 0.5 : 0.62;
      const sw = Math.max(1, Math.ceil(viewW * scale));
      const sh = Math.max(1, Math.ceil(viewH * scale));
      const dropR = Math.max(5, 22 * camera.zoom * scale);
      const dropD = dropR * 2;
      const pad = dropR + 4;

      let minSx = sw, minSy = sh, maxSx = 0, maxSy = 0;
      let anyInBand = false;

      const px = this.px, py = this.py, visZ = this.visZ, band = this.band;
      const camX = camera.x, camY = camera.y, zoom = camera.zoom;

      for (let i = 0; i < n; i++) {
        if (band[i] !== bandIndex) continue;
        const sx = (px[i] * zoom + camX) * scale;
        const sy = ((py[i] - visZ[i]) * zoom + camY) * scale;
        if (sx < -pad || sx > sw + pad || sy < -pad || sy > sh + pad) continue;

        if (!anyInBand) {
          anyInBand = true;
          if (this.metaCanvas.width !== sw || this.metaCanvas.height !== sh) {
            this.metaCanvas.width = sw;
            this.metaCanvas.height = sh;
          }
          this.metaCtx.clearRect(0, 0, sw, sh);
        }

        this.metaCtx.drawImage(this.dropSprite, sx - dropR, sy - dropR, dropD, dropD);
        if (sx - pad < minSx) minSx = sx - pad;
        if (sy - pad < minSy) minSy = sy - pad;
        if (sx + pad > maxSx) maxSx = sx + pad;
        if (sy + pad > maxSy) maxSy = sy + pad;
      }

      if (!anyInBand) return;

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

      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(
        this.metaCanvas,
        rx0, ry0, rw, rh,
        rx0 / scale, ry0 / scale, rw / scale, rh / scale
      );

      // Subtle glossy water glints
      ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
      const glintR = Math.max(1.2, 2.9 * zoom);
      const stepStride = n > 2000 ? 14 : 8;
      for (let i = 0; i < n; i += stepStride) {
        if (band[i] !== bandIndex) continue;
        if (this.density[i] < 1.3) continue;
        const gx = px[i] * zoom + camX - glintR * 0.6;
        const gy = (py[i] - visZ[i]) * zoom + camY - glintR * 0.6;
        if (gx < -10 || gx > viewW + 10 || gy < -10 || gy > viewH + 10) continue;
        ctx.beginPath();
        ctx.ellipse(gx, gy, glintR * 1.55, glintR * 0.52, -0.25, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  global.WaterSim = WaterSim;
})(window);
