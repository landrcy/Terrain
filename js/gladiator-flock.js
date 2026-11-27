/**
 * Gladiator Boids Flock Simulation for Smooth Terrain Studio
 *
 * Implements Craig Reynolds' Boids (Separation, Alignment, Cohesion + long-range rally)
 * combined with SDF-based obstacle avoidance around sculpted cliffs/walls and smooth
 * elevation stepping across walkable terrain (Ice, Mesa, Grass).
 */
(function (global) {
  'use strict';

  const WALKABLE_LAYERS = ['ice', 'mesa', 'moss'];
  const SOLID_LAYERS = ['matte', 'stone', 'glacier', 'basalt'];

  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  class GladiatorFlock {
    constructor(model) {
      this.model = model || new global.GladiatorModel();
      this.boids = [];
      this.nextId = 1;
      this.params = {
        maxSpeed: 88,
        minSpeed: 34,
        maxForce: 230,
        sepRadius: 34,
        alignRadius: 140,
        cohRadius: 195,
        rallyRadius: 460,
        sepWeight: 2.55,
        alignWeight: 1.45,
        cohWeight: 1.25,
        rallyWeight: 0.42,
        wanderWeight: 0.48,
        wallWeight: 3.4,
        scale: 13.5, // world units per model unit (~38px tall at 100% zoom)
        pitch: 0.62,
      };
    }

    count() {
      return this.boids.length;
    }

    clear() {
      this.boids.length = 0;
    }

    /** Spawn a gladiator at world (x, y), nudging out of solid walls if needed */
    spawn(x, y, engine = null) {
      let sx = x;
      let sy = y;

      // If dropped inside a solid wall, nudge cleanly to its nearest outside edge
      if (engine) {
        const hit = this._nearestSolid(engine, sx, sy);
        if (hit && hit.sdf < 12) {
          const g = engine.sampleLayerGradient(hit.layer, sx, sy);
          const push = 14 - hit.sdf;
          sx += g.nx * push;
          sy += g.ny * push;
        }
      }

      // Give new gladiator a heading aligned with nearby squadmates, or random if solo
      let angle = Math.random() * Math.PI * 2;
      let nearVx = 0, nearVy = 0, nearN = 0;
      for (let i = 0; i < this.boids.length; i++) {
        const o = this.boids[i];
        const d2 = (o.x - sx) * (o.x - sx) + (o.y - sy) * (o.y - sy);
        if (d2 < 220 * 220) {
          nearVx += o.vx;
          nearVy += o.vy;
          nearN++;
        }
      }
      if (nearN > 0 && Math.hypot(nearVx, nearVy) > 5) {
        angle = Math.atan2(nearVy, nearVx) + (Math.random() - 0.5) * 0.5;
      }

      const speed = this.params.maxSpeed * (0.65 + Math.random() * 0.25);
      const vx = Math.cos(angle) * speed;
      const vy = Math.sin(angle) * speed;
      const elev = engine ? this._sampleWalkableHeight(engine, sx, sy) : 0;

      const b = {
        id: this.nextId++,
        x: sx,
        y: sy,
        vx,
        vy,
        yaw: Math.atan2(vx, vy),
        elev,
        phase: Math.random() * 10,
        wanderAngle: angle,
        thrustTimer: 0.55, // brief battle-ready spear salute on spawn
        onIce: false,
      };
      this.boids.push(b);
      return b;
    }

    /** Spawn a tight cluster of N gladiators around (cx, cy) */
    spawnCluster(cx, cy, n = 8, engine = null) {
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + Math.random() * 0.5;
        const r = 16 + Math.random() * 44;
        this.spawn(cx + Math.cos(a) * r, cy + Math.sin(a) * r, engine);
      }
    }

    /** Remove gladiators within radius of world (x, y); returns count removed */
    removeNear(x, y, radius = 36) {
      const r2 = radius * radius;
      const before = this.boids.length;
      this.boids = this.boids.filter((b) => {
        const dx = b.x - x;
        const dy = b.y - y;
        return dx * dx + dy * dy > r2;
      });
      return before - this.boids.length;
    }

    _nearestSolid(engine, wx, wy) {
      let minSdf = 9999;
      let hitLayer = null;
      for (let i = 0; i < SOLID_LAYERS.length; i++) {
        const key = SOLID_LAYERS[i];
        const layer = engine.layers[key];
        if (!layer || layer.effChunks.size === 0) continue;
        const d = engine.sampleLayerSDF(key, wx, wy);
        if (d < minSdf) {
          minSdf = d;
          hitLayer = key;
        }
      }
      return hitLayer ? { sdf: minSdf, layer: hitLayer } : null;
    }

    _sampleWalkableHeight(engine, wx, wy) {
      let bestH = 0;
      for (let i = 0; i < WALKABLE_LAYERS.length; i++) {
        const key = WALKABLE_LAYERS[i];
        const h = engine.sampleLayerTotalHeight
          ? engine.sampleLayerTotalHeight(key, wx, wy)
          : (engine.layers[key] && engine.layers[key].effChunks.size > 0 && engine.sampleLayerSDF(key, wx, wy) <= 1.5
            ? engine.getLayerHeight(key)
            : 0);
        if (h > bestH) bestH = h;
      }
      return bestH;
    }

    _isOnIce(engine, wx, wy) {
      const layer = engine.layers.ice;
      if (!layer || layer.effChunks.size === 0) return false;
      return engine.sampleLayerSDF('ice', wx, wy) <= 1.5;
    }

    /** Step the boids simulation by dt seconds */
    update(dt, engine, camera, viewW, viewH) {
      const n = this.boids.length;
      if (n === 0) return;

      const stepDt = Math.min(0.05, Math.max(0.001, dt));
      const p = this.params;
      const sepR2 = p.sepRadius * p.sepRadius;
      const alignR2 = p.alignRadius * p.alignRadius;
      const cohR2 = p.cohRadius * p.cohRadius;
      const rallyR2 = p.rallyRadius * p.rallyRadius;

      // Visible world center & soft patrol bounds so warbands stay around the active view
      const camZoom = Math.max(0.15, camera ? camera.zoom : 1);
      const viewCenterX = camera ? (viewW * 0.5 - camera.x) / camZoom : 0;
      const viewCenterY = camera ? (viewH * 0.5 - camera.y) / camZoom : 0;
      const halfW = ((viewW || 1200) * 0.5) / camZoom;
      const halfH = ((viewH || 800) * 0.5) / camZoom;
      const leashX = Math.max(260, halfW * 0.92);
      const leashY = Math.max(200, halfH * 0.9);

      for (let i = 0; i < n; i++) {
        const b = this.boids[i];

        let sepX = 0, sepY = 0, sepN = 0;
        let aliX = 0, aliY = 0, aliN = 0;
        let cohX = 0, cohY = 0, cohN = 0;
        let ralX = 0, ralY = 0, ralN = 0;

        for (let j = 0; j < n; j++) {
          if (i === j) continue;
          const o = this.boids[j];
          const dx = o.x - b.x;
          const dy = o.y - b.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < 0.0001) {
            sepX += (Math.random() - 0.5) * 2;
            sepY += (Math.random() - 0.5) * 2;
            sepN++;
            continue;
          }

          if (d2 < sepR2) {
            const d = Math.sqrt(d2);
            const push = (p.sepRadius - d) / p.sepRadius;
            sepX -= (dx / d) * push;
            sepY -= (dy / d) * push;
            sepN++;
          }
          if (d2 < alignR2) {
            aliX += o.vx;
            aliY += o.vy;
            aliN++;
          }
          if (d2 < cohR2) {
            cohX += o.x;
            cohY += o.y;
            cohN++;
          } else if (d2 < rallyR2) {
            ralX += o.x;
            ralY += o.y;
            ralN++;
          }
        }

        let fx = 0;
        let fy = 0;

        // 1. Separation
        if (sepN > 0) {
          const sl = Math.hypot(sepX, sepY) || 1;
          fx += (sepX / sl) * p.maxSpeed * p.sepWeight;
          fy += (sepY / sl) * p.maxSpeed * p.sepWeight;
        }

        // 2. Alignment (match squad heading)
        if (aliN > 0) {
          aliX /= aliN;
          aliY /= aliN;
          const al = Math.hypot(aliX, aliY) || 1;
          const desX = (aliX / al) * p.maxSpeed;
          const desY = (aliY / al) * p.maxSpeed;
          fx += (desX - b.vx) * p.alignWeight;
          fy += (desY - b.vy) * p.alignWeight;
        }

        // 3. Cohesion (band together!)
        if (cohN > 0) {
          const cx = cohX / cohN - b.x;
          const cy = cohY / cohN - b.y;
          const cl = Math.hypot(cx, cy) || 1;
          const desX = (cx / cl) * p.maxSpeed;
          const desY = (cy / cl) * p.maxSpeed;
          fx += (desX - b.vx) * p.cohWeight;
          fy += (desY - b.vy) * p.cohWeight;
        } else if (ralN > 0) {
          // Straggler rally: actively seek out nearby bands
          const rx = ralX / ralN - b.x;
          const ry = ralY / ralN - b.y;
          const rl = Math.hypot(rx, ry) || 1;
          fx += ((rx / rl) * p.maxSpeed - b.vx) * p.rallyWeight;
          fy += ((ry / rl) * p.maxSpeed - b.vy) * p.rallyWeight;
        }

        // 4. Organic Wander
        b.wanderAngle += (Math.random() - 0.5) * 3.2 * stepDt;
        fx += Math.cos(b.wanderAngle) * p.maxSpeed * p.wanderWeight;
        fy += Math.sin(b.wanderAngle) * p.maxSpeed * p.wanderWeight;

        // 5. Soft viewport leash (gently curves squad back if they drift offscreen)
        const offX = b.x - viewCenterX;
        const offY = b.y - viewCenterY;
        if (Math.abs(offX) > leashX) {
          const excess = Math.abs(offX) - leashX;
          fx -= Math.sign(offX) * Math.min(220, excess * 1.6);
        }
        if (Math.abs(offY) > leashY) {
          const excess = Math.abs(offY) - leashY;
          fy -= Math.sign(offY) * Math.min(220, excess * 1.6);
        }

        // 6. Terrain Wall / Cliff Avoidance (smooth SDF lookahead)
        if (engine) {
          const spd = Math.hypot(b.vx, b.vy) || 1;
          const lookX = b.x + (b.vx / spd) * 26;
          const lookY = b.y + (b.vy / spd) * 26;
          const ahead = this._nearestSolid(engine, lookX, lookY);
          if (ahead && ahead.sdf < 32) {
            const g = engine.sampleLayerGradient(ahead.layer, lookX, lookY);
            const urgency = Math.max(0, (32 - ahead.sdf) / 32);
            fx += g.nx * p.maxSpeed * p.wallWeight * (0.4 + urgency * 1.6);
            fy += g.ny * p.maxSpeed * p.wallWeight * (0.4 + urgency * 1.6);
          }
        }

        // Clamp steering force
        const fMag = Math.hypot(fx, fy);
        const maxF = b.onIce ? p.maxForce * 0.58 : p.maxForce; // ice is slightly glidier!
        if (fMag > maxF) {
          fx = (fx / fMag) * maxF;
          fy = (fy / fMag) * maxF;
        }

        b.vx += fx * stepDt;
        b.vy += fy * stepDt;

        // Speed clamping (ice gives a fun slight speed boost)
        const spdMax = b.onIce ? p.maxSpeed * 1.28 : p.maxSpeed;
        const spdMin = b.onIce ? p.minSpeed * 1.15 : p.minSpeed;
        let speed = Math.hypot(b.vx, b.vy);
        if (speed > spdMax) {
          b.vx = (b.vx / speed) * spdMax;
          b.vy = (b.vy / speed) * spdMax;
          speed = spdMax;
        } else if (speed < spdMin) {
          const a = speed > 0.1 ? Math.atan2(b.vy, b.vx) : b.wanderAngle;
          b.vx = Math.cos(a) * spdMin;
          b.vy = Math.sin(a) * spdMin;
          speed = spdMin;
        }

        // Integrate position
        b.x += b.vx * stepDt;
        b.y += b.vy * stepDt;

        // Hard collision resolution against solid cliffs/walls
        if (engine) {
          const solid = this._nearestSolid(engine, b.x, b.y);
          if (solid && solid.sdf < 11) {
            const g = engine.sampleLayerGradient(solid.layer, b.x, b.y);
            const push = 11.5 - solid.sdf;
            b.x += g.nx * push;
            b.y += g.ny * push;
            // Slide velocity along cliff tangent
            const vn = b.vx * g.nx + b.vy * g.ny;
            if (vn < 0) {
              b.vx -= g.nx * vn * 1.35;
              b.vy -= g.ny * vn * 1.35;
            }
          }

          // Smoothly track walkable ground elevation (Mesa, Grass, Ice)
          const targetElev = this._sampleWalkableHeight(engine, b.x, b.y);
          b.elev += (targetElev - b.elev) * Math.min(1, stepDt * 14);
          b.onIce = this._isOnIce(engine, b.x, b.y);
        }

        // Smooth 3D yaw rotation toward movement direction
        const targetYaw = Math.atan2(b.vx, b.vy);
        const diff = wrapAngle(targetYaw - b.yaw);
        b.yaw = wrapAngle(b.yaw + diff * Math.min(1, stepDt * 9.5));

        // Animation clock (stride speed scales with movement speed)
        b.phase += stepDt * (0.45 + (speed / p.maxSpeed) * 0.85);
        if (b.thrustTimer > 0) b.thrustTimer = Math.max(0, b.thrustTimer - stepDt);
      }
    }

    /** Render all visible gladiators depth-sorted by ground Y */
    render(ctx, viewW, viewH, camera) {
      const n = this.boids.length;
      if (n === 0) return;

      const zoom = camera.zoom;
      const S = this.params.scale * zoom;
      if (S < 1.2) return; // too tiny when extremely zoomed out

      const pad = S * 4.5;
      const visible = [];
      for (let i = 0; i < n; i++) {
        const b = this.boids[i];
        const sx = camera.x + b.x * zoom;
        const sy = camera.y + (b.y - b.elev) * zoom;
        if (sx < -pad || sx > viewW + pad || sy < -pad || sy > viewH + pad) continue;
        visible.push({ b, sx, sy });
      }

      if (visible.length === 0) return;
      visible.sort((a, c) => a.b.y - c.b.y || a.b.id - c.b.id);

      const pitch = this.params.pitch;
      for (let i = 0; i < visible.length; i++) {
        const { b, sx, sy } = visible[i];
        const speed = Math.hypot(b.vx, b.vy);
        const mode = b.thrustTimer > 0 ? 'thrust' : speed > 14 ? 'walk' : 'idle';
        this.model.render(ctx, sx, sy, S, {
          yaw: b.yaw,
          pitch,
          time: b.phase,
          mode,
          shadow: true,
        });
      }
    }
  }

  global.GladiatorFlock = GladiatorFlock;
})(typeof window !== 'undefined' ? window : globalThis);
