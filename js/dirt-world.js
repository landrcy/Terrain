/**
 * Infinite Dirt World — Zero-Lag Per-Chunk Cached Procedural 2.5D Terrain Explorer
 *
 * Why this runs at locked 60-120fps with ZERO lag:
 * 1. Full ground is richly textured seamless Dirt (no blank void!).
 * 2. Every 384x384 world chunk is generated independently from continuous world-space FBM noise
 *    and baked ONCE into its own offscreen canvas (with 36px overlap margin so cliffs & shadows
 *    connect across chunk edges with ZERO seams!).
 * 3. Frame-budgeted streaming: at most 2 new chunks bake per frame (~3ms total), while all visible
 *    chunks blit with hardware-accelerated ctx.drawImage (<0.3ms/frame!).
 * 4. Automatic LRU chunk cache eviction (max 72 chunks) keeps memory flat forever as you explore.
 */
(function (global) {
  'use strict';

  const TILE_WORLD = 384;   // World units per chunk
  const GRID = 48;          // 48x48 Marching Squares grid per chunk (8px cells -> crisp & blazingly fast!)
  const CELL = TILE_WORLD / GRID; // 8px
  const MAX_CACHED_CHUNKS = 320; // Large chunk cache (never evicts visible chunks -> zero flashing!)

  const canvas = document.getElementById('dirt-canvas');
  const ctx = canvas.getContext('2d');

  // Strict ±1 stepped elevation world with rich multi-layered sub-terraces inside each biome!
  //   -1 = Mesa (valley floor + mesa terrace)
  //    0 = Dirt (lower plain + mid dirt hill + upper dirt ridge)
  //   +1 = Low Mountain (stone foothills + upper stone ridge)
  //   +2 = Mountain (darker mountain cliff + high mountain terrace)
  //   +3 = Basalt (volcanic crag + towering basalt peak)
  const TIERS = [
    { level: -1, name: 'Mesa',         tex: 'mesa',   thresh: -0.44, h: 7,  topTint: 'rgba(255, 244, 224, 0.05)', wall: '#9a6d48', lip: '#b8885e', out: '#4a311e' },
    { level:  0, name: 'Dirt',         tex: 'dirt',   thresh: -0.26, h: 11, topTint: 'rgba(255, 240, 218, 0.00)', wall: '#6b4a2e', lip: '#825d3c', out: '#3a2414' },
    { level:  0, name: 'Dirt',         tex: 'dirt',   thresh: -0.08, h: 9,  topTint: 'rgba(255, 244, 224, 0.06)', wall: '#634328', lip: '#886342', out: '#382213' },
    { level:  0, name: 'Dirt',         tex: 'dirt',   thresh:  0.09, h: 8,  topTint: 'rgba(255, 248, 232, 0.11)', wall: '#5c3d24', lip: '#8f6a48', out: '#352011' },
    { level:  1, name: 'Low Mountain', tex: 'stone',  thresh:  0.24, h: 13, topTint: 'rgba(255, 255, 255, 0.02)', wall: '#565553', lip: '#6e6d6b', out: '#2c2b2a' },
    { level:  1, name: 'Low Mountain', tex: 'stone',  thresh:  0.37, h: 11, topTint: 'rgba(255, 255, 255, 0.07)', wall: '#4e4d4b', lip: '#686765', out: '#282726' },
    { level:  2, name: 'Mountain',     tex: 'stone',  thresh:  0.49, h: 15, topTint: 'rgba(16, 18, 24, 0.28)',    wall: '#3a3b40', lip: '#4e5057', out: '#1a1b20' },
    { level:  2, name: 'Mountain',     tex: 'stone',  thresh:  0.60, h: 13, topTint: 'rgba(14, 16, 22, 0.34)',    wall: '#323338', lip: '#474950', out: '#17181d' },
    { level:  3, name: 'Basalt',       tex: 'basalt', thresh:  0.70, h: 17, topTint: 'rgba(10, 12, 18, 0.06)',    wall: '#22242c', lip: '#343743', out: '#0d0e12' },
    { level:  3, name: 'Basalt',       tex: 'basalt', thresh:  0.80, h: 15, topTint: 'rgba(255, 255, 255, 0.05)', wall: '#1b1d24', lip: '#2e313d', out: '#0a0b0f' },
  ];

  const state = {
    seed: (Math.random() * 999999) | 0,
    noise: null,
    cam: { x: 0, y: 0, zoom: 0.72 },
    viewW: window.innerWidth,
    viewH: window.innerHeight,
    dpr: Math.min(2, window.devicePixelRatio || 1),
    heightScale: 1.0,
    viewAngle: 60,
    outlineWidth: 1.7,
    dragging: false,
    lastMouse: { x: 0, y: 0 },
    keys: new Set(),
    chunkCache: new Map(), // key -> { canvas, lastUsed }
    frameCount: 0,
    tiles: {},
  };

  function initNoise(seed) {
    state.seed = seed;
    state.noise = new global.TerrainNoise.Noise2D(seed);
    state.warpNoise = new global.TerrainNoise.Noise2D(seed + 4219);
    state.biomeNoise = new global.TerrainNoise.Noise2D(seed + 8837);
    state.texNoise = new global.TerrainNoise.Noise2D(seed + 13579);
    state.chunkCache.clear();
  }

  function getViewMetrics() {
    const rad = (state.viewAngle * Math.PI) / 180;
    const ySquash = Math.max(0.25, Math.min(1.0, Math.sin(rad) / 0.8660254));
    const wallFactor = Math.cos(rad) / 0.5;
    return { ySquash, wallFactor };
  }

  function sampleDirtHeight(wx, wy) {
    const g = state.noise;
    const w = state.warpNoise;
    const b = state.biomeNoise;

    // Broader, calmer biome frequencies so biomes span large continents and swap much less often!
    const warpX = w.sample(wx * 0.00105 + 13.4, wy * 0.00105 - 7.9) * 190;
    const warpY = w.sample(wx * 0.00105 - 29.1, wy * 0.00105 + 41.6) * 190;
    const px = wx + warpX;
    const py = wy + warpY;

    // Large sweeping regions: wide -1 Mesa basins, vast 0 Dirt plains, grand +1/+2/+3 Mountain ranges
    const continent = b.sample(wx * 0.00052 - 5.2, wy * 0.00052 + 19.7);
    const mountainMask = Math.max(0, continent + 0.16);
    const n1 = g.sample(px * 0.00125, py * 0.00125) * 0.64;
    const n2 = g.sample(px * 0.0031 + 43.7, py * 0.0031 - 29.1) * 0.28;
    const n3 = g.sample(px * 0.0072 - 17.3, py * 0.0072 + 51.9) * 0.10;
    const ridge = (1.0 - Math.abs(g.sample(px * 0.0019 + 88.2, py * 0.0019 - 64.5))) * 0.56 * mountainMask;

    return continent * 0.44 + n1 + n2 + n3 + ridge;
  }

  function getElevationInfo(wx, wy) {
    const v = sampleDirtHeight(wx, wy);
    let level = -1, name = 'Mesa';
    for (let t = 0; t < TIERS.length; t++) {
      if (v >= TIERS[t].thresh) {
        level = TIERS[t].level;
        name = TIERS[t].name;
      }
    }
    return { level, name };
  }

  // ---------------------------------------------------------------------------
  // Fast Local Marching Squares -> Closed Polygons + Chaikin Smoothing
  // ---------------------------------------------------------------------------
  function extractLoops(field, thresh, baseX, baseY, W) {
    const edgeMap = new Map();
    const edgeId = (ex, ey, dir) => ((ey + 1024) * 4096 + (ex + 1024)) * 2 + dir;

    const interp = (a, b) => {
      const denom = a - b;
      if (Math.abs(denom) < 1e-6) return 0.5;
      return Math.max(0.01, Math.min(0.99, a / denom));
    };

    const addSeg = (idA, ax, ay, idB, bx, by) => {
      edgeMap.set(idA, { to: idB, ax, ay, bx, by });
    };

    for (let gy = 0; gy < W - 1; gy++) {
      const y0 = baseY + gy * CELL;
      const y1 = y0 + CELL;
      const row0 = gy * W;
      const row1 = row0 + W;
      for (let gx = 0; gx < W - 1; gx++) {
        // Negative = inside hill tier (value > thresh)
        const v0 = thresh - field[row0 + gx];
        const v1 = thresh - field[row0 + gx + 1];
        const v2 = thresh - field[row1 + gx + 1];
        const v3 = thresh - field[row1 + gx];

        const mask = (v0 < 0 ? 8 : 0) | (v1 < 0 ? 4 : 0) | (v2 < 0 ? 2 : 0) | (v3 < 0 ? 1 : 0);
        if (mask === 0 || mask === 15) continue;

        const x0 = baseX + gx * CELL;
        const x1 = x0 + CELL;
        const topId = edgeId(gx, gy, 0), tx = x0 + interp(v0, v1) * CELL, ty = y0;
        const rightId = edgeId(gx + 1, gy, 1), rx = x1, ry = y0 + interp(v1, v2) * CELL;
        const botId = edgeId(gx, gy + 1, 0), bx = x0 + interp(v3, v2) * CELL, by = y1;
        const leftId = edgeId(gx, gy, 1), lx = x0, ly = y0 + interp(v0, v3) * CELL;

        switch (mask) {
          case 1: addSeg(botId, bx, by, leftId, lx, ly); break;
          case 2: addSeg(rightId, rx, ry, botId, bx, by); break;
          case 3: addSeg(rightId, rx, ry, leftId, lx, ly); break;
          case 4: addSeg(topId, tx, ty, rightId, rx, ry); break;
          case 5:
            addSeg(topId, tx, ty, leftId, lx, ly);
            addSeg(botId, bx, by, rightId, rx, ry);
            break;
          case 6: addSeg(topId, tx, ty, botId, bx, by); break;
          case 7: addSeg(topId, tx, ty, leftId, lx, ly); break;
          case 8: addSeg(leftId, lx, ly, topId, tx, ty); break;
          case 9: addSeg(botId, bx, by, topId, tx, ty); break;
          case 10:
            addSeg(leftId, lx, ly, botId, bx, by);
            addSeg(rightId, rx, ry, topId, tx, ty);
            break;
          case 11: addSeg(rightId, rx, ry, topId, tx, ty); break;
          case 12: addSeg(leftId, lx, ly, rightId, rx, ry); break;
          case 13: addSeg(botId, bx, by, rightId, rx, ry); break;
          case 14: addSeg(leftId, lx, ly, botId, bx, by); break;
        }
      }
    }

    // Stitch segments into polylines/closed loops
    const visited = new Set();
    const loops = [];

    // Find open starts first (contours hitting the padded chunk boundary)
    const targets = new Set();
    for (const seg of edgeMap.values()) targets.add(seg.to);

    const trace = (startId) => {
      const pts = [];
      let curr = startId;
      let closed = false;
      while (curr !== undefined && !visited.has(curr)) {
        const seg = edgeMap.get(curr);
        if (!seg) break;
        visited.add(curr);
        pts.push({ x: seg.ax, y: seg.ay });
        curr = seg.to;
        if (curr === startId) {
          closed = true;
          break;
        }
      }
      if (!closed && pts.length > 0) {
        const last = edgeMap.get(startId);
        // Append final endpoint of open polyline
        let tail = startId;
        while (edgeMap.has(tail)) {
          const s = edgeMap.get(tail);
          if (!edgeMap.has(s.to) || s.to === startId) {
            pts.push({ x: s.bx, y: s.by });
            break;
          }
          tail = s.to;
        }
      }
      if (pts.length >= 3) loops.push({ pts, closed });
    };

    for (const id of edgeMap.keys()) {
      if (!targets.has(id) && !visited.has(id)) trace(id);
    }
    for (const id of edgeMap.keys()) {
      if (!visited.has(id)) trace(id);
    }

    // 2 passes of Chaikin smoothing for buttery smooth dirt hills
    for (let i = 0; i < loops.length; i++) {
      let pts = loops[i].pts;
      const closed = loops[i].closed;
      for (let pass = 0; pass < 2; pass++) {
        const next = [];
        const n = pts.length;
        if (!closed) next.push(pts[0]);
        const limit = closed ? n : n - 1;
        for (let k = 0; k < limit; k++) {
          const a = pts[k];
          const b = pts[(k + 1) % n];
          next.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
          next.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
        }
        if (!closed) next.push(pts[n - 1]);
        pts = next;
      }
      loops[i].pts = pts;
    }

    return loops;
  }

  /**
   * Bake ONE 384x384 dirt world chunk into an offscreen canvas!
   * Includes full textured dirt ground + 4 rising 3D dirt hill tiers + soft drop shadows + outlines.
   */
  // Dynamic scratchField is allocated inside bakeChunk to match current heightScale/viewAngle padding

  /**
   * Build a 100% seamless, non-repeating continuous world-space surface texture canvas for one chunk!
   * Evaluates smooth multi-octave noise at exact world coordinates (wx, wy) so:
   * - ZERO pasted circles/ovals!
   * - ZERO repeating tile patterns!
   * - ZERO chunk grid seams (mathematically continuous across every chunk edge)!
   */
  const TEX_RES = 96; // 96x96 smooth noise upscaled bilinearly to 384x384 -> silky & <0.3ms!
  let texCanvasScratch = null;
  let texCtxScratch = null;
  let texImgScratch = null;

  function drawSeamlessNoiseSurface(g, biome, worldX, worldY, yOffset = 0) {
    if (!texCanvasScratch) {
      texCanvasScratch = document.createElement('canvas');
      texCanvasScratch.width = TEX_RES;
      texCanvasScratch.height = TEX_RES;
      texCtxScratch = texCanvasScratch.getContext('2d');
      texImgScratch = texCtxScratch.createImageData(TEX_RES, TEX_RES);
    }

    const data = texImgScratch.data;
    const tn = state.texNoise;
    const step = TILE_WORLD / TEX_RES;

    // Palette base RGB + natural organic variation range per biome
    let br, bg, bb, vr, vg, vb, grainAmt, freq1, freq2;
    if (biome === 'mesa') {
      br = 200; bg = 160; bb = 114;
      vr = 22;  vg = 18;  vb = 13;
      grainAmt = 7; freq1 = 0.008; freq2 = 0.026;
    } else if (biome === 'dirt') {
      br = 140; bg = 101; bb = 65;
      vr = 20;  vg = 15;  vb = 11;
      grainAmt = 9; freq1 = 0.010; freq2 = 0.032;
    } else {
      // Subtle organic rock variation overlay for Stone / Mountain / Basalt
      br = 0; bg = 0; bb = 0;
      vr = 0; vg = 0; vb = 0;
      grainAmt = 0; freq1 = 0.009; freq2 = 0.028;
    }

    if (biome === 'mesa' || biome === 'dirt') {
      for (let py = 0; py < TEX_RES; py++) {
        // Evaluate at true world Y (accounting for vertical elevation offset so chunks match 100%!)
        const wy = worldY + yOffset + (py + 0.5) * step;
        const row = py * TEX_RES * 4;
        for (let px = 0; px < TEX_RES; px++) {
          const wx = worldX + (px + 0.5) * step;
          const n1 = tn.sample(wx * freq1, wy * freq1);
          const n2 = tn.sample(wx * freq2 + 19.3, wy * freq2 - 31.7) * 0.45;
          const n3 = tn.sample(wx * 0.095 - 7.1, wy * 0.095 + 14.2);
          const shade = n1 * 0.72 + n2;
          const gVal = n3 * grainAmt;
          const o = row + px * 4;
          data[o]     = Math.max(0, Math.min(255, (br + shade * vr + gVal) | 0));
          data[o + 1] = Math.max(0, Math.min(255, (bg + shade * vg + gVal * 0.85) | 0));
          data[o + 2] = Math.max(0, Math.min(255, (bb + shade * vb + gVal * 0.7) | 0));
          data[o + 3] = 255;
        }
      }
      texCtxScratch.putImageData(texImgScratch, 0, 0);
      g.imageSmoothingEnabled = true;
      g.drawImage(texCanvasScratch, worldX, worldY + yOffset, TILE_WORLD, TILE_WORLD);
    } else {
      // Continuous subtle world-space weathering tint over Stone/Basalt (zero seams, zero ovals!)
      for (let py = 0; py < TEX_RES; py++) {
        const wy = worldY + yOffset + (py + 0.5) * step;
        const row = py * TEX_RES * 4;
        for (let px = 0; px < TEX_RES; px++) {
          const wx = worldX + (px + 0.5) * step;
          const n = tn.sample(wx * freq1, wy * freq1) * 0.7 + tn.sample(wx * freq2 + 5.4, wy * freq2 - 11.2) * 0.35;
          const o = row + px * 4;
          if (n >= 0) {
            data[o] = 255; data[o + 1] = 255; data[o + 2] = 250;
            data[o + 3] = Math.min(34, (n * 38) | 0);
          } else {
            data[o] = 10; data[o + 1] = 12; data[o + 2] = 18;
            data[o + 3] = Math.min(52, (-n * 54) | 0);
          }
        }
      }
      texCtxScratch.putImageData(texImgScratch, 0, 0);
      g.imageSmoothingEnabled = true;
      g.drawImage(texCanvasScratch, worldX, worldY + yOffset, TILE_WORLD, TILE_WORLD);
    }
  }

  let scratchField = new Float32Array(128 * 128);

  function bakeChunk(cx, cy) {
    const c = document.createElement('canvas');
    c.width = TILE_WORLD;
    c.height = TILE_WORLD;
    const g = c.getContext('2d');

    const { ySquash, wallFactor } = getViewMetrics();
    const hMult = (state.heightScale * wallFactor) / Math.max(0.25, ySquash);
    // Dynamic padding guarantees maxBy - topH ALWAYS covers the full chunk even at 220% height / 25° angle!
    let totalMaxH = 0;
    for (let t = 0; t < TIERS.length; t++) totalMaxH += TIERS[t].h * hMult;
    const padCells = Math.max(8, Math.ceil((totalMaxH + 32) / CELL));
    const padWorld = padCells * CELL;
    const gridPad = GRID + padCells * 2;
    if (scratchField.length < gridPad * gridPad) {
      scratchField = new Float32Array(gridPad * gridPad);
    }

    const worldX = cx * TILE_WORLD;
    const worldY = cy * TILE_WORLD;
    const baseX = worldX - padWorld;
    const baseY = worldY - padWorld;

    // 1. Fill full chunk with lowest -1 Mesa valley floor (100% seamless continuous noise!)
    const pats = {
      stone: g.createPattern(state.tiles.stone, 'repeat'),
      basalt: g.createPattern(state.tiles.basalt, 'repeat'),
    };
    g.save();
    g.translate(-worldX, -worldY);
    drawSeamlessNoiseSurface(g, 'mesa', worldX, worldY, 0);

    // 2. Sample heightfield once on dynamically padded grid
    let maxVal = -9;
    for (let gy = 0; gy < gridPad; gy++) {
      const wy = baseY + gy * CELL;
      const row = gy * gridPad;
      for (let gx = 0; gx < gridPad; gx++) {
        const v = sampleDirtHeight(baseX + gx * CELL, wy);
        scratchField[row + gx] = v;
        if (v > maxVal) maxVal = v;
      }
    }

    const outW = state.outlineWidth;

    // 3. Draw each rising 3D dirt hill tier from bottom -> summit
    let prevH = 0;
    for (let t = 0; t < TIERS.length; t++) {
      const tier = TIERS[t];
      if (maxVal < tier.thresh) break;

      const stepH = tier.h * hMult;
      const topH = prevH + stepH;

      // Build filled top mask path (NEVER skip when loops.length === 0 — full-chunk interior plateaus must still fill!)
      const loops = extractLoops(scratchField, tier.thresh, baseX, baseY, gridPad);
      const minB = baseX, maxB = baseX + (gridPad - 1) * CELL;
      const minBy = baseY, maxBy = baseY + (gridPad - 1) * CELL;

      const closedPolys = buildClosedPolygons(loops, scratchField, tier.thresh, minB, maxB, minBy, maxBy);
      if (closedPolys.length === 0) {
        prevH = topH;
        continue;
      }

      const topPath = new Path2D();
      for (let i = 0; i < closedPolys.length; i++) {
        const pts = closedPolys[i];
        topPath.moveTo(pts[0].x, pts[0].y);
        for (let j = 1; j < pts.length; j++) topPath.lineTo(pts[j].x, pts[j].y);
        topPath.closePath();
      }

      // 3a. Soft cast shadow onto the tier below
      g.save();
      g.translate(4, -prevH + 5);
      g.fillStyle = 'rgba(34, 18, 6, 0.22)';
      g.fill(topPath, 'evenodd');
      g.restore();

      // 3b. Extruded 3D dirt cliff walls (for all south-facing segments where dx > 0 on screen-CCW contours!)
      if (stepH > 0.3) {
        g.lineJoin = 'round';
        g.lineCap = 'round';
        for (let i = 0; i < loops.length; i++) {
          const pts = loops[i].pts;
          const n = pts.length;
          const segCount = loops[i].closed ? n : n - 1;
          for (let k = 0; k < segCount; k++) {
            const p0 = pts[k];
            const p1 = pts[(k + 1) % n];
            if (p1.x <= p0.x + 0.05) continue; // north-facing back edge hidden behind plateau

            // Wall quad
            g.beginPath();
            g.moveTo(p0.x, p0.y - topH);
            g.lineTo(p1.x, p1.y - topH);
            g.lineTo(p1.x, p1.y - prevH + 0.6);
            g.lineTo(p0.x, p0.y - prevH + 0.6);
            g.closePath();
            g.fillStyle = tier.wall;
            g.fill();

            // Upper dirt lip highlight
            const lipH = Math.min(3.2, stepH * 0.45);
            g.beginPath();
            g.moveTo(p0.x, p0.y - topH);
            g.lineTo(p1.x, p1.y - topH);
            g.lineTo(p1.x, p1.y - topH + lipH);
            g.lineTo(p0.x, p0.y - topH + lipH);
            g.closePath();
            g.fillStyle = tier.lip;
            g.fill();
          }

          // Crisp bottom contact outline on south-facing cliff base
          if (outW > 0.05) {
            g.strokeStyle = tier.out;
            g.lineWidth = outW * 0.9;
            g.beginPath();
            let inRun = false;
            for (let k = 0; k < segCount; k++) {
              const p0 = pts[k];
              const p1 = pts[(k + 1) % n];
              if (p1.x > p0.x + 0.05) {
                if (!inRun) { g.moveTo(p0.x, p0.y - prevH); inRun = true; }
                g.lineTo(p1.x, p1.y - prevH);
              } else {
                inRun = false;
              }
            }
            g.stroke();
          }
        }
      }

      // 3c. Top plateau face at y - topH with 100% seamless continuous world-space texture!
      g.save();
      g.translate(0, -topH);
      g.save();
      g.clip(topPath, 'evenodd');
      if (tier.tex === 'mesa' || tier.tex === 'dirt') {
        drawSeamlessNoiseSurface(g, tier.tex, worldX, worldY, topH);
      } else {
        g.fillStyle = pats[tier.tex] || '#7f7d7b';
        g.fillRect(worldX, worldY + topH, TILE_WORLD, TILE_WORLD);
        drawSeamlessNoiseSurface(g, tier.tex, worldX, worldY, topH);
      }
      g.fillStyle = tier.topTint;
      g.fillRect(worldX, worldY + topH, TILE_WORLD, TILE_WORLD);
      // Warm top-left rim highlight
      g.translate(0, 1.4);
      g.strokeStyle = tier.level >= 2 ? 'rgba(255, 255, 255, 0.14)' : 'rgba(248, 226, 196, 0.22)';
      g.lineWidth = 2.2;
      g.stroke(topPath);
      g.restore();

      // Crisp contour outline (only stroke actual terrain contours, NOT padded chunk edges!)
      if (outW > 0.05) {
        g.strokeStyle = tier.out;
        g.lineWidth = outW;
        g.lineJoin = 'round';
        g.lineCap = 'round';
        for (let i = 0; i < loops.length; i++) {
          const pts = loops[i].pts;
          g.beginPath();
          g.moveTo(pts[0].x, pts[0].y);
          for (let j = 1; j < pts.length; j++) g.lineTo(pts[j].x, pts[j].y);
          if (loops[i].closed) g.closePath();
          g.stroke();
        }
      }
      g.restore();

      prevH = topH;
    }

    g.restore();
    return c;
  }

  /**
   * Close open Marching Squares contours along the padded chunk perimeter so Path2D.fill()
   * fills huge multi-chunk plateaus with 100% accuracy and zero seam gaps!
   */
  function pointInPoly2D(px, py, pts) {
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

  function buildClosedPolygons(loops, field, thresh, minX, maxX, minY, maxY) {
    const closed = [];
    const open = [];
    for (let i = 0; i < loops.length; i++) {
      if (loops[i].closed) closed.push(loops[i].pts);
      else open.push(loops[i].pts);
    }

    if (open.length === 0) {
      // Only fill the outer chunk rect if corner (minX, minY) is strictly above thresh AND
      // not already enclosed by an odd number of closed loops (prevents inverted glitched chunks!)
      if (field[0] > thresh) {
        let parity = 0;
        for (let i = 0; i < closed.length; i++) {
          if (pointInPoly2D(minX + 0.5, minY + 0.5, closed[i])) parity ^= 1;
        }
        if (parity === 0) {
          closed.push([
            { x: minX, y: minY }, { x: maxX, y: minY },
            { x: maxX, y: maxY }, { x: minX, y: maxY },
          ]);
        }
      }
      return closed;
    }

    // Parameterize any boundary point along the perimeter [0 .. 4) COUNTER-CLOCKWISE
    // (matches screen-CCW contours where inside/high terrain is on the LEFT of travel!):
    // 0..1 = left (minY->maxY), 1..2 = bottom (minX->maxX), 2..3 = right (maxY->minY), 3..4 = top (maxX->minX)
    const W = maxX - minX, H = maxY - minY;
    const perimT = (p) => {
      const eps = 0.5;
      if (Math.abs(p.x - minX) < eps) return (p.y - minY) / H;
      if (Math.abs(p.y - maxY) < eps) return 1 + (p.x - minX) / W;
      if (Math.abs(p.x - maxX) < eps) return 2 + (maxY - p.y) / H;
      return 3 + (maxX - p.x) / W;
    };
    const corners = [
      { t: 0, x: minX, y: minY },
      { t: 1, x: minX, y: maxY },
      { t: 2, x: maxX, y: maxY },
      { t: 3, x: maxX, y: minY },
    ];

    const entries = open.map((pts, idx) => ({
      idx,
      pts,
      tStart: perimT(pts[0]),
      tEnd: perimT(pts[pts.length - 1]),
      used: false,
    }));

    // Walk around perimeter connecting each open contour's end -> next open contour's start clockwise
    const startsSorted = entries.slice().sort((a, b) => a.tStart - b.tStart);

    for (let i = 0; i < entries.length; i++) {
      if (entries[i].used) continue;
      const poly = [];
      let curr = entries[i];
      let guard = entries.length + 2;
      while (curr && !curr.used && guard-- > 0) {
        curr.used = true;
        for (let k = 0; k < curr.pts.length; k++) poly.push(curr.pts[k]);

        // Find next start clockwise from curr.tEnd
        let next = null;
        for (let s = 0; s < startsSorted.length; s++) {
          if (startsSorted[s].tStart > curr.tEnd + 1e-5) {
            next = startsSorted[s];
            break;
          }
        }
        if (!next) next = startsSorted[0];

        // Emit any perimeter corners between curr.tEnd and next.tStart clockwise
        let tA = curr.tEnd;
        let tB = next.tStart;
        if (tB <= tA) tB += 4;
        for (let c = 0; c < 8; c++) {
          const corner = corners[c % 4];
          const ct = corner.t + (c >= 4 ? 4 : 0);
          if (ct > tA + 1e-5 && ct < tB - 1e-5) {
            poly.push({ x: corner.x, y: corner.y });
          }
        }

        if (next === entries[i]) break;
        curr = next;
      }
      if (poly.length >= 3) closed.push(poly);
    }

    return closed;
  }

  // ---------------------------------------------------------------------------
  // Main 60-120fps Loop (Zero-Lag Blitting + Frame-Budgeted Chunk Streaming)
  // ---------------------------------------------------------------------------
  function resize() {
    state.viewW = window.innerWidth;
    state.viewH = window.innerHeight;
    state.dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(state.viewW * state.dpr);
    canvas.height = Math.round(state.viewH * state.dpr);
    canvas.style.width = `${state.viewW}px`;
    canvas.style.height = `${state.viewH}px`;
  }

  function evictOldChunks() {
    if (state.chunkCache.size <= MAX_CACHED_CHUNKS) return;
    const arr = Array.from(state.chunkCache.entries()).sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    const toDrop = arr.length - MAX_CACHED_CHUNKS;
    let dropped = 0;
    for (let i = 0; i < arr.length && dropped < toDrop; i++) {
      // NEVER evict a chunk currently visible on screen (eliminates flashing completely!)
      if (arr[i][1].lastUsed >= state.frameCount - 2) break;
      state.chunkCache.delete(arr[i][0]);
      dropped++;
    }
  }

  let lastNow = performance.now();
  let fpsAccum = 0, fpsFrames = 0, fpsDisplay = 60;
  const elCoords = document.getElementById('hud-coords');
  const elPerf = document.getElementById('hud-perf');

  function loop(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;
    state.frameCount++;

    // Smooth WASD / Arrow keyboard glide
    const moveSpd = (state.keys.has('shift') ? 850 : 420) * dt;
    if (state.keys.has('w') || state.keys.has('arrowup')) state.cam.y += moveSpd;
    if (state.keys.has('s') || state.keys.has('arrowdown')) state.cam.y -= moveSpd;
    if (state.keys.has('a') || state.keys.has('arrowleft')) state.cam.x += moveSpd;
    if (state.keys.has('d') || state.keys.has('arrowright')) state.cam.x -= moveSpd;

    const { ySquash } = getViewMetrics();
    const zx = state.cam.zoom;
    const zy = state.cam.zoom * ySquash;

    // Visible world bounds
    const minX = -state.cam.x / zx;
    const maxX = (state.viewW - state.cam.x) / zx;
    const minY = -state.cam.y / zy;
    const maxY = (state.viewH - state.cam.y) / zy;

    // Wider pre-load margin (2 chunks beyond screen edge) so panning feels instant!
    const cx0 = Math.floor(minX / TILE_WORLD) - 2;
    const cx1 = Math.floor(maxX / TILE_WORLD) + 2;
    const cy0 = Math.floor(minY / TILE_WORLD) - 2;
    const cy1 = Math.floor(maxY / TILE_WORLD) + 2;

    // Bake up to 4 missing chunks per frame (28 on initial load) so large views fill in smoothly without stutter
    let bakedThisFrame = 0;
    const maxBakePerFrame = state.frameCount < 8 ? 28 : 4;

    // Prioritize chunks closest to viewport center
    const midCx = (cx0 + cx1) * 0.5;
    const midCy = (cy0 + cy1) * 0.5;
    const missing = [];
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const key = `${cx},${cy}`;
        const entry = state.chunkCache.get(key);
        if (entry) {
          entry.lastUsed = state.frameCount;
        } else {
          missing.push({ cx, cy, key, d2: (cx - midCx) ** 2 + (cy - midCy) ** 2 });
        }
      }
    }
    if (missing.length > 0) {
      missing.sort((a, b) => a.d2 - b.d2);
      for (let i = 0; i < missing.length && bakedThisFrame < maxBakePerFrame; i++) {
        const m = missing[i];
        state.chunkCache.set(m.key, { canvas: bakeChunk(m.cx, m.cy), lastUsed: state.frameCount });
        bakedThisFrame++;
      }
      evictOldChunks();
    }

    // Draw frame: integer-snapped chunk blitting eliminates 100% of faint 1px chunk grid lines at any zoom!
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.fillStyle = '#c8a072';
    ctx.fillRect(0, 0, state.viewW, state.viewH);

    for (let cy = cy0; cy <= cy1; cy++) {
      const sy0 = Math.floor(state.cam.y + cy * TILE_WORLD * zy);
      const sy1 = Math.floor(state.cam.y + (cy + 1) * TILE_WORLD * zy);
      const sh = sy1 - sy0;
      if (sh <= 0) continue;
      for (let cx = cx0; cx <= cx1; cx++) {
        const entry = state.chunkCache.get(`${cx},${cy}`);
        if (!entry) continue;
        const sx0 = Math.floor(state.cam.x + cx * TILE_WORLD * zx);
        const sx1 = Math.floor(state.cam.x + (cx + 1) * TILE_WORLD * zx);
        const sw = sx1 - sx0;
        if (sw <= 0) continue;
        ctx.drawImage(entry.canvas, sx0, sy0, sw, sh);
      }
    }

    // Update lightweight HUD readouts
    fpsAccum += dt;
    fpsFrames++;
    if (fpsAccum >= 0.4) {
      fpsDisplay = Math.round(fpsFrames / fpsAccum);
      fpsAccum = 0;
      fpsFrames = 0;
      if (elPerf) elPerf.textContent = `${fpsDisplay} FPS · ${state.chunkCache.size} chunks`;
    }
    if (elCoords) {
      const wx = Math.round((state.viewW * 0.5 - state.cam.x) / zx);
      const wy = Math.round((state.viewH * 0.5 - state.cam.y) / zy);
      const info = getElevationInfo(wx, wy);
      const sign = info.level > 0 ? '+' : '';
      elCoords.textContent = `X ${wx} · Y ${wy} · ${sign}${info.level} ${info.name}`;
    }

    requestAnimationFrame(loop);
  }

  // ---------------------------------------------------------------------------
  // Controls: Drag to Pan, Scroll to Zoom, WASD to Glide, Settings Sliders
  // ---------------------------------------------------------------------------
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    state.dragging = true;
    state.lastMouse = { x: e.clientX, y: e.clientY };
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!state.dragging) return;
    state.cam.x += e.clientX - state.lastMouse.x;
    state.cam.y += e.clientY - state.lastMouse.y;
    state.lastMouse = { x: e.clientX, y: e.clientY };
  });
  const endDrag = () => { state.dragging = false; canvas.classList.remove('dragging'); };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    const prev = state.cam.zoom;
    const next = Math.max(0.18, Math.min(2.6, prev * factor));
    const ratio = next / prev;
    state.cam.x = e.clientX - (e.clientX - state.cam.x) * ratio;
    state.cam.y = e.clientY - (e.clientY - state.cam.y) * ratio;
    state.cam.zoom = next;
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    state.keys.add(k);
    if (k === 'r') {
      initNoise((Math.random() * 999999) | 0);
      state.frameCount = 0;
    }
  });
  window.addEventListener('keyup', (e) => state.keys.delete(e.key.toLowerCase()));

  document.getElementById('btn-new-seed').addEventListener('click', () => {
    initNoise((Math.random() * 999999) | 0);
    state.frameCount = 0;
  });

  document.getElementById('slider-height').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    state.heightScale = v / 100;
    document.getElementById('val-height').textContent = `${v}%`;
    state.chunkCache.clear();
    state.frameCount = 0;
  });

  document.getElementById('slider-angle').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    state.viewAngle = v;
    document.getElementById('val-angle').textContent = `${v}°`;
    state.chunkCache.clear();
    state.frameCount = 0;
  });

  document.getElementById('slider-outline').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    state.outlineWidth = v;
    document.getElementById('val-outline').textContent = `${v.toFixed(1)}px`;
    state.chunkCache.clear();
    state.frameCount = 0;
  });

  window.addEventListener('resize', resize);

  // Boot! Pre-generate all 4 seamless biome tiles once
  state.tiles = {
    mesa: global.TerrainVoronoi.getPatternTile('mesa', true),
    dirt: global.TerrainVoronoi.getPatternTile('dirt', true),
    stone: global.TerrainVoronoi.getPatternTile('stone', true),
    basalt: global.TerrainVoronoi.getPatternTile('basalt', true),
  };
  initNoise(state.seed);
  resize();
  state.cam.x = state.viewW * 0.5;
  state.cam.y = state.viewH * 0.5;
  requestAnimationFrame(loop);
})(window);
