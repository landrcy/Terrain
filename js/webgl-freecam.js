/**
 * Smooth Terrain Studio — WebGL 3D Renderer & Pointer-Lock Freecam (Press U)
 *
 * Features:
 * - Real 1024x1024 GPU Shadow Map (RGBA depth-packed, 3x3 PCF soft shadows — 100% WebGL1 compatible!)
 * - Stylized 3D top-left sunlight, warm/cool hemisphere shading, and cliff-base ambient occlusion
 * - Crisp 3D cartoon rim outlines (rendered as thin 3D ribbons so thickness works on Windows/WebGL!)
 * - Full pointer-lock mouse look + WASD / Space / C / Shift flight controls
 */
(function (global) {
  'use strict';

  const Y_SCALE = 1.65;
  const SHADOW_SIZE = 1024;
  const SUN_DIR = [-0.52, 0.80, -0.45];

  // ---------------------------------------------------------------------------
  // Minimal 4x4 Matrix Math (Column-Major for WebGL)
  // ---------------------------------------------------------------------------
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

  function mat4Ortho(l, r, b, t, n, f) {
    const lr = 1 / (l - r);
    const bt = 1 / (b - t);
    const nf = 1 / (n - f);
    return new Float32Array([
      -2 * lr, 0, 0, 0,
      0, -2 * bt, 0, 0,
      0, 0, 2 * nf, 0,
      (l + r) * lr, (t + b) * bt, (f + n) * nf, 1,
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

  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  // ---------------------------------------------------------------------------
  // 2D Polygon Simplification & Ear-Clipping Triangulation (with Hole Bridging)
  // ---------------------------------------------------------------------------
  function simplifyLoop(pts, minDist = 3.2) {
    const n = pts.length;
    if (n <= 4) return pts.slice();
    const out = [pts[0]];
    const d2Min = minDist * minDist;
    for (let i = 1; i < n; i++) {
      const prev = out[out.length - 1];
      const dx = pts[i].x - prev.x;
      const dy = pts[i].y - prev.y;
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
    for (let i = 1; i < hole.length; i++) {
      if (hole[i].x > hole[hIdx].x) hIdx = i;
    }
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
        const a = pts[(i - 1 + n) % n];
        const b = pts[i];
        const c = pts[(i + 1) % n];
        const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        if (cross <= 1e-5) continue;
        let hasInside = false;
        for (let k = 0; k < n; k++) {
          if (k === i || k === (i - 1 + n) % n || k === (i + 1) % n) continue;
          const p = pts[k];
          if (pointInTri(p.x, p.y, a.x, a.y, b.x, b.y, c.x, c.y)) {
            hasInside = true;
            break;
          }
        }
        if (!hasInside) {
          tris.push(a, b, c);
          pts.splice(i, 1);
          clipped = true;
          break;
        }
      }
      if (!clipped) {
        tris.push(pts[0], pts[1], pts[2]);
        pts.splice(1, 1);
      }
    }
    if (pts.length === 3) tris.push(pts[0], pts[1], pts[2]);
    return tris;
  }

  function triangulateLoops(rawLoops) {
    const loops = [];
    for (let i = 0; i < rawLoops.length; i++) {
      const s = simplifyLoop(rawLoops[i], 3.5);
      if (s.length >= 3 && Math.abs(signedArea2D(s)) > 8) loops.push(s);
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
          if (areas[j] < bestParentArea) {
            bestParentArea = areas[j];
            parent[i] = j;
          }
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
      for (let h = 0; h < holes.length; h++) {
        outer = bridgeHole(outer, holes[h].pts);
      }
      const tris = earClip(outer);
      for (let k = 0; k < tris.length; k++) allTris.push(tris[k]);
    }
    return allTris;
  }

  // ---------------------------------------------------------------------------
  // GLSL Shaders: Shadow Depth Pass + Main Lit & Shadowed Pass
  // ---------------------------------------------------------------------------
  const SHADOW_VERT = `
    attribute vec3 aPos;
    uniform mat4 uLightMVP;
    void main() {
      gl_Position = uLightMVP * vec4(aPos, 1.0);
    }
  `;

  const SHADOW_FRAG = `
    precision highp float;
    vec4 packDepth(float d) {
      vec4 enc = vec4(1.0, 255.0, 65025.0, 16581375.0) * d;
      enc = fract(enc);
      enc -= enc.yzww * vec4(1.0 / 255.0, 1.0 / 255.0, 1.0 / 255.0, 0.0);
      return enc;
    }
    void main() {
      gl_FragColor = packDepth(gl_FragCoord.z);
    }
  `;

  const MAIN_VERT = `
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute vec2 aUv;
    attribute vec3 aCol;
    uniform mat4 uMVP;
    uniform mat4 uLightMVP;
    varying vec3 vPos;
    varying vec3 vNorm;
    varying vec2 vUv;
    varying vec3 vCol;
    varying vec4 vLightPos;
    void main() {
      vPos = aPos;
      vNorm = aNorm;
      vUv = aUv;
      vCol = aCol;
      vLightPos = uLightMVP * vec4(aPos, 1.0);
      gl_Position = uMVP * vec4(aPos, 1.0);
    }
  `;

  const MAIN_FRAG = `
    precision highp float;
    uniform sampler2D uTex;
    uniform sampler2D uShadowMap;
    uniform float uUseTex;
    uniform float uUnlit;
    uniform float uShadowStrength;
    uniform vec3 uCamPos;
    uniform vec3 uSunDir;
    varying vec3 vPos;
    varying vec3 vNorm;
    varying vec2 vUv;
    varying vec3 vCol;
    varying vec4 vLightPos;

    float unpackDepth(vec4 rgba) {
      return dot(rgba, vec4(1.0, 1.0 / 255.0, 1.0 / 65025.0, 1.0 / 16581375.0));
    }

    float sampleShadow(vec3 proj, float bias) {
      if (proj.x < 0.01 || proj.x > 0.99 || proj.y < 0.01 || proj.y > 0.99 || proj.z > 0.995) {
        return 1.0;
      }
      float texel = 1.0 / ${SHADOW_SIZE}.0;
      float sum = 0.0;
      for (int ox = -1; ox <= 1; ox++) {
        for (int oy = -1; oy <= 1; oy++) {
          vec2 uv = proj.xy + vec2(float(ox), float(oy)) * texel * 1.65;
          float d = unpackDepth(texture2D(uShadowMap, uv));
          sum += (proj.z - bias > d) ? 0.0 : 1.0;
        }
      }
      return sum / 9.0;
    }

    void main() {
      vec3 base = vCol;
      if (uUseTex > 0.5) {
        base *= texture2D(uTex, vUv).rgb;
      }

      vec3 finalCol;
      if (uUnlit > 0.5) {
        // Crisp 3D cartoon outlines
        finalCol = base;
      } else {
        vec3 N = normalize(vNorm);
        vec3 L = normalize(uSunDir);
        float ndl = max(dot(N, L), 0.0);

        // Real 3x3 PCF soft GPU shadows (clean bias avoids surface shadow acne)
        vec3 proj = vLightPos.xyz / vLightPos.w * 0.5 + 0.5;
        float bias = max(0.0048 * (1.0 - ndl), 0.0034);
        float vis = mix(1.0, sampleShadow(proj, bias), uShadowStrength);

        // Warm top-left sunlit face + cool ambient sky/ground bounce
        float hemi = N.y * 0.5 + 0.5;
        vec3 amb = mix(vec3(0.54, 0.59, 0.68), vec3(0.88, 0.89, 0.92), hemi);
        vec3 sun = vec3(1.05, 1.01, 0.93) * ndl * vis * 0.62;
        vec3 shadowTint = mix(vec3(0.76, 0.80, 0.88), vec3(1.0), vis);
        finalCol = base * (amb * 0.62 * shadowTint + sun);
      }

      // Gentle atmospheric horizon fog
      float dist = length(vPos - uCamPos);
      float fog = clamp((dist - 1400.0) / 3800.0, 0.0, 0.85);
      vec3 skyCol = vec3(0.92, 0.95, 0.99);
      gl_FragColor = vec4(mix(finalCol, skyCol, fog), 1.0);
    }
  `;

  class WebGLFreecam {
    constructor(canvas, hudEl) {
      this.canvas = canvas;
      this.hudEl = hudEl;
      this.gl = null;
      this.prog = null;
      this.shadowProg = null;
      this.shadowFbo = null;
      this.shadowTex = null;
      this.lightMVP = new Float32Array(16);
      this.shadowStrength = 0.72;
      this.active = false;
      this.batches = [];
      this.outlineBatch = null;
      this.textures = new Map();
      this.keys = new Set();
      this.cam = { x: 0, y: 220, z: 280, yaw: 0, pitch: -0.52 };
      this.rafId = 0;
      this.lastTime = 0;
      this.dragging = false;
      this.lastMouse = { x: 0, y: 0 };

      this._bindEvents();
    }

    _compileProgram(gl, vSrc, fSrc) {
      const compile = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
          console.error('WebGL shader error:', gl.getShaderInfoLog(s));
        }
        return s;
      };
      const prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, vSrc));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fSrc));
      gl.linkProgram(prog);
      return prog;
    }

    _initGL() {
      if (this.gl) return true;
      const gl = this.canvas.getContext('webgl', { antialias: true, alpha: false });
      if (!gl) return false;
      this.gl = gl;

      this.prog = this._compileProgram(gl, MAIN_VERT, MAIN_FRAG);
      this.loc = {
        aPos: gl.getAttribLocation(this.prog, 'aPos'),
        aNorm: gl.getAttribLocation(this.prog, 'aNorm'),
        aUv: gl.getAttribLocation(this.prog, 'aUv'),
        aCol: gl.getAttribLocation(this.prog, 'aCol'),
        uMVP: gl.getUniformLocation(this.prog, 'uMVP'),
        uLightMVP: gl.getUniformLocation(this.prog, 'uLightMVP'),
        uTex: gl.getUniformLocation(this.prog, 'uTex'),
        uShadowMap: gl.getUniformLocation(this.prog, 'uShadowMap'),
        uUseTex: gl.getUniformLocation(this.prog, 'uUseTex'),
        uUnlit: gl.getUniformLocation(this.prog, 'uUnlit'),
        uShadowStrength: gl.getUniformLocation(this.prog, 'uShadowStrength'),
        uCamPos: gl.getUniformLocation(this.prog, 'uCamPos'),
        uSunDir: gl.getUniformLocation(this.prog, 'uSunDir'),
      };

      this.shadowProg = this._compileProgram(gl, SHADOW_VERT, SHADOW_FRAG);
      this.shadowLoc = {
        aPos: gl.getAttribLocation(this.shadowProg, 'aPos'),
        uLightMVP: gl.getUniformLocation(this.shadowProg, 'uLightMVP'),
      };

      // Create 1024x1024 shadow framebuffer (RGBA color + depth renderbuffer)
      this.shadowTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SHADOW_SIZE, SHADOW_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      const depthRb = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, depthRb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, SHADOW_SIZE, SHADOW_SIZE);

      this.shadowFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.shadowTex, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRb);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      return true;
    }

    _getTexture(key, canvasSource) {
      const gl = this.gl;
      let tex = this.textures.get(key);
      if (tex) return tex;
      tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvasSource);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.generateMipmap(gl.TEXTURE_2D);
      this.textures.set(key, tex);
      return tex;
    }

    invalidateTextures() {
      if (!this.gl) return;
      for (const tex of this.textures.values()) this.gl.deleteTexture(tex);
      this.textures.clear();
    }

    _clearBatches() {
      if (!this.gl) return;
      for (let i = 0; i < this.batches.length; i++) {
        this.gl.deleteBuffer(this.batches[i].vbo);
      }
      this.batches.length = 0;
      if (this.outlineBatch) {
        this.gl.deleteBuffer(this.outlineBatch.vbo);
        this.outlineBatch = null;
      }
    }

    _pushBatch(verts, texKey, texCanvas, castShadow = true) {
      if (verts.length === 0) return;
      const gl = this.gl;
      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
      const tex = texCanvas ? this._getTexture(texKey, texCanvas) : null;
      this.batches.push({ vbo, count: verts.length / 11, tex, castShadow });
    }

    /** Extrude all active terrain layers, 3-tier hills, and 3D outlines, then bake the GPU shadow map */
    buildFromEngine(engine) {
      if (!this._initGL()) return false;
      engine.ensureGeometry();
      this._clearBatches();

      const useTex = engine.params.useTextures;
      const outlineW = engine.params.outlineWidth || 0;
      this.shadowStrength = Math.min(0.92, Math.max(0, (engine.params.shadowOpacity || 0.24) * 3.1));
      const order = global.TerrainVoronoi.LAYER_ORDER;

      const pushV = (arr, x, y, z, nx, ny, nz, u, v, r, g, b) => {
        arr.push(x, y, z, nx, ny, nz, u, v, r, g, b);
      };

      // Track world bounds so the shadow map fits tightly around all sculpted terrain
      let minX = -320, maxX = 320, minZ = -320, maxZ = 320, maxY = 120;
      for (let k = 0; k < order.length; k++) {
        const ly = engine.layers[order[k]];
        if (ly && ly.bbox) {
          if (ly.bbox.minX < minX) minX = ly.bbox.minX;
          if (ly.bbox.maxX > maxX) maxX = ly.bbox.maxX;
          if (ly.bbox.minY < minZ) minZ = ly.bbox.minY;
          if (ly.bbox.maxY > maxZ) maxZ = ly.bbox.maxY;
        }
      }

      // 1. Ground Floor Plane (y = 0, receives shadows, does not cast shadows)
      const F = 6500;
      const floorCol = engine.params.mesaGround
        ? [1, 1, 1]
        : engine.infiniteDirtMode
        ? [0.92, 0.89, 0.84]
        : [0.975, 0.980, 0.990];
      const floorUv = F / 256;
      const floorVerts = [];
      pushV(floorVerts, -F, 0, -F, 0, 1, 0, -floorUv, -floorUv, floorCol[0], floorCol[1], floorCol[2]);
      pushV(floorVerts, -F, 0,  F, 0, 1, 0, -floorUv,  floorUv, floorCol[0], floorCol[1], floorCol[2]);
      pushV(floorVerts,  F, 0,  F, 0, 1, 0,  floorUv,  floorUv, floorCol[0], floorCol[1], floorCol[2]);
      pushV(floorVerts, -F, 0, -F, 0, 1, 0, -floorUv, -floorUv, floorCol[0], floorCol[1], floorCol[2]);
      pushV(floorVerts,  F, 0,  F, 0, 1, 0,  floorUv,  floorUv, floorCol[0], floorCol[1], floorCol[2]);
      pushV(floorVerts,  F, 0, -F, 0, 1, 0,  floorUv, -floorUv, floorCol[0], floorCol[1], floorCol[2]);
      const floorTex = engine.params.mesaGround && useTex ? global.TerrainVoronoi.getPatternTile('mesa', true) : null;
      this._pushBatch(floorVerts, 'mesa', floorTex, false);

      const outlineVerts = [];
      const emitOutlineRim = (pts, areaSign, y, col, w, addBase, yBot) => {
        if (w <= 0.04) return;
        const n = pts.length;
        const hw = w * 0.65;
        const r = col[0], g = col[1], b = col[2];
        for (let i = 0; i < n; i++) {
          const p0 = pts[i];
          const p1 = pts[(i + 1) % n];
          const dx = p1.x - p0.x;
          const dz = p1.y - p0.y;
          const len = Math.hypot(dx, dz) || 1;
          const nx = (dz / len) * areaSign;
          const nz = (-dx / len) * areaSign;

          // Top rim ribbon (horizontal bevel strip sitting +0.28 above top face so zero z-fighting!)
          const ty = y + 0.28;
          const ax = p0.x - nx * hw, az = p0.y - nz * hw;
          const bx = p0.x + nx * hw, bz = p0.y + nz * hw;
          const cx = p1.x + nx * hw, cz = p1.y + nz * hw;
          const ex = p1.x - nx * hw, ez = p1.y - nz * hw;
          pushV(outlineVerts, ax, ty, az, 0, 1, 0, 0, 0, r, g, b);
          pushV(outlineVerts, bx, ty, bz, 0, 1, 0, 0, 0, r, g, b);
          pushV(outlineVerts, cx, ty, cz, 0, 1, 0, 0, 0, r, g, b);
          pushV(outlineVerts, ax, ty, az, 0, 1, 0, 0, 0, r, g, b);
          pushV(outlineVerts, cx, ty, cz, 0, 1, 0, 0, 0, r, g, b);
          pushV(outlineVerts, ex, ty, ez, 0, 1, 0, 0, 0, r, g, b);

          // Base contact rim ribbon where cliff meets ground / lower tier
          if (addBase) {
            const by = yBot + 0.24;
            const bw = hw * 1.15;
            const b0x = p0.x + nx * 0.2, b0z = p0.y + nz * 0.2;
            const b1x = p0.x + nx * (0.2 + bw), b1z = p0.y + nz * (0.2 + bw);
            const b2x = p1.x + nx * (0.2 + bw), b2z = p1.y + nz * (0.2 + bw);
            const b3x = p1.x + nx * 0.2, b3z = p1.y + nz * 0.2;
            pushV(outlineVerts, b0x, by, b0z, 0, 1, 0, 0, 0, r, g, b);
            pushV(outlineVerts, b1x, by, b1z, 0, 1, 0, 0, 0, r, g, b);
            pushV(outlineVerts, b2x, by, b2z, 0, 1, 0, 0, 0, r, g, b);
            pushV(outlineVerts, b0x, by, b0z, 0, 1, 0, 0, 0, r, g, b);
            pushV(outlineVerts, b2x, by, b2z, 0, 1, 0, 0, 0, r, g, b);
            pushV(outlineVerts, b3x, by, b3z, 0, 1, 0, 0, 0, r, g, b);
          }
        }
      };

      const emitCapAndWalls = (loops, yBot, yTop, topVerts, wallVerts, topTint, wallTopCol, wallBotCol, isCookieWall, outCol) => {
        if (yTop > maxY) maxY = yTop;
        const tris = triangulateLoops(loops);
        for (let i = 0; i < tris.length; i += 3) {
          const a = tris[i], b = tris[i + 1], c = tris[i + 2];
          pushV(topVerts, a.x, yTop, a.y, 0, 1, 0, a.x / 512, a.y / 512, topTint[0], topTint[1], topTint[2]);
          pushV(topVerts, c.x, yTop, c.y, 0, 1, 0, c.x / 512, c.y / 512, topTint[0], topTint[1], topTint[2]);
          pushV(topVerts, b.x, yTop, b.y, 0, 1, 0, b.x / 512, b.y / 512, topTint[0], topTint[1], topTint[2]);
        }

        const hasWall = yTop - yBot > 0.25;
        for (let l = 0; l < loops.length; l++) {
          const pts = simplifyLoop(loops[l], 3.5);
          const n = pts.length;
          if (n < 3) continue;
          const areaSign = signedArea2D(pts) >= 0 ? 1 : -1;

          if (outlineW > 0.05 && outCol) {
            emitOutlineRim(pts, areaSign, yTop, outCol, outlineW, hasWall, yBot);
          }

          if (hasWall) {
            let arc = 0;
            for (let i = 0; i < n; i++) {
              const p0 = pts[i];
              const p1 = pts[(i + 1) % n];
              const dx = p1.x - p0.x;
              const dz = p1.y - p0.y;
              const len = Math.hypot(dx, dz) || 1;
              const nx = (dz / len) * areaSign;
              const nz = (-dx / len) * areaSign;
              const u0 = arc / 192;
              const u1 = (arc + len) / 192;
              arc += len;
              const vTop = 0;
              const vBot = (yTop - yBot) / 96;
              // Subtle contact AO darkening at the bottom of every cliff wall
              const tc = isCookieWall ? [0.98, 0.91, 0.82] : wallTopCol;
              const bc = isCookieWall
                ? [0.68, 0.56, 0.44]
                : [wallBotCol[0] * 0.80, wallBotCol[1] * 0.80, wallBotCol[2] * 0.82];

              pushV(wallVerts, p0.x, yTop, p0.y, nx, 0, nz, u0, vTop, tc[0], tc[1], tc[2]);
              pushV(wallVerts, p0.x, yBot, p0.y, nx, 0, nz, u0, vBot, bc[0], bc[1], bc[2]);
              pushV(wallVerts, p1.x, yBot, p1.y, nx, 0, nz, u1, vBot, bc[0], bc[1], bc[2]);

              pushV(wallVerts, p0.x, yTop, p0.y, nx, 0, nz, u0, vTop, tc[0], tc[1], tc[2]);
              pushV(wallVerts, p1.x, yBot, p1.y, nx, 0, nz, u1, vBot, bc[0], bc[1], bc[2]);
              pushV(wallVerts, p1.x, yTop, p1.y, nx, 0, nz, u1, vTop, tc[0], tc[1], tc[2]);
            }
          }
        }
      };

      // 2. Build each terrain layer + its rising 3D hill tiers
      for (let k = 0; k < order.length; k++) {
        const key = order[k];
        const layer = engine.layers[key];
        if (!layer || layer.loops.length === 0) continue;

        const style = global.TerrainVoronoi.STYLES[key];
        const baseH = engine.getLayerHeight(key);
        const yTop = key === 'ice' ? 0.35 : Math.max(0.6, baseH * Y_SCALE);
        const topTex = useTex && style.textureType !== 'matte' ? global.TerrainVoronoi.getPatternTile(key, true) : null;
        const baseRgb = topTex ? [1, 1, 1] : hexToRgb(style.baseColor);
        const wallTopCol = hexToRgb(style.wallColor);
        const wallBotCol = hexToRgb(style.wallBottomColor || style.wallColor);
        const outCol = hexToRgb(style.outlineColor || '#222222');
        const isCookie = key === 'cookie';

        const topVerts = [];
        const wallVerts = [];

        emitCapAndWalls(layer.loops, 0, yTop, topVerts, wallVerts, baseRgb, wallTopCol, wallBotCol, isCookie && useTex, outCol);

        // Rising 3-tier 3D hills
        if (key !== 'ice' && key !== 'cookie' && (engine.params.hillAnomalies || 0) > 0.02 && !engine.params.smoothHills) {
          let prevY = yTop;
          for (let t = 0; t < layer.hillTiers.length; t++) {
            const ht = layer.hillTiers[t];
            const step = engine.getHillTierStep(key, t) * Y_SCALE;
            if (!ht.loops || ht.loops.length === 0 || step <= 0.3) continue;
            const nextY = prevY + step;
            const boost = 1 + (t + 1) * 0.055;
            const tint = [
              Math.min(1.18, baseRgb[0] * boost),
              Math.min(1.18, baseRgb[1] * boost),
              Math.min(1.18, baseRgb[2] * boost),
            ];
            emitCapAndWalls(ht.loops, prevY - 0.5, nextY, topVerts, wallVerts, tint, wallTopCol, wallBotCol, false, outCol);
            prevY = nextY;
          }
        }

        this._pushBatch(topVerts, key, topTex, true);
        const wallTex = isCookie && useTex && global.TerrainVoronoi.getCookieEdgeTile
          ? global.TerrainVoronoi.getCookieEdgeTile()
          : null;
        this._pushBatch(wallVerts, isCookie ? 'cookie_edge' : null, wallTex, true);
      }

      if (outlineVerts.length > 0) {
        const gl = this.gl;
        const vbo = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(outlineVerts), gl.STATIC_DRAW);
        this.outlineBatch = { vbo, count: outlineVerts.length / 11 };
      }

      // 3. Bake tight 1024x1024 GPU Shadow Map from the Sun's perspective!
      this._renderShadowMap((minX + maxX) * 0.5, (minZ + maxZ) * 0.5, Math.max(maxX - minX, maxZ - minZ) * 0.65 + 260, maxY);
      return true;
    }

    _renderShadowMap(cx, cz, radius, maxY) {
      const gl = this.gl;
      const sunDist = Math.max(800, radius * 1.45);
      const sl = Math.hypot(SUN_DIR[0], SUN_DIR[1], SUN_DIR[2]) || 1;
      const sx = cx + (SUN_DIR[0] / sl) * sunDist;
      const sy = maxY * 0.3 + (SUN_DIR[1] / sl) * sunDist;
      const sz = cz + (SUN_DIR[2] / sl) * sunDist;

      const lightView = mat4LookAt(sx, sy, sz, cx, 0, cz);
      const lightProj = mat4Ortho(-radius, radius, -radius, radius, 40, sunDist * 2.6);
      this.lightMVP = mat4Multiply(lightProj, lightView);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
      gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
      gl.clearColor(1, 1, 1, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(this.shadowProg);
      gl.uniformMatrix4fv(this.shadowLoc.uLightMVP, false, this.lightMVP);

      const stride = 11 * 4;
      for (let i = 0; i < this.batches.length; i++) {
        const b = this.batches[i];
        if (!b.castShadow) continue;
        gl.bindBuffer(gl.ARRAY_BUFFER, b.vbo);
        gl.enableVertexAttribArray(this.shadowLoc.aPos);
        gl.vertexAttribPointer(this.shadowLoc.aPos, 3, gl.FLOAT, false, stride, 0);
        gl.drawArrays(gl.TRIANGLES, 0, b.count);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }

    resize() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
      if (this.gl) this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }

    enter(engine, camera2d, viewW, viewH) {
      if (!this.buildFromEngine(engine)) return false;
      this.active = true;
      this.keys.clear();
      this.canvas.classList.add('active');
      if (this.hudEl) this.hudEl.classList.add('active');
      this.resize();

      const zoom = Math.max(0.15, camera2d.zoom || 1);
      const wx = (viewW * 0.5 - camera2d.x) / zoom;
      const wz = (viewH * 0.5 - camera2d.y) / zoom;
      const dist = Math.max(240, Math.min(620, 340 / zoom));
      this.cam.x = wx;
      this.cam.y = dist * 0.68;
      this.cam.z = wz + dist * 0.82;
      this.cam.yaw = 0;
      this.cam.pitch = -0.58;

      if (this.canvas.requestPointerLock) {
        try { this.canvas.requestPointerLock(); } catch (e) { /* user can click canvas */ }
      }

      this.lastTime = performance.now();
      this._loop(this.lastTime);
      return true;
    }

    exit() {
      if (!this.active) return;
      this.active = false;
      this.keys.clear();
      this.dragging = false;
      cancelAnimationFrame(this.rafId);
      this.canvas.classList.remove('active');
      if (this.hudEl) this.hudEl.classList.remove('active');
      if (document.pointerLockElement === this.canvas && document.exitPointerLock) {
        document.exitPointerLock();
      }
    }

    _bindEvents() {
      this.canvas.addEventListener('click', () => {
        if (this.active && document.pointerLockElement !== this.canvas && this.canvas.requestPointerLock) {
          try { this.canvas.requestPointerLock(); } catch (e) { /* ignore */ }
        }
      });

      this.canvas.addEventListener('mousedown', (e) => {
        if (!this.active) return;
        this.dragging = true;
        this.lastMouse = { x: e.clientX, y: e.clientY };
      });
      window.addEventListener('mouseup', () => { this.dragging = false; });

      window.addEventListener('mousemove', (e) => {
        if (!this.active) return;
        let dx = 0, dy = 0;
        if (document.pointerLockElement === this.canvas) {
          dx = e.movementX || 0;
          dy = e.movementY || 0;
        } else if (this.dragging) {
          dx = e.clientX - this.lastMouse.x;
          dy = e.clientY - this.lastMouse.y;
          this.lastMouse = { x: e.clientX, y: e.clientY };
        } else {
          return;
        }
        this.cam.yaw -= dx * 0.0024;
        this.cam.pitch = Math.max(-1.48, Math.min(1.48, this.cam.pitch - dy * 0.0024));
      });

      window.addEventListener('keydown', (e) => {
        if (!this.active) return;
        const k = e.key.toLowerCase();
        if (['w', 'a', 's', 'd', 'q', 'e', 'c', ' ', 'shift'].includes(k)) {
          this.keys.add(k);
          if (k === ' ') e.preventDefault();
        }
      });
      window.addEventListener('keyup', (e) => {
        this.keys.delete(e.key.toLowerCase());
      });
      window.addEventListener('resize', () => {
        if (this.active) this.resize();
      });
    }

    _loop(now) {
      if (!this.active) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
      this.lastTime = now;

      this._stepCamera(dt);
      this._render();
      this.rafId = requestAnimationFrame((t) => this._loop(t));
    }

    _stepCamera(dt) {
      const speed = (this.keys.has('shift') ? 680 : 300) * dt;
      const cp = Math.cos(this.cam.pitch);
      const sp = Math.sin(this.cam.pitch);
      const sy = Math.sin(this.cam.yaw);
      const cy = Math.cos(this.cam.yaw);

      const fx = -sy * cp;
      const fy = sp;
      const fz = -cy * cp;
      const rx = cy;
      const rz = -sy;

      if (this.keys.has('w')) { this.cam.x += fx * speed; this.cam.y += fy * speed; this.cam.z += fz * speed; }
      if (this.keys.has('s')) { this.cam.x -= fx * speed; this.cam.y -= fy * speed; this.cam.z -= fz * speed; }
      if (this.keys.has('d')) { this.cam.x += rx * speed; this.cam.z += rz * speed; }
      if (this.keys.has('a')) { this.cam.x -= rx * speed; this.cam.z -= rz * speed; }
      if (this.keys.has(' ') || this.keys.has('e')) this.cam.y += speed;
      if (this.keys.has('c') || this.keys.has('q')) this.cam.y -= speed;

      if (this.cam.y < 8) this.cam.y = 8;
    }

    _render() {
      const gl = this.gl;
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clearColor(0.92, 0.95, 0.99, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(this.prog);

      const aspect = this.canvas.width / Math.max(1, this.canvas.height);
      const proj = mat4Perspective((58 * Math.PI) / 180, aspect, 2, 12000);
      const cp = Math.cos(this.cam.pitch), sp = Math.sin(this.cam.pitch);
      const sy = Math.sin(this.cam.yaw), cy = Math.cos(this.cam.yaw);
      const view = mat4LookAt(
        this.cam.x, this.cam.y, this.cam.z,
        this.cam.x - sy * cp, this.cam.y + sp, this.cam.z - cy * cp
      );
      const mvp = mat4Multiply(proj, view);

      gl.uniformMatrix4fv(this.loc.uMVP, false, mvp);
      gl.uniformMatrix4fv(this.loc.uLightMVP, false, this.lightMVP);
      gl.uniform3f(this.loc.uCamPos, this.cam.x, this.cam.y, this.cam.z);
      gl.uniform3f(this.loc.uSunDir, SUN_DIR[0], SUN_DIR[1], SUN_DIR[2]);
      gl.uniform1f(this.loc.uShadowStrength, this.shadowStrength);
      gl.uniform1i(this.loc.uTex, 0);
      gl.uniform1i(this.loc.uShadowMap, 1);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);

      const stride = 11 * 4;
      const bindAttribs = (vbo) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.enableVertexAttribArray(this.loc.aPos);
        gl.vertexAttribPointer(this.loc.aPos, 3, gl.FLOAT, false, stride, 0);
        gl.enableVertexAttribArray(this.loc.aNorm);
        gl.vertexAttribPointer(this.loc.aNorm, 3, gl.FLOAT, false, stride, 3 * 4);
        gl.enableVertexAttribArray(this.loc.aUv);
        gl.vertexAttribPointer(this.loc.aUv, 2, gl.FLOAT, false, stride, 6 * 4);
        gl.enableVertexAttribArray(this.loc.aCol);
        gl.vertexAttribPointer(this.loc.aCol, 3, gl.FLOAT, false, stride, 8 * 4);
      };

      // Draw shaded & shadowed terrain batches
      gl.uniform1f(this.loc.uUnlit, 0.0);
      for (let i = 0; i < this.batches.length; i++) {
        const b = this.batches[i];
        bindAttribs(b.vbo);
        if (b.tex) {
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, b.tex);
          gl.uniform1f(this.loc.uUseTex, 1.0);
        } else {
          gl.uniform1f(this.loc.uUseTex, 0.0);
        }
        gl.drawArrays(gl.TRIANGLES, 0, b.count);
      }

      // Draw crisp 3D cartoon outlines
      if (this.outlineBatch) {
        gl.uniform1f(this.loc.uUseTex, 0.0);
        gl.uniform1f(this.loc.uUnlit, 1.0);
        bindAttribs(this.outlineBatch.vbo);
        gl.drawArrays(gl.TRIANGLES, 0, this.outlineBatch.count);
      }
    }
  }

  global.WebGLFreecam = WebGLFreecam;
})(typeof window !== 'undefined' ? window : globalThis);
