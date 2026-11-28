/**
 * Infinite Dirt World — WebGL 3D Freecam Mode (Press U)
 *
 * Uses the EXACT rendered 2D world textures (Voronoi stone/basalt, Desert ripples,
 * Mesa strata, Grass/Dark Forest, Snow, & crisp cartoon outlines) projected onto
 * crisp stepped 3D terrain plateaus + cliff-wall shading + animated blob water!
 */
(function (global) {
  'use strict';

  const MESH_RES = 180;         // Crisp stepped plateaus & vertical cliffs
  const MESH_SPAN = 2304;       // 6 x 6 chunks (2,304 world units across)
  const TEX_SIZE = 1024;        // High-res 1:1 2D texture atlas projected onto 3D mesh!
  const REBUILD_DIST = 480;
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

  const TERRAIN_VS = `
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute vec3 aWallCol;
    attribute vec2 aUV;
    uniform mat4 uVP;
    varying vec3 vNorm;
    varying vec3 vWallCol;
    varying vec2 vUV;
    varying vec3 vWorldPos;
    void main() {
      vNorm = aNorm;
      vWallCol = aWallCol;
      vUV = aUV;
      vWorldPos = aPos;
      gl_Position = uVP * vec4(aPos, 1.0);
    }
  `;

  const TERRAIN_FS = `
    precision mediump float;
    uniform sampler2D uTex;
    uniform vec3 uCamPos;
    uniform vec3 uFogCol;
    varying vec3 vNorm;
    varying vec3 vWallCol;
    varying vec2 vUV;
    varying vec3 vWorldPos;
    void main() {
      vec3 N = normalize(vNorm);
      vec3 sunDir = normalize(vec3(-0.58, 0.76, -0.44));
      float ndl = max(dot(N, sunDir), 0.0);

      // Exact 2D world texture projected on top plateaus; crisp shaded cliff walls on steep sides!
      vec3 topCol = texture2D(uTex, vUV).rgb;
      float slope = 1.0 - clamp(N.y, 0.0, 1.0);
      float isWall = smoothstep(0.18, 0.44, slope);

      // Subtle vertical strata/column detail on 3D cliff walls
      float colCrack = smoothstep(0.75, 0.98, abs(sin(vWorldPos.x * 0.28 + vWorldPos.z * 0.28)));
      float strata = sin(vWorldPos.y * 0.45) * 0.06;
      vec3 wallCol = vWallCol * (0.86 + strata - colCrack * 0.14);

      vec3 baseCol = mix(topCol, wallCol, isWall);
      // Stylized sunlight (keep top plateaus crisp & faithful to 2D, stronger directional contrast on cliffs!)
      float shade = mix(0.84 + 0.24 * ndl, 0.56 + 0.56 * ndl, isWall);
      vec3 lit = baseCol * shade;

      // Crisp dark cartoon rim line right at plateau cliff edges
      float rim = smoothstep(0.14, 0.24, slope) * (1.0 - smoothstep(0.28, 0.40, slope));
      lit = mix(lit, lit * 0.42, rim * 0.55);

      float dist = length(vWorldPos - uCamPos);
      float fog = clamp((dist - 700.0) / 980.0, 0.0, 1.0);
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
      // Drifting organic water blobs matching the 2D lake animation!
      vec2 p = vWorldPos.xz * 0.014;
      float b1 = sin(p.x + uTime * 0.45) * cos(p.y - uTime * 0.32);
      float b2 = sin(p.x * 1.7 - uTime * 0.38 + p.y * 1.3) * cos(p.y * 1.5 + uTime * 0.41);
      float blob = smoothstep(-0.35, 0.65, b1 * 0.6 + b2 * 0.5);
      vec3 deepCol = vec3(0.08, 0.38, 0.58);
      vec3 blobCol = vec3(0.24, 0.74, 0.88);
      vec3 col = mix(deepCol, blobCol, blob);
      float dist = length(vWorldPos - uCamPos);
      float fog = clamp((dist - 700.0) / 980.0, 0.0, 1.0);
      gl_FragColor = vec4(mix(col, uFogCol, fog * fog), 0.76);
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
      this.progTerrain = null;
      this.progWater = null;
      this.vboTerrain = null;
      this.vboWater = null;
      this.texTerrain = null;
      this.triVertCount = 0;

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
      this.progTerrain = createProgram(gl, TERRAIN_VS, TERRAIN_FS);
      this.progWater = createProgram(gl, WATER_VS, WATER_FS);
      this.vboTerrain = gl.createBuffer();
      this.vboWater = gl.createBuffer();
      this.texTerrain = gl.createTexture();
      return !!(this.progTerrain && this.progWater);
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

      window.addEventListener('keyup', (e) => {
        this.keys.delete(e.key.toLowerCase());
      });

      window.addEventListener('resize', () => {
        if (this.active) this._resize();
      });
    }

    _resize() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.canvas.width = Math.round(window.innerWidth * dpr);
      this.canvas.height = Math.round(window.innerHeight * dpr);
      if (this.gl) this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }

    _buildMesh(centerX, centerZ) {
      const gl = this.gl;
      if (!gl) return;
      this.meshCenter.x = centerX;
      this.meshCenter.z = centerZ;

      const N = MESH_RES;
      const step = MESH_SPAN / (N - 1);
      const startX = centerX - MESH_SPAN * 0.5;
      const startZ = centerZ - MESH_SPAN * 0.5;
      const hScale = this.api.getHeightScale();

      // 1. Upload the EXACT 2D world texture atlas so 3D looks identical to 2D!
      if (this.api.renderTopTexture) {
        const texCanvas = this.api.renderTopTexture(startX, startZ, MESH_SPAN, TEX_SIZE);
        gl.bindTexture(gl.TEXTURE_2D, this.texTerrain);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texCanvas);
      }

      const heights = new Float32Array(N * N);
      const wallCols = new Float32Array(N * N * 3);

      for (let gz = 0; gz < N; gz++) {
        const wz = startZ + gz * step;
        for (let gx = 0; gx < N; gx++) {
          const wx = startX + gx * step;
          const s = this.api.sample3D(wx, wz, hScale);
          const idx = gz * N + gx;
          heights[idx] = s.y;
          wallCols[idx * 3]     = s.wallR;
          wallCols[idx * 3 + 1] = s.wallG;
          wallCols[idx * 3 + 2] = s.wallB;
        }
      }

      const norms = new Float32Array(N * N * 3);
      for (let gz = 0; gz < N; gz++) {
        const z0 = Math.max(0, gz - 1), z1 = Math.min(N - 1, gz + 1);
        for (let gx = 0; gx < N; gx++) {
          const x0 = Math.max(0, gx - 1), x1 = Math.min(N - 1, gx + 1);
          const dhdx = (heights[gz * N + x1] - heights[gz * N + x0]) / ((x1 - x0) * step);
          const dhdz = (heights[z1 * N + gx] - heights[z0 * N + gx]) / ((z1 - z0) * step);
          let nx = -dhdx, ny = 1.0, nz = -dhdz;
          const nl = Math.hypot(nx, ny, nz) || 1;
          const o = (gz * N + gx) * 3;
          norms[o] = nx / nl; norms[o + 1] = ny / nl; norms[o + 2] = nz / nl;
        }
      }

      // Interleaved [x,y,z, nx,ny,nz, wr,wg,wb, u,v] (11 floats per vertex)
      const quadCount = (N - 1) * (N - 1);
      const verts = new Float32Array(quadCount * 6 * 11);
      let ptr = 0;
      const invNm1 = 1 / (N - 1);

      const pushV = (gx, gz) => {
        const idx = gz * N + gx;
        const o3 = idx * 3;
        verts[ptr++] = startX + gx * step;
        verts[ptr++] = heights[idx];
        verts[ptr++] = startZ + gz * step;
        verts[ptr++] = norms[o3];
        verts[ptr++] = norms[o3 + 1];
        verts[ptr++] = norms[o3 + 2];
        verts[ptr++] = wallCols[o3];
        verts[ptr++] = wallCols[o3 + 1];
        verts[ptr++] = wallCols[o3 + 2];
        verts[ptr++] = gx * invNm1;
        verts[ptr++] = gz * invNm1;
      };

      for (let gz = 0; gz < N - 1; gz++) {
        for (let gx = 0; gx < N - 1; gx++) {
          pushV(gx, gz);
          pushV(gx, gz + 1);
          pushV(gx + 1, gz);
          pushV(gx + 1, gz);
          pushV(gx, gz + 1);
          pushV(gx + 1, gz + 1);
        }
      }

      this.triVertCount = quadCount * 6;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vboTerrain);
      gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);

      const x0 = startX, x1 = startX + MESH_SPAN;
      const z0 = startZ, z1 = startZ + MESH_SPAN;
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
      const proj = mat4Perspective((56 * Math.PI) / 180, aspect, 4, 3200);
      const view = mat4LookAt(
        this.pos.x, this.pos.y, this.pos.z,
        this.pos.x + fx, this.pos.y + fy, this.pos.z + fz
      );
      const vp = mat4Multiply(proj, view);

      // 1. Draw Textured 3D Terrain Mesh
      gl.disable(gl.BLEND);
      gl.useProgram(this.progTerrain);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texTerrain);
      gl.uniform1i(gl.getUniformLocation(this.progTerrain, 'uTex'), 0);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.progTerrain, 'uVP'), false, vp);
      gl.uniform3f(gl.getUniformLocation(this.progTerrain, 'uCamPos'), this.pos.x, this.pos.y, this.pos.z);
      gl.uniform3f(gl.getUniformLocation(this.progTerrain, 'uFogCol'), fogCol[0], fogCol[1], fogCol[2]);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.vboTerrain);
      const stride = 11 * 4;
      const aPos = gl.getAttribLocation(this.progTerrain, 'aPos');
      const aNorm = gl.getAttribLocation(this.progTerrain, 'aNorm');
      const aWallCol = gl.getAttribLocation(this.progTerrain, 'aWallCol');
      const aUV = gl.getAttribLocation(this.progTerrain, 'aUV');
      gl.enableVertexAttribArray(aPos);
      gl.enableVertexAttribArray(aNorm);
      gl.enableVertexAttribArray(aWallCol);
      gl.enableVertexAttribArray(aUV);
      gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, stride, 0);
      gl.vertexAttribPointer(aNorm, 3, gl.FLOAT, false, stride, 12);
      gl.vertexAttribPointer(aWallCol, 3, gl.FLOAT, false, stride, 24);
      gl.vertexAttribPointer(aUV, 2, gl.FLOAT, false, stride, 36);
      gl.drawArrays(gl.TRIANGLES, 0, this.triVertCount);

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
