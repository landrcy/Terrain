/**
 * Deterministic seeded PRNG & smooth 2D value/FBM noise
 * Used for organic rocky contours and procedural scene generation.
 */
(function (global) {
  'use strict';

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  class Noise2D {
    constructor(seed = 1337) {
      this.perm = new Uint8Array(512);
      this.vals = new Float32Array(256);
      const rand = mulberry32(seed);
      const p = new Uint8Array(256);
      for (let i = 0; i < 256; i++) {
        p[i] = i;
        this.vals[i] = rand() * 2 - 1;
      }
      for (let i = 255; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        const tmp = p[i];
        p[i] = p[j];
        p[j] = tmp;
      }
      for (let i = 0; i < 512; i++) {
        this.perm[i] = p[i & 255];
      }
    }

    _hash(ix, iy) {
      return this.perm[(this.perm[ix & 255] + (iy & 255)) & 255];
    }

    sample(x, y) {
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const fx = x - ix;
      const fy = y - iy;

      // Quintic smoothstep for C2 continuity (no grid creases)
      const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
      const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);

      const v00 = this.vals[this._hash(ix, iy)];
      const v10 = this.vals[this._hash(ix + 1, iy)];
      const v01 = this.vals[this._hash(ix, iy + 1)];
      const v11 = this.vals[this._hash(ix + 1, iy + 1)];

      const nx0 = v00 + (v10 - v00) * u;
      const nx1 = v01 + (v11 - v01) * u;
      return nx0 + (nx1 - nx0) * v;
    }

    fbm(x, y, octaves = 3, lacunarity = 2.05, gain = 0.5) {
      let sum = 0;
      let amp = 1;
      let freq = 1;
      let norm = 0;
      for (let i = 0; i < octaves; i++) {
        sum += this.sample(x * freq, y * freq) * amp;
        norm += amp;
        amp *= gain;
        freq *= lacunarity;
      }
      return sum / norm;
    }
  }

  global.TerrainNoise = {
    mulberry32,
    Noise2D,
  };
})(window);
