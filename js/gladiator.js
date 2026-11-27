/**
 * 3D Gladiator Bean — procedural 3D sprite model (no image assets).
 *
 * A tiny software 3D renderer: the character is built from shaded ellipsoids, tubes and a leaf-shaped
 * spear tip in real 3D space, rotated by yaw, tilted by a camera pitch, depth-sorted (painter's
 * algorithm) and drawn with soft sphere lighting + dark cartoon outlines to match the terrain style.
 *
 * Model: red-tunic BEAN body, skin face with eyes, bronze crested helmet + cheek guards + nose guard,
 * two arms with bronze bracers & pauldrons, stubby legs with sandals, belt + leather skirt strips,
 * and a long wooden spear with a steel leaf tip.
 *
 * Poses: 'idle' (breathing + blinking), 'walk', 'thrust' (spear attack).
 * Usage: new GladiatorModel().render(ctx, cx, cy, scale, { yaw, pitch, time, mode, shadow })
 *   cx, cy = screen position of the ground point under the character, scale = pixels per model unit
 *   (character is ~2.8 units tall, spear tip reaches ~3.4).
 */
(function (global) {
  'use strict';

  const OUT = '#1d140f';
  const COL = {
    skin: '#f2bb8c',
    red: '#c93a2d',
    bronze: '#d6a041',
    leather: '#80502b',
    strap: '#b97b3e',
    wood: '#9c6532',
    steel: '#dfe5ea',
    white: '#ffffff',
    pupil: '#1d140f',
    mouth: '#7a2c20',
    shoe: '#6e4426',
  };

  // ---- colour helpers (cached so per-frame gradients allocate no new strings) ----
  const shadeCache = new Map();
  function shade(hex, f) {
    const key = hex + '|' + f;
    let v = shadeCache.get(key);
    if (v) return v;
    const n = parseInt(hex.slice(1), 16);
    let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    if (f >= 0) {
      r += (255 - r) * f; g += (255 - g) * f; b += (255 - b) * f;
    } else {
      const k = 1 + f;
      r *= k; g *= k; b *= k;
    }
    v = `rgb(${r | 0},${g | 0},${b | 0})`;
    shadeCache.set(key, v);
    return v;
  }

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const easeInOut = (x) => x * x * (3 - 2 * x);
  const easeOut = (x) => 1 - (1 - x) * (1 - x);

  class GladiatorModel {
    // ------------------------------------------------------------------
    // Animation: returns joint targets in character-local space
    // (x right, y up, z toward the viewer when yaw = 0)
    // ------------------------------------------------------------------
    pose(t, mode) {
      const P = {
        bob: 0, squash: 1, sway: 0, lean: 0,
        footL: { x: -0.3, y: 0.14, z: 0.05 },
        footR: { x: 0.3, y: 0.14, z: 0.05 },
        handL: { x: -0.98, y: 0.86, z: 0.3 },
        handR: { x: 0.95, y: 1.15, z: 0.28 },
        dir: { x: 0.0, y: 1.0, z: 0.12 },
        ahead: 2.1, back: 0.9,
      };

      if (mode === 'walk') {
        const ph = t * 7.5;
        const s = Math.sin(ph), c = Math.cos(ph);
        P.footL.z = 0.05 + 0.34 * s;
        P.footR.z = 0.05 - 0.34 * s;
        P.footL.y = 0.14 + Math.max(0, c) * 0.17;
        P.footR.y = 0.14 + Math.max(0, -c) * 0.17;
        P.bob = Math.abs(s) * 0.075;
        P.sway = Math.sin(ph) * 0.035;
        P.squash = 1 + Math.cos(ph * 2) * 0.012;
        P.handL.z = 0.2 - 0.38 * s;
        P.handR.z = 0.22 + 0.1 * s;
        P.handL.y = 0.86 + Math.abs(s) * 0.06;
        P.handR.y = 1.15 + Math.abs(s) * 0.05;
        P.dir.x = 0.03 * s;
        P.dir.z = 0.12 + 0.04 * s;
      } else if (mode === 'thrust') {
        const T = 1.7;
        const u = (t % T) / T;
        let a;
        if (u < 0.3) a = -0.35 * easeInOut(u / 0.3);
        else if (u < 0.42) a = -0.35 + 1.35 * easeOut((u - 0.3) / 0.12);
        else if (u < 0.7) a = 1;
        else a = 1 - easeInOut((u - 0.7) / 0.3);
        const tilt = clamp(a, 0, 1);
        P.dir = { x: 0, y: 1 - 0.88 * tilt, z: 0.12 + 0.88 * tilt + Math.min(0, a) * 0.5 };
        P.handR = { x: 0.93 - 0.1 * tilt, y: 1.15 - 0.12 * tilt, z: 0.28 + a * 0.8 };
        P.handL = { x: -0.98 + 0.12 * tilt, y: 0.86 + 0.15 * tilt, z: 0.3 + 0.25 * tilt };
        P.lean = a * 0.13;
        P.bob = -0.05 * tilt;
        P.footL.z = 0.05 + 0.32 * tilt;
        P.footR.z = 0.05 - 0.3 * tilt;
        P.back = 0.9 + Math.max(0, -a) * 0.2;
      } else {
        const br = Math.sin(t * 2.2);
        P.bob = br * 0.025;
        P.squash = 1 + br * 0.02;
        P.handL.y = 0.86 + Math.sin(t * 2.2 + 1.2) * 0.035;
        P.handR.y = 1.15 + br * 0.02;
        P.dir.x = Math.sin(t * 1.1) * 0.035;
      }

      // normalise spear direction
      const d = P.dir, l = Math.hypot(d.x, d.y, d.z);
      d.x /= l; d.y /= l; d.z /= l;
      P.handL.y += P.bob;
      P.handR.y += P.bob;
      return P;
    }

    // ------------------------------------------------------------------
    render(ctx, cx, cy, S, o = {}) {
      const yaw = o.yaw || 0;
      const pitch = clamp(o.pitch === undefined ? 0.5 : o.pitch, 0.05, 1.3);
      const t = o.time || 0;
      const mode = o.mode || 'idle';
      const P = this.pose(t, mode);

      const ct = Math.cos(yaw), st = Math.sin(yaw);
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      const outlinePx = Math.max(1.5, S * 0.026);

      const proj = (x, y, z) => {
        const x1 = x * ct + z * st;
        const z1 = -x * st + z * ct;
        return { sx: cx + x1 * S, sy: cy - (y * cp - z1 * sp) * S, d: z1 * cp + y * sp };
      };

      const items = [];
      let n = 0;

      const ell = (x, y, z, rx, ry, rz, color, bias = 0, depth = null) => {
        const p = proj(x, y, z);
        const hx = Math.hypot(rx * ct, rz * st);
        const hd = Math.hypot(rx * st, rz * ct);
        const vy = Math.hypot(ry * cp, hd * sp);
        items.push({ k: 0, d: (depth === null ? p.d : depth) + bias, i: n++, sx: p.sx, sy: p.sy, a: hx * S, b: vy * S, color });
      };
      const tube = (p0, p1, w, color, depth = null, bias = 0) => {
        const a = proj(p0[0], p0[1], p0[2]);
        const b = proj(p1[0], p1[1], p1[2]);
        items.push({ k: 1, d: (depth === null ? (a.d + b.d) / 2 : depth) + bias, i: n++, x0: a.sx, y0: a.sy, x1: b.sx, y1: b.sy, w: w * S, color });
      };
      const leaf = (base, apex, w, depth) => {
        const a = proj(base[0], base[1], base[2]);
        const b = proj(apex[0], apex[1], apex[2]);
        items.push({ k: 2, d: depth, i: n++, x0: a.sx, y0: a.sy, x1: b.sx, y1: b.sy, w: w * S });
      };
      const curve = (pts3d, w, color, bias = 0) => {
        const pts = pts3d.map((pt) => proj(pt[0], pt[1], pt[2]));
        let dSum = 0;
        for (let m = 0; m < pts.length; m++) dSum += pts[m].d;
        items.push({ k: 3, d: dSum / pts.length + bias, i: n++, pts, w: w * S, color });
      };

      // root offsets (breathing / walking / lunging move the upper body, not the feet)
      const bx = P.sway, by = P.bob, bz = P.lean;
      const blink = (t % 3.8) > 3.64 ? 0.12 : 1;

      // ---- legs & feet ----
      for (const s of [-1, 1]) {
        const f = s < 0 ? P.footL : P.footR;
        tube([s * 0.3 + bx * 0.5, 0.45 + by, bz * 0.4], [f.x, f.y + 0.11, f.z - 0.02], 0.23, COL.skin);
        ell(f.x, f.y, f.z + 0.1, 0.2, 0.13, 0.3, COL.shoe);
      }

      // ---- bean body (red tunic) ----
      const bodyY = 1.15 + by, bodyZ = bz;
      ell(bx, bodyY, bodyZ, 0.72, 0.92 * P.squash, 0.64, COL.red);

      // belt ring + buckle
      for (let k = 0; k < 14; k++) {
        const a = (k / 14) * Math.PI * 2;
        ell(bx + Math.cos(a) * 0.66, 0.78 + by, bodyZ + Math.sin(a) * 0.6, 0.1, 0.1, 0.1, COL.leather);
      }
      ell(bx, 0.78 + by, bodyZ + 0.67, 0.14, 0.12, 0.07, COL.bronze, 0.05);

      // leather skirt strips (pteruges)
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2 + 0.26;
        ell(bx + Math.cos(a) * 0.62, 0.5 + by * 0.8, bodyZ + Math.sin(a) * 0.55, 0.13, 0.22, 0.09, COL.strap);
      }

      // ---- face (skin) + eyes + mouth ----
      ell(bx, 1.5 + by, bodyZ + 0.32, 0.56, 0.46, 0.4, COL.skin);
      for (const s of [-1, 1]) {
        ell(bx + s * 0.21, 1.52 + by, bodyZ + 0.64, 0.095, 0.11 * blink, 0.05, COL.white, 0.02);
        ell(bx + s * 0.21, 1.52 + by, bodyZ + 0.68, 0.05, 0.064 * blink, 0.03, COL.pupil, 0.03);
      }
      tube([bx - 0.1, 1.31 + by, bodyZ + 0.66], [bx + 0.1, 1.31 + by, bodyZ + 0.66], 0.04, COL.mouth, null, 0.04);

      // ---- helmet ----
      ell(bx, 2.08 + by, bodyZ + 0.04, 0.68, 0.48, 0.68, COL.bronze, 0.8);                // dome
      ell(bx, 1.7 + by, bodyZ + 0.04, 0.76, 0.06, 0.76, COL.bronze, 0.8);              // brim
      // smooth continuous arched Roman plume crest + bronze crest holder (front -> back)
      const crestBase = [];
      const plumePts = [];
      for (let k = 0; k <= 12; k++) {
        const u = k / 12;
        const arch = Math.sin(Math.PI * u);
        plumePts.push([bx, 2.34 + by + 0.52 * arch, bodyZ + 0.58 - u * 1.18]);
        if (k >= 2 && k <= 10) {
          crestBase.push([bx, 2.24 + by + 0.34 * arch, bodyZ + 0.52 - u * 1.04]);
        }
      }
      curve(crestBase, 0.11, COL.bronze, 0.83);
      curve(plumePts, 0.23, COL.red, 0.86);
      for (const s of [-1, 1]) {
        ell(bx + s * 0.6, 1.5 + by, bodyZ + 0.32, 0.1, 0.26, 0.2, COL.bronze, 0.04);   // cheek guards
      }
      ell(bx, 1.43 + by, bodyZ + 0.72, 0.07, 0.07, 0.07, '#e39b6c', 0.06);             // nose

      // ---- arms ----
      const arm = (s, hand, isSpear) => {
        const sh = [bx + s * 0.68, 1.4 + by, bodyZ];
        const hd = [hand.x, hand.y, hand.z];
        const el = [
          (sh[0] + hd[0]) / 2 + s * 0.13,
          (sh[1] + hd[1]) / 2 - 0.14,
          (sh[2] + hd[2]) / 2 - 0.07,
        ];
        const hp = proj(hd[0], hd[1], hd[2]);
        const dBase = hp.d;
        ell(sh[0] + s * 0.05, sh[1] + 0.04, sh[2], 0.23, 0.2, 0.25, COL.bronze);       // pauldron
        tube(sh, el, 0.24, COL.skin);
        tube(el, hd, 0.21, COL.skin, dBase - 0.04);
        const b0 = [el[0] + (hd[0] - el[0]) * 0.35, el[1] + (hd[1] - el[1]) * 0.35, el[2] + (hd[2] - el[2]) * 0.35];
        const b1 = [el[0] + (hd[0] - el[0]) * 0.88, el[1] + (hd[1] - el[1]) * 0.88, el[2] + (hd[2] - el[2]) * 0.88];
        tube(b0, b1, 0.26, COL.bronze, dBase - 0.035);
        ell(hd[0], hd[1], hd[2], 0.18, 0.18, 0.18, COL.skin, 0, dBase + (isSpear ? 0.03 : 0));
        return dBase;
      };
      arm(-1, P.handL, false);
      const handDepth = arm(1, P.handR, true);

      // ---- spear ----
      const H = P.handR, D = P.dir;
      const base = [H.x - D.x * P.back, H.y - D.y * P.back, H.z - D.z * P.back];
      const top = [H.x + D.x * P.ahead, H.y + D.y * P.ahead, H.z + D.z * P.ahead];
      const apex = [top[0] + D.x * 0.6, top[1] + D.y * 0.6, top[2] + D.z * 0.6];
      tube(base, top, 0.095, COL.wood, handDepth - 0.015);
      ell(base[0], base[1], base[2], 0.075, 0.075, 0.075, COL.bronze, 0, handDepth - 0.012);
      const topP = proj(top[0], top[1], top[2]);
      ell(top[0], top[1], top[2], 0.1, 0.1, 0.1, COL.bronze, 0, topP.d + 0.02);
      leaf(top, apex, 0.24, topP.d + 0.03);

      // ---------------- draw ----------------
      if (o.shadow !== false) {
        const g0 = proj(0, 0, 0);
        const r = 1.2 * S;
        ctx.save();
        ctx.translate(g0.sx, g0.sy);
        ctx.scale(1, Math.max(0.18, sp));
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
        g.addColorStop(0, 'rgba(24,18,12,0.36)');
        g.addColorStop(0.6, 'rgba(24,18,12,0.17)');
        g.addColorStop(1, 'rgba(24,18,12,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      items.sort((a, b) => a.d - b.d || a.i - b.i);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      for (let q = 0; q < items.length; q++) {
        const it = items[q];

        if (it.k === 0) {
          const a = Math.max(1, it.a), b = Math.max(1, it.b);
          ctx.save();
          ctx.translate(it.sx, it.sy);
          ctx.scale(a, b);
          const g = ctx.createRadialGradient(-0.32, -0.4, 0.05, 0, 0, 1.02);
          g.addColorStop(0, shade(it.color, 0.5));
          g.addColorStop(0.3, shade(it.color, 0.14));
          g.addColorStop(0.68, shade(it.color, 0));
          g.addColorStop(1, shade(it.color, -0.4));
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(0, 0, 1, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
          ctx.beginPath();
          ctx.ellipse(it.sx, it.sy, a, b, 0, 0, Math.PI * 2);
          ctx.lineWidth = outlinePx;
          ctx.strokeStyle = OUT;
          ctx.stroke();

        } else if (it.k === 1) {
          const w = Math.max(1.5, it.w);
          const line = (ox, oy, lw, color, alpha) => {
            ctx.globalAlpha = alpha;
            ctx.strokeStyle = color;
            ctx.lineWidth = lw;
            ctx.beginPath();
            ctx.moveTo(it.x0 + ox, it.y0 + oy);
            ctx.lineTo(it.x1 + ox, it.y1 + oy);
            ctx.stroke();
          };
          line(0, 0, w + outlinePx * 2, OUT, 1);
          line(0, 0, w, it.color, 1);
          line(w * 0.2, w * 0.24, w * 0.34, shade(it.color, -0.4), 0.45);
          line(-w * 0.2, -w * 0.24, w * 0.3, shade(it.color, 0.55), 0.6);
          ctx.globalAlpha = 1;

        } else if (it.k === 3) {
          const w = Math.max(1.5, it.w);
          const strokePath = (ox, oy, lw, color, alpha) => {
            ctx.globalAlpha = alpha;
            ctx.strokeStyle = color;
            ctx.lineWidth = lw;
            ctx.beginPath();
            ctx.moveTo(it.pts[0].sx + ox, it.pts[0].sy + oy);
            for (let m = 1; m < it.pts.length; m++) {
              ctx.lineTo(it.pts[m].sx + ox, it.pts[m].sy + oy);
            }
            ctx.stroke();
          };
          strokePath(0, 0, w + outlinePx * 2, OUT, 1);
          strokePath(0, 0, w, it.color, 1);
          strokePath(w * 0.16, w * 0.22, w * 0.36, shade(it.color, -0.4), 0.45);
          strokePath(-w * 0.16, -w * 0.22, w * 0.3, shade(it.color, 0.55), 0.6);
          ctx.globalAlpha = 1;

        } else {
          // spear leaf: lit half + shaded half
          const dx = it.x1 - it.x0, dy = it.y1 - it.y0;
          const len = Math.hypot(dx, dy) || 1;
          const px = (-dy / len) * it.w * 0.5, py = (dx / len) * it.w * 0.5;
          const mx = it.x0 + dx * 0.32, my = it.y0 + dy * 0.32;
          const A = [it.x0, it.y0], L = [mx + px, my + py], Tp = [it.x1, it.y1], R = [mx - px, my - py];
          const poly = (pts, fill) => {
            ctx.beginPath();
            ctx.moveTo(pts[0][0], pts[0][1]);
            for (let m = 1; m < pts.length; m++) ctx.lineTo(pts[m][0], pts[m][1]);
            ctx.closePath();
            ctx.fillStyle = fill;
            ctx.fill();
          };
          poly([A, L, Tp], shade(COL.steel, 0.25));
          poly([A, Tp, R], shade(COL.steel, -0.3));
          ctx.beginPath();
          ctx.moveTo(A[0], A[1]); ctx.lineTo(L[0], L[1]); ctx.lineTo(Tp[0], Tp[1]); ctx.lineTo(R[0], R[1]); ctx.closePath();
          ctx.lineWidth = outlinePx;
          ctx.strokeStyle = OUT;
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(A[0], A[1]);
          ctx.lineTo(Tp[0], Tp[1]);
          ctx.lineWidth = Math.max(1, outlinePx * 0.5);
          ctx.strokeStyle = 'rgba(29,20,15,0.55)';
          ctx.stroke();
        }
      }
    }
  }

  global.GladiatorModel = GladiatorModel;
})(typeof window !== 'undefined' ? window : globalThis);
