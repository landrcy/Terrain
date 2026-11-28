/**
 * Infinite Dirt World — True Extruded 3D Polygon Terrace Freecam (Press U)
 *
 * Uses the exact same crisp architectural style as Smooth Terrain Studio's 3D mode:
 * - Ear-clipped flat 3D plateau polygons (zero staircase grid artifacts!)
 * - Razor-sharp vertical extruded 3D cliff walls with directional sunlight + wall AO
 * - Crisp 3D cartoon rim outline ribbons along every terrace edge
 * - Exact Voronoi stone/basalt tiles + pure flat Desert/Mesa/Grass/Dark Forest textures + Snow
 * - Animated drifting-blob 3D water plane + atmospheric sky horizon fog
 */
(function (global) {
  'use strict';

  const MESH_SPAN = 1920;
  const REBUILD_DIST = 460;
  const WATER_Y = 3.5;

  function mat4Perspective(fovRad, aspect, near, far) {
    const f = 1 / Math.tan(fovRad * 0.5);
    const nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, (2 * far * near) * nf, 0,
    ]);
  }

  function mat4LookAt(ex, ey, ez, tx, ty, tz) {
    let zx = ex - tx, zy = ey - ty, zz = ez - tz;
    const zl = Math.hypot(zx, zy, zz) || 1;
    zx /= zl; zy /= zl; zz /= zl;
    let xx = zz, xy = 0, xz = -zx;
    const xl = Math.hypot(xx, xy, xz) || 1;
    xx /= xl; xy /= xl; xz /= xl;
    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;
    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * ex + xy * ey + xz * ez),
      -(yx * ex + yy * ey + yz * ez),
      -(zx * ex + zy * ey + zz * ez),
      1,
    ]);
  }

  function mat4Multiply(a, b) {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
      out[c * 4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
      out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
      out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // 2D Polygon Simplification & Ear-Clipping Triangulation (with Hole Bridging)
  // ---------------------------------------------------------------------------
  function simplifyLoop(pts, minDist = 6.0) {
    const n = pts.length;
    if (n <= 4) return pts.slice();
    const out = [pts[0]];
    const d2Min = minDist * minDist;
    for (let i = 1; i < n; i++) {
      const prev = out[out.length - 1];
      const dx = pts[i].x - prev.x, dy = pts[i].y - prev.y;
      if (dx * dx + dy * dy >= d2Min) out.push(pts[i]);
    }
    if (out.length > 2) {
      const first = out[0], last = out[out.length - 1];
      if ((first.x - last.x) ** 2 + (first.y - last.y) ** 2 < d2Min * 0.5) out.pop();
    }
    return out.length >= 3 ? out : pts.slice(0, 3);
  }

  function signedArea2D(pts) {
    let a = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      a += (pts[j].x - pts[i].x) * (pts[j].y + pts[i].y);
    }
    return a * 0.5;
  }

  function pointInPoly(px, py, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x, yi = pts[i].y;
      const xj = pts[j].x, yj = pts[j].y;
      if (((yi > py) !== (yj > py)) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  function pointInTri(px, py, ax, ay, bx, by, cx, cy) {
    const v0x = cx - ax, v0y = cy - ay;
    const v1x = bx - ax, v1y = by - ay;
    const v2x = px - ax, v2y = py - ay;
    const dot00 = v0x * v0x + v0y * v0y;
    const dot01 = v0x * v1x + v0y * v1y;
    const dot02 = v0x * v2x + v0y * v2y;
    const dot11 = v1x * v1x + v1y * v1y;
    const dot12 = v1x * v2x + v1y * v2y;
    const inv = 1 / (dot00 * dot11 - dot01 * dot01 || 1e-12);
    const u = (dot11 * dot02 - dot01 * dot12) * inv;
    const v = (dot00 * dot12 - dot01 * dot02) * inv;
    return u >= -1e-5 && v >= -1e-5 && u + v <= 1 + 1e-5;
  }

  function bridgeHole(outer, hole) {
    let hIdx = 0;
    for (let i = 1; i < hole.length; i++) if (hole[i].x > hole[hIdx].x) hIdx = i;
    const hp = hole[hIdx];
    let oIdx = -1, bestD2 = Infinity;
    for (let i = 0; i < outer.length; i++) {
      if (outer[i].x >= hp.x - 1e-3) {
        const d2 = (outer[i].x - hp.x) ** 2 + (outer[i].y - hp.y) ** 2;
        if (d2 < bestD2) { bestD2 = d2; oIdx = i; }
      }
    }
    if (oIdx < 0) {
      for (let i = 0; i < outer.length; i++) {
        const d2 = (outer[i].x - hp.x) ** 2 + (outer[i].y - hp.y) ** 2;
        if (d2 < bestD2) { bestD2 = d2; oIdx = i; }
      }
    }
    const merged = [];
    for (let i = 0; i <= oIdx; i++) merged.push(outer[i]);
    for (let i = 0; i < hole.length; i++) merged.push(hole[(hIdx + i) % hole.length]);
    merged.push(hole[hIdx]);
    merged.push(outer[oIdx]);
    for (let i = oIdx + 1; i < outer.length; i++) merged.push(outer[i]);
    return merged;
  }

  function earClip(poly) {
    const pts = signedArea2D(poly) < 0 ? poly.slice().reverse() : poly.slice();
    const tris = [];
    let guard = pts.length * 4;
    while (pts.length > 3 && guard-- > 0) {
      let clipped = false;
      const n = pts.length;
      for (let i = 0; i < n; i++) {
        const a = pts[(i - 1 + n) % n], b = pts[i], c = pts[(i + 1) % n];
        const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        if (cross <= 1e-5) continue;
        let hasInside = false;
        for (let k = 0; k < n; k++) {
          if (k === i || k === (i - 1 + n) % n || k === (i + 1) % n) continue;
          if (pointInTri(pts[k].x, pts[k].y, a.x, a.y, b.x, b.y, c.x, c.y)) { hasInside = true; break; }
        }
        if (!hasInside) {
          tris.push(a, b, c);
          pts.splice(i, 1);
          clipped = true;
          break;
        }
      }
      if (!clipped) { tris.push(pts[0], pts[1], pts[2]); pts.splice(1, 1); }
    }
    if (pts.length === 3) tris.push(pts[0], pts[1], pts[2]);
    return tris;
  }

  function triangulatePolys(rawPolys) {
    const loops = [];
    for (let i = 0; i < rawPolys.length; i++) {
      const s = simplifyLoop(rawPolys[i], 6.5);
      if (s.length >= 3 && Math.abs(signedArea2D(s)) > 24) loops.push(s);
    }
    if (loops.length === 0) return [];

    const depths = new Int32Array(loops.length);
    const parent = new Int32Array(loops.length).fill(-1);
    const areas = loops.map((l) => Math.abs(signedArea2D(l)));

    for (let i = 0; i < loops.length; i++) {
      const p = loops[i][0];
      let bestParentArea = Infinity;
      for (let j = 0; j < loops.length; j++) {
        if (i === j || areas[j] <= areas[i]) continue;
        if (pointInPoly(p.x, p.y, loops[j])) {
          depths[i]++;
          if (areas[j] < bestParentArea) { bestParentArea = areas[j]; parent[i] = j; }
        }
      }
    }

    const allTris = [];
    for (let i = 0; i < loops.length; i++) {
      if (depths[i] % 2 !== 0) continue;
      let outer = signedArea2D(loops[i]) < 0 ? loops[i].slice().reverse() : loops[i].slice();
      const holes = [];
      for (let h = 0; h < loops.length; h++) {
        if (depths[h] === depths[i] + 1 && parent[h] === i) {
          const hl = signedArea2D(loops[h]) > 0 ? loops[h].slice().reverse() : loops[h].slice();
          let maxX = -Infinity;
          for (let k = 0; k < hl.length; k++) if (hl[k].x > maxX) maxX = hl[k].x;
          holes.push({ pts: hl, maxX });
        }
      }
      holes.sort((a, b) => b.maxX - a.maxX);
      for (let h = 0; h < holes.length; h++) outer = bridgeHole(outer, holes[h].pts);
      const tris = earClip(outer);
      for (let k = 0; k < tris.length; k++) allTris.push(tris[k]);
    }
    return allTris;
  }

  // ---------------------------------------------------------------------------
  // Stylized Crisp Extruded Shaders (matches Smooth Terrain Studio's 3D look!)
  // ---------------------------------------------------------------------------
  const MAIN_VS = `
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute vec2 aUV;
    attribute vec3 aCol;
    uniform mat4 uVP;
    varying vec3 vNorm;
    varying vec2 vUV;
    varying vec3 vCol;
    varying vec3 vWorldPos;
    void main() {
      vNorm = aNorm;
      vUV = aUV;
      vCol = aCol;
      vWorldPos = aPos;
      gl_Position = uVP * vec4(aPos, 1.0);
    }
  `;

  const MAIN_FS = `
    precision mediump float;
    uniform sampler2D uTex;
    uniform float uUseTex;
    uniform float uUnlit;
    uniform vec3 uCamPos;
    uniform vec3 uFogCol;
    varying vec3 vNorm;
    varying vec2 vUV;
    varying vec3 vCol;
    varying vec3 vWorldPos;
    void main() {
      vec3 base = vCol;
      if (uUseTex > 0.5) {
        base *= texture2D(uTex, vUV).rgb;
      }
      vec3 lit;
      if (uUnlit > 0.5) {
        lit = base;
      } else {
        vec3 N = normalize(vNorm);
        vec3 sunDir = normalize(vec3(-0.56, 0.78, -0.44));
        float ndl = max(dot(N, sunDir), 0.0);
        float hemi = N.y * 0.5 + 0.5;
        lit = base * (0.54 + 0.48 * ndl + 0.12 * hemi);
      }
      float dist = length(vWorldPos - uCamPos);
      float fog = clamp((dist - 620.0) / 860.0, 0.0, 1.0);
      gl_FragColor = vec4(mix(lit, uFogCol, fog * fog), 1.0);
    }
  `;

  const WATER_VS = `
    attribute vec3 aPos;
    uniform mat4 uVP;
    varying vec3 vWorldPos;
    void main() {
      vWorldPos = aPos;
      gl_Position = uVP * vec4(aPos, 1.0);
    }
  `;

  const WATER_FS = `
    precision mediump float;
    varying vec3 vWorldPos;
    uniform float uTime;
    uniform vec3 uCamPos;
    uniform vec3 uFogCol;
    void main() {
      vec2 p = vWorldPos.xz * 0.015;
      float b1 = sin(p.x + uTime * 0.45) * cos(p.y - uTime * 0.32);
      float b2 = sin(p.x * 1.7 - uTime * 0.38 + p.y * 1.3) * cos(p.y * 1.5 + uTime * 0.41);
      float blob = smoothstep(-0.35, 0.65, b1 * 0.6 + b2 * 0.5);
      vec3 col = mix(vec3(0.08, 0.38, 0.58), vec3(0.24, 0.74, 0.88), blob);
      float dist = length(vWorldPos - uCamPos);
      float fog = clamp((dist - 620.0) / 860.0, 0.0, 1.0);
      gl_FragColor = vec4(mix(col, uFogCol, fog * fog), 0.82);
    }
  `;

  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error('Freecam shader error:', gl.getShaderInfoLog(sh));
      return null;
    }
    return sh;
  }

  function createProgram(gl, vsSrc, fsSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    const p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.error('Freecam link error:', gl.getProgramInfoLog(p));
      return null;
    }
    return p;
  }

  class DirtFreecam {
    constructor(api) {
      this.api = api;
      this.active = false;
      this.gl = null;
      this.canvas = null;
      this.overlay = null;
      this.progMain = null;
      this.progWater = null;
      this.batches = [];      // [{ vbo, count, tex, useTex, unlit }]
      this.vboWater = null;
      this.texGround = null;
      this.texStone = null;
      this.texBasalt = null;

      this.pos = { x: 0, y: 240, z: 260 };
      this.yaw = 0;
      this.pitch = -0.52;
      this.meshCenter = { x: 0, z: 0 };
      this.keys = new Set();
      this.pointerLocked = false;
      this.rafId = 0;
      this.lastTime = 0;

      this._initDOM();
      this._bindEvents();
    }

    _initDOM() {
      const c = document.createElement('canvas');
      c.id = 'dirt-freecam-canvas';
      c.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:15;display:none;cursor:crosshair;';
      document.body.appendChild(c);
      this.canvas = c;

      const ov = document.createElement('div');
      ov.id = 'dirt-freecam-hud';
      ov.style.cssText = 'position:fixed;inset:0;z-index:16;display:none;pointer-events:none;';
      ov.innerHTML = `
        <div style="position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:14px;height:14px;pointer-events:none;">
          <div style="position:absolute;left:6px;top:0;width:2px;height:14px;background:rgba(255,255,255,0.85);box-shadow:0 0 3px rgba(0,0,0,0.65);"></div>
          <div style="position:absolute;top:6px;left:0;width:14px;height:2px;background:rgba(255,255,255,0.85);box-shadow:0 0 3px rgba(0,0,0,0.65);"></div>
        </div>
        <div style="position:fixed;bottom:22px;left:50%;transform:translateX(-50%);background:rgba(20,24,32,0.82);color:#eef4fa;padding:7px 16px;border-radius:999px;font-size:12px;font-weight:600;backdrop-filter:blur(8px);box-shadow:0 4px 16px rgba(0,0,0,0.28);white-space:nowrap;">
          3D Freecam · Click to look · WASD fly · Space/C up/down · Shift boost · U to exit
        </div>
      `;
      document.body.appendChild(ov);
      this.overlay = ov;
    }

    _initGL() {
      if (this.gl) return true;
      const gl = this.canvas.getContext('webgl', { antialias: true, alpha: false });
      if (!gl) return false;
      this.gl = gl;
      this.progMain = createProgram(gl, MAIN_VS, MAIN_FS);
      this.progWater = createProgram(gl, WATER_VS, WATER_FS);
      this.vboWater = gl.createBuffer();
      this.texGround = gl.createTexture();
      this.texStone = gl.createTexture();
      this.texBasalt = gl.createTexture();
      return !!(this.progMain && this.progWater);
    }

    _uploadTex(tex, source, repeat) {
      const gl = this.gl;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    }

    _bindEvents() {
      this.canvas.addEventListener('click', () => {
        if (this.active && document.pointerLockElement !== this.canvas) {
          this.canvas.requestPointerLock();
        }
      });
      document.addEventListener('pointerlockchange', () => {
        this.pointerLocked = (document.pointerLockElement === this.canvas);
      });
      window.addEventListener('mousemove', (e) => {
        if (!this.active || !this.pointerLocked) return;
        this.yaw -= e.movementX * 0.0024;
        this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - e.movementY * 0.0024));
      });
      window.addEventListener('keydown', (e) => {
        const k = e.key.toLowerCase();
        if (k === 'u' && !e.repeat && document.activeElement.tagName !== 'INPUT') {
          this.toggle();
          return;
        }
        if (this.active) {
          this.keys.add(k);
          if (k === ' ') e.preventDefault();
        }
      });
      window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
      window.addEventListener('resize', () => { if (this.active) this._resize(); });
    }

    _resize() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.canvas.width = Math.round(window.innerWidth * dpr);
      this.canvas.height = Math.round(window.innerHeight * dpr);
      if (this.gl) this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }

    _buildMesh(centerX, centerZ) {
      const gl = this.gl;
      if (!gl || !this.api.buildScene) return;
      this.meshCenter.x = centerX;
      this.meshCenter.z = centerZ;

      // Clear old VBOs
      for (let i = 0; i < this.batches.length; i++) gl.deleteBuffer(this.batches[i].vbo);
      this.batches = [];

      const scene = this.api.buildScene(centerX, centerZ, MESH_SPAN, this.api.getHeightScale());
      this._uploadTex(this.texGround, scene.groundCanvas, false);
      this._uploadTex(this.texStone, scene.stoneCanvas, true);
      this._uploadTex(this.texBasalt, scene.basaltCanvas, true);

      const startX = scene.startX, startZ = scene.startZ, span = scene.span;
      const groundVerts = [];
      const stoneVerts = [];
      const basaltVerts = [];
      const snowVerts = [];
      const wallVerts = [];
      const rimVerts = [];

      const pushV = (arr, x, y, z, nx, ny, nz, u, v, r, g, b) => {
        arr.push(x, y, z, nx, ny, nz, u, v, r, g, b);
      };

      // Base -4 ground slab under everything (sits below water so submerged basins show water!)
      const x0 = startX, x1 = startX + span, z0 = startZ, z1 = startZ + span;
      pushV(groundVerts, x0, 1.0, z0, 0, 1, 0, 0, 0, 0.9, 0.9, 0.9);
      pushV(groundVerts, x0, 1.0, z1, 0, 1, 0, 0, 1, 0.9, 0.9, 0.9);
      pushV(groundVerts, x1, 1.0, z0, 0, 1, 0, 1, 0, 0.9, 0.9, 0.9);
      pushV(groundVerts, x1, 1.0, z0, 0, 1, 0, 1, 0, 0.9, 0.9, 0.9);
      pushV(groundVerts, x0, 1.0, z1, 0, 1, 0, 0, 1, 0.9, 0.9, 0.9);
      pushV(groundVerts, x1, 1.0, z1, 0, 1, 0, 1, 1, 0.9, 0.9, 0.9);

      for (let t = 0; t < scene.tiers.length; t++) {
        const tier = scene.tiers[t];
        const topY = tier.topY;
        const botY = tier.botY;
        const target = tier.tex === 'ground' ? groundVerts
          : tier.tex === 'stone' ? stoneVerts
          : tier.tex === 'basalt' ? basaltVerts
          : snowVerts;

        // Tint matching 2D elevation brightness
        let tr = 1, tg = 1, tb = 1;
        if (tier.level === 3) { tr = 0.72; tg = 0.73; tb = 0.76; }
        else if (tier.level === 5) { tr = 0.86; tg = 0.87; tb = 0.90; }
        else if (tier.tex === 'snow') { tr = 0.95; tg = 0.98; tb = 1.0; }

        // 1. Ear-clipped FLAT top plateau triangles!
        const tris = triangulatePolys(tier.closedPolys);
        const tileScale = tier.tex === 'stone' || tier.tex === 'basalt' ? (1 / 256) : 0;
        for (let i = 0; i < tris.length; i += 3) {
          const a = tris[i], b = tris[i + 1], c = tris[i + 2];
          for (let k = 0; k < 3; k++) {
            const p = k === 0 ? a : k === 1 ? b : c;
            const u = tileScale > 0 ? (p.x - startX) * tileScale : (p.x - startX) / span;
            const v = tileScale > 0 ? (p.y - startZ) * tileScale : (p.y - startZ) / span;
            pushV(target, p.x, topY, p.y, 0, 1, 0, u, v, tr, tg, tb);
          }
        }

        // 2. Razor-sharp vertical extruded 3D cliff walls + 3D cartoon rim outline ribbons!
        const [wr, wg, wb] = tier.wallRgb;
        const [or, og, ob] = tier.outRgb;
        const rimW = 1.65;
        for (let l = 0; l < tier.loops.length; l++) {
          const pts = simplifyLoop(tier.loops[l].pts, 4.5);
          const closed = tier.loops[l].closed;
          const n = pts.length;
          if (n < 2) continue;
          const segCount = closed ? n : n - 1;
          for (let k = 0; k < segCount; k++) {
            const p0 = pts[k], p1 = pts[(k + 1) % n];
            const dx = p1.x - p0.x, dz = p1.y - p0.y;
            const len = Math.hypot(dx, dz) || 1;
            const nx = -dz / len, nz = dx / len;

            // Vertical cliff quad (with subtle base AO darkening at botY!)
            const ao = 0.80;
            pushV(wallVerts, p0.x, topY, p0.y, nx, 0, nz, 0, 0, wr, wg, wb);
            pushV(wallVerts, p1.x, topY, p1.y, nx, 0, nz, 1, 0, wr, wg, wb);
            pushV(wallVerts, p0.x, botY, p0.y, nx, 0, nz, 0, 1, wr * ao, wg * ao, wb * ao);

            pushV(wallVerts, p1.x, topY, p1.y, nx, 0, nz, 1, 0, wr, wg, wb);
            pushV(wallVerts, p1.x, botY, p1.y, nx, 0, nz, 1, 1, wr * ao, wg * ao, wb * ao);
            pushV(wallVerts, p0.x, botY, p0.y, nx, 0, nz, 0, 1, wr * ao, wg * ao, wb * ao);

            // Crisp 3D cartoon rim outline ribbon right along topY
            const rx = nx * rimW, rz = nz * rimW;
            const ry = topY + 0.35;
            pushV(rimVerts, p0.x, ry, p0.y, 0, 1, 0, 0, 0, or, og, ob);
            pushV(rimVerts, p1.x, ry, p1.y, 0, 1, 0, 0, 0, or, og, ob);
            pushV(rimVerts, p0.x - rx, ry, p0.y - rz, 0, 1, 0, 0, 0, or, og, ob);

            pushV(rimVerts, p1.x, ry, p1.y, 0, 1, 0, 0, 0, or, og, ob);
            pushV(rimVerts, p1.x - rx, ry, p1.y - rz, 0, 1, 0, 0, 0, or, og, ob);
            pushV(rimVerts, p0.x - rx, ry, p0.y - rz, 0, 1, 0, 0, 0, or, og, ob);
          }
        }
      }

      const addBatch = (arr, tex, useTex, unlit) => {
        if (arr.length === 0) return;
        const vbo = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(arr), gl.STATIC_DRAW);
        this.batches.push({ vbo, count: arr.length / 11, tex, useTex, unlit });
      };

      addBatch(groundVerts, this.texGround, 1, 0);
      addBatch(stoneVerts, this.texStone, 1, 0);
      addBatch(basaltVerts, this.texBasalt, 1, 0);
      addBatch(snowVerts, null, 0, 0);
      addBatch(wallVerts, null, 0, 0);
      addBatch(rimVerts, null, 0, 1);

      const wy = WATER_Y;
      const wVerts = new Float32Array([
        x0, wy, z0,  x0, wy, z1,  x1, wy, z0,
        x1, wy, z0,  x0, wy, z1,  x1, wy, z1,
      ]);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vboWater);
      gl.bufferData(gl.ARRAY_BUFFER, wVerts, gl.DYNAMIC_DRAW);
    }

    toggle() {
      if (this.active) this.exit();
      else this.enter();
    }

    enter() {
      if (!this._initGL()) return;
      this.active = true;
      this.canvas.style.display = 'block';
      this.overlay.style.display = 'block';
      this._resize();

      const center = this.api.getCenterWorld();
      this.pos.x = center.wx;
      this.pos.z = center.wy + 260;
      this.pos.y = 250;
      this.yaw = 0;
      this.pitch = -0.54;
      this._buildMesh(center.wx, center.wy);

      const btn = document.getElementById('btn-freecam');
      if (btn) btn.classList.add('active');

      this.lastTime = performance.now();
      this._loop(this.lastTime);
    }

    exit() {
      this.active = false;
      if (this.rafId) cancelAnimationFrame(this.rafId);
      if (document.pointerLockElement === this.canvas) document.exitPointerLock();
      this.canvas.style.display = 'none';
      this.overlay.style.display = 'none';
      this.keys.clear();

      this.api.setCenterWorld(this.pos.x, this.pos.z - 120);

      const btn = document.getElementById('btn-freecam');
      if (btn) btn.classList.remove('active');
    }

    _loop(now) {
      if (!this.active) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
      this.lastTime = now;

      const speed = (this.keys.has('shift') ? 680 : 300) * dt;
      const fx = -Math.sin(this.yaw) * Math.cos(this.pitch);
      const fy = Math.sin(this.pitch);
      const fz = -Math.cos(this.yaw) * Math.cos(this.pitch);
      const rx = Math.cos(this.yaw);
      const rz = -Math.sin(this.yaw);

      if (this.keys.has('w') || this.keys.has('arrowup'))    { this.pos.x += fx * speed; this.pos.y += fy * speed; this.pos.z += fz * speed; }
      if (this.keys.has('s') || this.keys.has('arrowdown'))  { this.pos.x -= fx * speed; this.pos.y -= fy * speed; this.pos.z -= fz * speed; }
      if (this.keys.has('d') || this.keys.has('arrowright')) { this.pos.x += rx * speed; this.pos.z += rz * speed; }
      if (this.keys.has('a') || this.keys.has('arrowleft'))  { this.pos.x -= rx * speed; this.pos.z -= rz * speed; }
      if (this.keys.has(' '))  this.pos.y += speed;
      if (this.keys.has('c') || this.keys.has('control')) this.pos.y -= speed;
      this.pos.y = Math.max(12, this.pos.y);

      if (Math.hypot(this.pos.x - this.meshCenter.x, this.pos.z - this.meshCenter.z) > REBUILD_DIST) {
        this._buildMesh(this.pos.x, this.pos.z);
      }

      const gl = this.gl;
      const fogCol = [0.74, 0.86, 0.96];
      gl.clearColor(fogCol[0], fogCol[1], fogCol[2], 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);

      const aspect = this.canvas.width / Math.max(1, this.canvas.height);
      const proj = mat4Perspective((56 * Math.PI) / 180, aspect, 4, 3000);
      const view = mat4LookAt(
        this.pos.x, this.pos.y, this.pos.z,
        this.pos.x + fx, this.pos.y + fy, this.pos.z + fz
      );
      const vp = mat4Multiply(proj, view);

      // 1. Draw all crisp extruded 3D terrace batches
      gl.disable(gl.BLEND);
      gl.useProgram(this.progMain);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.progMain, 'uVP'), false, vp);
      gl.uniform3f(gl.getUniformLocation(this.progMain, 'uCamPos'), this.pos.x, this.pos.y, this.pos.z);
      gl.uniform3f(gl.getUniformLocation(this.progMain, 'uFogCol'), fogCol[0], fogCol[1], fogCol[2]);
      gl.uniform1i(gl.getUniformLocation(this.progMain, 'uTex'), 0);

      const uUseTex = gl.getUniformLocation(this.progMain, 'uUseTex');
      const uUnlit = gl.getUniformLocation(this.progMain, 'uUnlit');
      const aPos = gl.getAttribLocation(this.progMain, 'aPos');
      const aNorm = gl.getAttribLocation(this.progMain, 'aNorm');
      const aUV = gl.getAttribLocation(this.progMain, 'aUV');
      const aCol = gl.getAttribLocation(this.progMain, 'aCol');
      gl.enableVertexAttribArray(aPos);
      gl.enableVertexAttribArray(aNorm);
      gl.enableVertexAttribArray(aUV);
      gl.enableVertexAttribArray(aCol);
      const stride = 11 * 4;

      for (let i = 0; i < this.batches.length; i++) {
        const b = this.batches[i];
        gl.uniform1f(uUseTex, b.useTex);
        gl.uniform1f(uUnlit, b.unlit);
        if (b.tex) {
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, b.tex);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, b.vbo);
        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, stride, 0);
        gl.vertexAttribPointer(aNorm, 3, gl.FLOAT, false, stride, 12);
        gl.vertexAttribPointer(aUV, 2, gl.FLOAT, false, stride, 24);
        gl.vertexAttribPointer(aCol, 3, gl.FLOAT, false, stride, 32);
        gl.drawArrays(gl.TRIANGLES, 0, b.count);
      }

      // 2. Draw Drifting Blob Water Plane
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.useProgram(this.progWater);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.progWater, 'uVP'), false, vp);
      gl.uniform1f(gl.getUniformLocation(this.progWater, 'uTime'), now * 0.001);
      gl.uniform3f(gl.getUniformLocation(this.progWater, 'uCamPos'), this.pos.x, this.pos.y, this.pos.z);
      gl.uniform3f(gl.getUniformLocation(this.progWater, 'uFogCol'), fogCol[0], fogCol[1], fogCol[2]);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.vboWater);
      const wPos = gl.getAttribLocation(this.progWater, 'aPos');
      gl.enableVertexAttribArray(wPos);
      gl.vertexAttribPointer(wPos, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.depthMask(true);

      this.rafId = requestAnimationFrame((t) => this._loop(t));
    }
  }

  global.DirtFreecam = DirtFreecam;
})(window);
