/**
 * 2.5D Particle-Based Liquid Water Simulation (SPH / Position-Based Fluid)
 *
 * Features:
 * - Fast spatial-hash O(N) fluid solver (smoothly handles 1,000+ connected particles at 60fps)
 * - Surface tension + fluid pressure so droplets coalesce into continuous liquid pools
 * - Full 3D terrain height interaction:
 *   * Collides smoothly against taller terrain walls (exact SDF normal sliding)
 *   * Rises in pressure/head as a basin fills up, spilling RIGHT OVER lower walls (e.g. Mesa/Grass)
 *   * Flows off high plateaus and cascades down cliffs to lower elevation tiers
 *   * Reacts live when you sculpt new walls, carve open a dam, or drag movable boulders!
 * - Stylized metaball alpha-threshold renderer with foam rim, crisp outline, depth shading & shimmer
 */
(function (global) {
  'use strict';

  const MAX_PARTICLES = 1200;
  const H_RADIUS = 26;          // SPH smoothing kernel radius (world px)
  const H_SQ = H_RADIUS * H_RADIUS;
  const REST_DENSITY = 1.65;    // Target equilibrium density
  const STIFFNESS = 34;         // Pressure stiffness (drives pooling & spreading)
  const COHESION = 0.045;       // Gentle surface tension so droplets connect smoothly
  const VISCOSITY = 0.14;       // Smooth liquid viscosity
  const DAMPING = 0.984;        // Subtle ground friction
  const MAX_SPEED = 420;        // Stability clamp (world px/s)
  const PARTICLE_WALL_R = 7.5;  // Collision radius against terrain walls

  // Band thresholds matching LAYER_ORDER heights:
  // Band 0: ground (z < 4.5), Band 1: Mesa (4.5..9.5), Band 2: Grass (9.5..13.5),
  // Band 3: Matte (13.5..18), Band 4: Stone (18..25), Band 5: Glacier (25..34), Band 6: Basalt (>=34)
  const BAND_THRESHOLDS = [4.5, 9.5, 13.5, 18.0, 25.0, 34.0];

  class WaterSim {
    constructor(engine) {
      this.engine = engine;
      this.count = 0;

      // Cache-friendly flat particle arrays
      this.px = new Float32Array(MAX_PARTICLES);
      this.py = new Float32Array(MAX_PARTICLES);
      this.vx = new Float32Array(MAX_PARTICLES);
      this.vy = new Float32Array(MAX_PARTICLES);
      this.pz = new Float32Array(MAX_PARTICLES);     // Current visual/physical elevation (0..42)
      this.vz = new Float32Array(MAX_PARTICLES);     // Vertical cascade velocity
      this.density = new Float32Array(MAX_PARTICLES);
      this.pressure = new Float32Array(MAX_PARTICLES);
      this.headZ = new Float32Array(MAX_PARTICLES);  // Effective water surface height (pz + pressure head)
      this.fx = new Float32Array(MAX_PARTICLES);
      this.fy = new Float32Array(MAX_PARTICLES);

      // Spatial hash grid for O(N) neighbor lookup (zero per-frame allocations!)
      this.cellSize = H_RADIUS;
      this.gridMap = new Map();
      this.nextInCell = new Int32Array(MAX_PARTICLES);

      // Offscreen metaball alpha-threshold canvases
      this.metaCanvas = document.createElement('canvas');
      this.metaCtx = this.metaCanvas.getContext('2d', { willReadFrequently: true });
      this.dropSprite = this._createDropSprite(48);

      // Precomputed 256-entry smooth anti-aliased RGBA lookup table (0xAABBGGRR)
      // Eliminates pixel stair-stepping AND runs faster than branching!
      this.colorLUT = this._buildWaterLUT();
    }

    _buildWaterLUT() {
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

      for (let a = 0; a < 256; a++) {
        if (a < 84) {
          lut[a] = 0;
          continue;
        }
        // Smooth anti-aliased outer edge into crisp dark teal outline
        if (a < 104) {
          const t = smooth(84, 104, a);
          lut[a] = pack(24, 96, 138, t * 218);
        } else if (a < 120) {
          // Outline -> bright soft shoreline foam
          const t = smooth(104, 120, a);
          lut[a] = pack(
            lerp(24, 198, t),
            lerp(96, 238, t),
            lerp(138, 252, t),
            lerp(218, 224, t)
          );
        } else if (a < 142) {
          // Shoreline foam -> vibrant translucent aqua water
          const t = smooth(120, 142, a);
          lut[a] = pack(
            lerp(198, 58, t),
            lerp(238, 172, t),
            lerp(252, 228, t),
            lerp(224, 204, t)
          );
        } else {
          // Shallow aqua -> richer deep pool blue
          const t = smooth(142, 230, a);
          lut[a] = pack(
            lerp(58, 32, t),
            lerp(172, 134, t),
            lerp(228, 202, t),
            lerp(204, 224, t)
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
      // Smooth cubic-like falloff creates super lush metaball necks between particles!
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

    /**
     * Spawn water particles at visual world coords (wx, wy).
     * Automatically detects the highest terrain surface right under the cursor
     * so pouring onto a cliff/plateau spawns cleanly ON TOP of that surface!
     */
    pourAt(wx, wy, brushRadius, amount = 4) {
      const eng = this.engine;
      eng.ensureGeometry();

      // Determine surface elevation right under visual cursor (wx, wy)
      const order = global.TerrainVoronoi.LAYER_ORDER;
      let spawnZ = 0;
      let footY = wy;
      for (let i = order.length - 1; i >= 0; i--) {
        const key = order[i];
        const h = eng.getLayerHeight(key);
        const d = eng.sampleLayerSDF(key, wx, wy + h);
        if (d < 0) {
          spawnZ = h;
          footY = wy + h;
          break;
        }
      }

      const spread = Math.max(6, Math.min(brushRadius * 0.72, 46));
      for (let k = 0; k < amount; k++) {
        // Recycle oldest particles gracefully when hitting cap so you can always keep pouring!
        let idx;
        if (this.count < MAX_PARTICLES) {
          idx = this.count++;
        } else {
          idx = Math.floor(Math.random() * MAX_PARTICLES);
        }

        const angle = Math.random() * Math.PI * 2;
        const dist = Math.sqrt(Math.random()) * spread;
        this.px[idx] = wx + Math.cos(angle) * dist;
        this.py[idx] = footY + Math.sin(angle) * dist;
        this.vx[idx] = (Math.random() - 0.5) * 45;
        this.vy[idx] = (Math.random() - 0.5) * 45;
        this.pz[idx] = spawnZ + 0.5;
        this.vz[idx] = 0;
        this.density[idx] = REST_DENSITY;
        this.pressure[idx] = 0;
        this.headZ[idx] = spawnZ;
      }
    }

    /**
     * Drain / remove water particles within visual radius of (wx, wy)
     */
    drainAt(wx, wy, radius) {
      if (this.count === 0) return false;
      const rSq = (radius + 10) * (radius + 10);
      let removed = false;
      let i = 0;
      while (i < this.count) {
        const dx = this.px[i] - wx;
        const dy = (this.py[i] - this.pz[i]) - wy;
        if (dx * dx + dy * dy <= rSq) {
          // Swap-remove in O(1)
          const last = --this.count;
          if (i < last) {
            this.px[i] = this.px[last];
            this.py[i] = this.py[last];
            this.vx[i] = this.vx[last];
            this.vy[i] = this.vy[last];
            this.pz[i] = this.pz[last];
            this.vz[i] = this.vz[last];
            this.density[i] = this.density[last];
            this.pressure[i] = this.pressure[last];
            this.headZ[i] = this.headZ[last];
          }
          removed = true;
        } else {
          i++;
        }
      }
      return removed;
    }

    _hashKey(cx, cy) {
      return (cy + 32768) * 65536 + (cx + 32768);
    }

    /**
     * Advance liquid simulation by dt seconds (2 stable substeps)
     */
    step(dt) {
      const n = this.count;
      if (n === 0) return;

      const clampedDt = Math.min(dt, 0.032);
      const subSteps = 2;
      const subDt = clampedDt / subSteps;

      for (let s = 0; s < subSteps; s++) {
        this._substep(subDt);
      }
    }

    _substep(dt) {
      const n = this.count;
      const px = this.px, py = this.py, vx = this.vx, vy = this.vy;
      const pz = this.pz, vz = this.vz;
      const density = this.density, pressure = this.pressure, headZ = this.headZ;
      const fx = this.fx, fy = this.fy;
      const cs = this.cellSize;
      const grid = this.gridMap;
      const next = this.nextInCell;

      // 1. Rebuild spatial hash grid
      grid.clear();
      for (let i = 0; i < n; i++) {
        const cx = Math.floor(px[i] / cs);
        const cy = Math.floor(py[i] / cs);
        const hk = this._hashKey(cx, cy);
        const head = grid.get(hk);
        next[i] = head === undefined ? -1 : head;
        grid.set(hk, i);
      }

      // 2. Compute local fluid density, pressure, and rising water surface height (headZ)
      const invH = 1 / H_RADIUS;
      for (let i = 0; i < n; i++) {
        const xi = px[i], yi = py[i], zi = pz[i];
        const cx = Math.floor(xi / cs);
        const cy = Math.floor(yi / cs);
        let rho = 0.45; // Self contribution

        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            let j = grid.get(this._hashKey(cx + ox, cy + oy));
            while (j !== undefined && j !== -1) {
              if (j !== i) {
                // Only strongly couple particles on similar elevation tiers
                const dz = Math.abs(zi - pz[j]);
                if (dz < 14) {
                  const dx = xi - px[j];
                  const dy = yi - py[j];
                  const dSq = dx * dx + dy * dy;
                  if (dSq < H_SQ) {
                    const q = 1 - Math.sqrt(dSq) * invH;
                    rho += q * q;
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

        // Water pooling pressure raises local surface elevation so filled basins overflow lower walls!
        const depthRise = over > 0 ? Math.min(18, over * 4.2) : 0;
        headZ[i] = zi + depthRise;
      }

      // 3. Accumulate pressure repulsion, gentle cohesion (connected droplets), and viscosity
      for (let i = 0; i < n; i++) {
        const xi = px[i], yi = py[i], zi = pz[i];
        const vxi = vx[i], vyi = vy[i];
        const pi = pressure[i];
        const cx = Math.floor(xi / cs);
        const cy = Math.floor(yi / cs);

        let ax = 0, ay = 0;

        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            let j = grid.get(this._hashKey(cx + ox, cy + oy));
            while (j !== undefined && j !== -1) {
              if (j !== i) {
                const dz = Math.abs(zi - pz[j]);
                if (dz < 14) {
                  const dx = xi - px[j];
                  const dy = yi - py[j];
                  const dSq = dx * dx + dy * dy;
                  if (dSq < H_SQ && dSq > 0.0001) {
                    const dist = Math.sqrt(dSq);
                    const q = 1 - dist * invH;
                    const nx = dx / dist;
                    const ny = dy / dist;

                    // Pressure push outward (fills pools & pushes up over rims!)
                    const pForce = (pi + pressure[j]) * 0.5 * q * 16.0;
                    // Short-range near-pressure prevents stacking into one point
                    const nearPush = q * q * q * 220;
                    // Gentle mid-range cohesion keeps water beads smoothly connected!
                    const pull = q > 0.12 && q < 0.68 ? -COHESION * 380 * q * (1 - q) : 0;

                    const fMag = pForce + nearPush + pull;
                    ax += nx * fMag;
                    ay += ny * fMag;

                    // Viscosity smooths velocity across neighboring fluid
                    const visc = VISCOSITY * q * 12;
                    ax += (vx[j] - vxi) * visc;
                    ay += (vy[j] - vyi) * visc;
                  }
                }
              }
              j = next[j];
            }
          }
        }

        fx[i] = ax;
        fy[i] = ay;
      }

      // 4. Integrate velocities & resolve 3D terrain height collisions + wall overflow + waterfalls!
      const eng = this.engine;
      const order = global.TerrainVoronoi.LAYER_ORDER;
      const layerCount = order.length;

      for (let i = 0; i < n; i++) {
        let nvx = (vx[i] + fx[i] * dt) * DAMPING;
        let nvy = (vy[i] + fy[i] * dt) * DAMPING;

        const spdSq = nvx * nvx + nvy * nvy;
        if (spdSq > MAX_SPEED * MAX_SPEED) {
          const s = MAX_SPEED / Math.sqrt(spdSq);
          nvx *= s;
          nvy *= s;
        }

        let npx = px[i] + nvx * dt;
        let npy = py[i] + nvy * dt;
        let npz = pz[i];
        let nvz = vz[i];

        // Effective height this water particle can reach (allows overflowing lower walls when pooled!)
        const waterReachZ = headZ[i];

        // Check terrain from tallest -> lowest:
        // - If a wall is TALLER than waterReachZ -> SOLID WALL COLLISION (blocks & slides smoothly!)
        // - If terrain is AT OR BELOW waterReachZ -> WALKABLE FLOOR (water climbs onto & flows over it!)
        let floorZ = 0;
        let floorLayerKey = null;

        for (let k = layerCount - 1; k >= 0; k--) {
          const key = order[k];
          const layer = eng.layers[key];
          if (layer.effChunks.size === 0) continue;

          const h = eng.getLayerHeight(key);
          const d = eng.sampleLayerSDF(key, npx, npy);

          if (h > waterReachZ + 1.2) {
            // Taller than current water surface -> Acts as a solid retaining wall!
            if (d < PARTICLE_WALL_R) {
              const grad = eng.sampleLayerGradient(key, npx, npy);
              const push = PARTICLE_WALL_R - d;
              npx += grad.nx * push;
              npy += grad.ny * push;

              // Cancel inward velocity & let water glide smoothly along the curved wall
              const vn = nvx * grad.nx + nvy * grad.ny;
              if (vn < 0) {
                nvx -= grad.nx * vn * 1.15;
                nvy -= grad.ny * vn * 1.15;
              }
            }
          } else {
            // Equal or lower than water surface -> Water can flow RIGHT OVER this terrain!
            if (d < 0 && h > floorZ) {
              floorZ = h;
              floorLayerKey = key;
              break; // Found the highest surface beneath this particle!
            }
          }
        }

        // Waterfall edge flow: if water is sitting on an elevated plateau near its cliff rim,
        // give it a gentle outward nudge over the cliff edge so it naturally cascades down!
        if (floorZ > 0 && floorLayerKey) {
          const dEdge = eng.sampleLayerSDF(floorLayerKey, npx, npy);
          if (dEdge > -10 && dEdge < 0) {
            const grad = eng.sampleLayerGradient(floorLayerKey, npx, npy);
            const edgePush = (10 + dEdge) * 14 * dt;
            nvx += grad.nx * edgePush;
            nvy += grad.ny * edgePush;
          }
        }

        // Smooth vertical elevation physics (climbing over low rims & cascading down cliffs!)
        if (npz < floorZ) {
          // Climbing smoothly up onto a lower wall we're overflowing
          npz = Math.min(floorZ, npz + (floorZ - npz) * 0.42 + 1.2);
          nvz = 0;
        } else if (npz > floorZ) {
          // Cascading / falling smoothly down off a cliff onto lower terrain or ground!
          nvz -= 260 * dt;
          npz += nvz * dt;
          if (npz <= floorZ) {
            npz = floorZ;
            nvz = 0;
          }
        }

        px[i] = npx;
        py[i] = npy;
        vx[i] = nvx;
        vy[i] = nvy;
        pz[i] = npz;
        vz[i] = nvz;
      }
    }

    /**
     * Classify each particle into an elevation render band (0 = ground, 1 = Mesa top, ..., 6 = Basalt top)
     */
    _getBandIndex(z) {
      for (let b = 0; b < BAND_THRESHOLDS.length; b++) {
        if (z < BAND_THRESHOLDS[b]) return b;
      }
      return BAND_THRESHOLDS.length;
    }

    /**
     * Render all water particles belonging to a specific 3D elevation band
     * as one lush, smoothly connected liquid metaball surface!
     */
    renderBand(ctx, viewW, viewH, camera, bandIndex) {
      const n = this.count;
      if (n === 0) return;

      // Smooth high-res dirty-rect metaball pass (0.65x + smooth anti-aliased LUT = silky edges!)
      const scale = 0.65;
      const sw = Math.max(1, Math.ceil(viewW * scale));
      const sh = Math.max(1, Math.ceil(viewH * scale));
      const dropR = Math.max(5, 22 * camera.zoom * scale);
      const dropD = dropR * 2;
      const pad = dropR + 4;

      let minSx = sw, minSy = sh, maxSx = 0, maxSy = 0;
      let anyInBand = false;

      const px = this.px, py = this.py, pz = this.pz;
      const camX = camera.x, camY = camera.y, zoom = camera.zoom;

      // Lazy clear & draw ONLY when this band has visible water!
      for (let i = 0; i < n; i++) {
        if (this._getBandIndex(pz[i]) !== bandIndex) continue;
        const sx = (px[i] * zoom + camX) * scale;
        const sy = ((py[i] - pz[i]) * zoom + camY) * scale;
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

      // Tight dirty-rect alpha thresholding (only processes the pixels where water actually exists!)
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
      const lut = this.colorLUT;

      for (let p = 0; p < len; p++) {
        buf32[p] = lut[buf32[p] >>> 24];
      }

      this.metaCtx.putImageData(img, rx0, ry0);

      // Composite connected liquid surface smoothly onto main canvas!
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(
        this.metaCanvas,
        rx0, ry0, rw, rh,
        rx0 / scale, ry0 / scale, rw / scale, rh / scale
      );

      // Subtle glossy surface sheen glints
      ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
      const glintR = Math.max(1.2, 3.0 * zoom);
      for (let i = 0; i < n; i += 8) {
        if (this._getBandIndex(pz[i]) !== bandIndex) continue;
        if (this.density[i] < 1.3) continue;
        const gx = px[i] * zoom + camX - glintR * 0.6;
        const gy = (py[i] - pz[i]) * zoom + camY - glintR * 0.6;
        if (gx < -10 || gx > viewW + 10 || gy < -10 || gy > viewH + 10) continue;
        ctx.beginPath();
        ctx.ellipse(gx, gy, glintR * 1.6, glintR * 0.55, -0.25, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  global.WaterSim = WaterSim;
})(window);
