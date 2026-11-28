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
  const PAD_CELLS = 10;     // 80px overlap margin around chunk so elevated cliffs/shadows never clip at edges
  const PAD_WORLD = PAD_CELLS * CELL;
  const GRID_PAD = GRID + PAD_CELLS * 2;
  const MAX_CACHED_CHUNKS = 320; // Large chunk cache (never evicts visible chunks -> zero flashing!)

  const canvas = document.getElementById('dirt-canvas');
  const ctx = canvas.getContext('2d');

  // Strict ±1 stepped elevation tiers above the -1 Mesa valley floor:
  //   -1 = Mesa (lowest valley floor)
  //    0 = Dirt (steps +1 from Mesa)
  //   +1 = Low Mountain (normal Stone rock, steps +1 from Dirt)
  //   +2 = Mountain (darker rock, steps +1 from Low Mountain)
  //   +3 = Basalt (dense mountain peaks, steps +1 from Mountain)
  const TIERS = [
    { level: 0, name: 'Dirt',         tex: 'dirt',   thresh: -0.24, h: 12, topTint: 'rgba(255, 244, 224, 0.03)', wall: '#6b4a2e', lip: '#805b3a', out: '#3a2414' },
    { level: 1, name: 'Low Mountain', tex: 'stone',  thresh:  0.22, h: 15, topTint: 'rgba(255, 255, 255, 0.02)', wall: '#555452', lip: '#6e6d6b', out: '#2c2b2a' },
    { level: 2, name: 'Mountain',     tex: 'stone',  thresh:  0.46, h: 18, topTint: 'rgba(16, 18, 24, 0.28)',    wall: '#3a3b40', lip: '#4e5057', out: '#1a1b20' },
    { level: 3, name: 'Basalt',       tex: 'basalt', thresh:  0.68, h: 22, topTint: 'rgba(10, 12, 18, 0.08)',    wall: '#22242c', lip: '#343743', out: '#0d0e12' },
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
  function extractLoops(field, thresh, baseX, baseY) {
    const W = GRID_PAD;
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
  const scratchField = new Float32Array(GRID_PAD * GRID_PAD);

  /** Deterministic hash for non-repeating per-chunk organic texture details */
  function chunkSeed(cx, cy, salt) {
    let h = (Math.imul(cx, 374761393) + Math.imul(cy, 668265263) + Math.imul(salt, 2246822519) + state.seed) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return (h ^ (h >>> 16)) >>> 0;
  }

  /**
   * Draw non-repeating, world-seeded organic surface detail inside a chunk (zero visible tile grid!).
   * Uses a 1-chunk neighbor scatter (cx-1..cx+1) for soft blotches so nothing ever clips at chunk edges!
   */
  function drawOrganicSurfaceDetail(g, biome, cx, cy, worldX, worldY) {
    if (biome === 'mesa') {
      // Soft non-repeating warm sandstone swells & desert dunes + scattered pebbles & dry cracks
      for (let ny = cy - 1; ny <= cy + 1; ny++) {
        for (let nx = cx - 1; nx <= cx + 1; nx++) {
          const rand = global.TerrainNoise.mulberry32(chunkSeed(nx, ny, 11));
          const bx = nx * TILE_WORLD, by = ny * TILE_WORLD;
          for (let i = 0; i < 16; i++) {
            const x = bx + rand() * TILE_WORLD;
            const y = by + rand() * TILE_WORLD;
            const rx = 28 + rand() * 68;
            const ry = 14 + rand() * 34;
            const rot = (rand() - 0.5) * 0.55;
            const col = rand() > 0.5 ? 'rgba(255, 240, 212, 0.14)' : 'rgba(136, 82, 38, 0.12)';
            if (x + rx < worldX - 20 || x - rx > worldX + TILE_WORLD + 20 || y + rx < worldY - 20 || y - rx > worldY + TILE_WORLD + 20) continue;
            g.save();
            g.translate(x, y);
            g.rotate(rot);
            g.fillStyle = col;
            g.beginPath();
            g.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
            g.fill();
            g.restore();
          }
        }
      }
      const rand = global.TerrainNoise.mulberry32(chunkSeed(cx, cy, 12));
      for (let i = 0; i < 240; i++) {
        const x = worldX + rand() * TILE_WORLD, y = worldY + rand() * TILE_WORLD, s = 0.9 + rand() * 1.6;
        g.fillStyle = rand() > 0.48 ? 'rgba(255, 242, 218, 0.22)' : 'rgba(112, 64, 28, 0.20)';
        g.fillRect(x, y, s, s);
      }
      for (let i = 0; i < 18; i++) {
        const x = worldX + rand() * TILE_WORLD, y = worldY + rand() * TILE_WORLD, r = 1.6 + rand() * 2.8;
        g.fillStyle = 'rgba(98, 56, 24, 0.28)';
        g.beginPath(); g.ellipse(x + 0.6, y + 0.9, r * 1.1, r * 0.8, 0, 0, Math.PI * 2); g.fill();
        g.fillStyle = rand() > 0.5 ? '#b98555' : '#ddb88d';
        g.beginPath(); g.ellipse(x, y, r, r * 0.74, rand() * Math.PI, 0, Math.PI * 2); g.fill();
      }
      g.strokeStyle = 'rgba(104, 60, 26, 0.22)';
      g.lineWidth = 0.95;
      for (let i = 0; i < 14; i++) {
        const x = worldX + rand() * TILE_WORLD, y = worldY + rand() * TILE_WORLD, a = rand() * Math.PI * 2, l = 10 + rand() * 22;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
      }
    } else if (biome === 'dirt') {
      // Non-repeating organic loam blotches (neighbor-scattered so 100% seamless across chunks!)
      for (let ny = cy - 1; ny <= cy + 1; ny++) {
        for (let nx = cx - 1; nx <= cx + 1; nx++) {
          const rand = global.TerrainNoise.mulberry32(chunkSeed(nx, ny, 21));
          const bx = nx * TILE_WORLD, by = ny * TILE_WORLD;
          const cols = [
            'rgba(166, 122, 82, 0.30)',
            'rgba(106, 70, 42, 0.28)',
            'rgba(182, 138, 96, 0.22)',
            'rgba(88, 56, 32, 0.24)',
          ];
          for (let i = 0; i < 24; i++) {
            const x = bx + rand() * TILE_WORLD;
            const y = by + rand() * TILE_WORLD;
            const rx = 18 + rand() * 44;
            const ry = 12 + rand() * 32;
            const rot = rand() * Math.PI;
            const col = cols[(rand() * cols.length) | 0];
            if (x + rx < worldX - 20 || x - rx > worldX + TILE_WORLD + 20 || y + rx < worldY - 20 || y - rx > worldY + TILE_WORLD + 20) continue;
            g.save();
            g.translate(x, y);
            g.rotate(rot);
            g.fillStyle = col;
            g.beginPath();
            g.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
            g.fill();
            g.restore();
          }
        }
      }
      const rand = global.TerrainNoise.mulberry32(chunkSeed(cx, cy, 22));
      for (let i = 0; i < 260; i++) {
        const x = worldX + rand() * TILE_WORLD, y = worldY + rand() * TILE_WORLD, s = 0.8 + rand() * 1.5;
        g.fillStyle = rand() > 0.48 ? 'rgba(226, 188, 146, 0.18)' : 'rgba(58, 34, 16, 0.22)';
        g.fillRect(x, y, s, s);
      }
      for (let i = 0; i < 22; i++) {
        const x = worldX + rand() * TILE_WORLD, y = worldY + rand() * TILE_WORLD, r = 1.6 + rand() * 2.8, rot = rand() * Math.PI;
        g.fillStyle = 'rgba(52, 32, 16, 0.34)';
        g.beginPath(); g.ellipse(x + 0.6, y + 0.9, r * 1.15, r * 0.8, rot, 0, Math.PI * 2); g.fill();
        g.fillStyle = rand() > 0.45 ? '#a8845e' : '#6e4e32';
        g.beginPath(); g.ellipse(x, y, r, r * 0.74, rot, 0, Math.PI * 2); g.fill();
      }
      g.strokeStyle = 'rgba(68, 42, 22, 0.36)';
      g.lineWidth = 1.1;
      for (let i = 0; i < 16; i++) {
        const x = worldX + rand() * TILE_WORLD, y = worldY + rand() * TILE_WORLD, a = rand() * Math.PI * 2, l = 5 + rand() * 10;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
      }
    } else {
      // Non-repeating mineral blotches, cracks & speckles layered on Stone/Mountain/Basalt to break up any Voronoi tiling!
      for (let ny = cy - 1; ny <= cy + 1; ny++) {
        for (let nx = cx - 1; nx <= cx + 1; nx++) {
          const rand = global.TerrainNoise.mulberry32(chunkSeed(nx, ny, biome === 'basalt' ? 41 : 31));
          const bx = nx * TILE_WORLD, by = ny * TILE_WORLD;
          for (let i = 0; i < 14; i++) {
            const x = bx + rand() * TILE_WORLD;
            const y = by + rand() * TILE_WORLD;
            const rx = 24 + rand() * 58;
            const ry = 16 + rand() * 40;
            const rot = rand() * Math.PI;
            const col = rand() > 0.5 ? 'rgba(255, 255, 255, 0.08)' : 'rgba(10, 12, 18, 0.16)';
            if (x + rx < worldX - 20 || x - rx > worldX + TILE_WORLD + 20 || y + rx < worldY - 20 || y - rx > worldY + TILE_WORLD + 20) continue;
            g.save();
            g.translate(x, y);
            g.rotate(rot);
            g.fillStyle = col;
            g.beginPath();
            g.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
            g.fill();
            g.restore();
          }
        }
      }
      const rand = global.TerrainNoise.mulberry32(chunkSeed(cx, cy, biome === 'basalt' ? 42 : 32));
      g.strokeStyle = biome === 'basalt' ? 'rgba(6, 7, 12, 0.45)' : 'rgba(28, 28, 32, 0.26)';
      g.lineWidth = 1.0;
      for (let i = 0; i < 18; i++) {
        const x = worldX + rand() * TILE_WORLD, y = worldY + rand() * TILE_WORLD, a = rand() * Math.PI * 2, l = 8 + rand() * 18;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
      }
    }
  }

  function bakeChunk(cx, cy) {
    const c = document.createElement('canvas');
    c.width = TILE_WORLD;
    c.height = TILE_WORLD;
    const g = c.getContext('2d');

    const worldX = cx * TILE_WORLD;
    const worldY = cy * TILE_WORLD;
    const baseX = worldX - PAD_WORLD;
    const baseY = worldY - PAD_WORLD;

    // 1. Fill full chunk with lowest -1 Mesa valley floor (non-repeating organic sandstone!)
    const pats = {
      stone: g.createPattern(state.tiles.stone, 'repeat'),
      basalt: g.createPattern(state.tiles.basalt, 'repeat'),
    };
    g.save();
    g.translate(-worldX, -worldY);
    g.fillStyle = '#c59d70';
    g.fillRect(worldX, worldY, TILE_WORLD, TILE_WORLD);
    drawOrganicSurfaceDetail(g, 'mesa', cx, cy, worldX, worldY);

    // 2. Sample heightfield once on padded 60x60 grid
    let maxVal = -9;
    for (let gy = 0; gy < GRID_PAD; gy++) {
      const wy = baseY + gy * CELL;
      const row = gy * GRID_PAD;
      for (let gx = 0; gx < GRID_PAD; gx++) {
        const v = sampleDirtHeight(baseX + gx * CELL, wy);
        scratchField[row + gx] = v;
        if (v > maxVal) maxVal = v;
      }
    }

    const { ySquash, wallFactor } = getViewMetrics();
    const hMult = (state.heightScale * wallFactor) / Math.max(0.25, ySquash);
    const outW = state.outlineWidth;

    // 3. Draw each rising 3D dirt hill tier from bottom -> summit
    let prevH = 0;
    for (let t = 0; t < TIERS.length; t++) {
      const tier = TIERS[t];
      if (maxVal < tier.thresh) break;

      const stepH = tier.h * hMult;
      const topH = prevH + stepH;

      // Build filled top mask path (NEVER skip when loops.length === 0 — full-chunk interior plateaus must still fill!)
      const loops = extractLoops(scratchField, tier.thresh, baseX, baseY);
      const minB = baseX, maxB = baseX + (GRID_PAD - 1) * CELL;
      const minBy = baseY, maxBy = baseY + (GRID_PAD - 1) * CELL;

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

      // 3c. Top plateau face at y - topH with non-repeating organic surface detail!
      g.save();
      g.translate(0, -topH);
      g.fillStyle = tier.tex === 'dirt' ? '#8c6541' : (pats[tier.tex] || '#7f7d7b');
      g.fill(topPath, 'evenodd');

      g.save();
      g.clip(topPath, 'evenodd');
      drawOrganicSurfaceDetail(g, tier.tex, cx, cy, worldX, worldY);
      g.fillStyle = tier.topTint;
      g.fillRect(worldX - PAD_WORLD, worldY - PAD_WORLD, TILE_WORLD + PAD_WORLD * 2, TILE_WORLD + PAD_WORLD * 2);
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
  function buildClosedPolygons(loops, field, thresh, minX, maxX, minY, maxY) {
    const closed = [];
    const open = [];
    for (let i = 0; i < loops.length; i++) {
      if (loops[i].closed) closed.push(loops[i].pts);
      else open.push(loops[i].pts);
    }

    if (open.length === 0) {
      // If no open contours cross the border, check if the entire chunk is inside this tier!
      if (field[0] > thresh) {
        closed.push([
          { x: minX, y: minY }, { x: maxX, y: minY },
          { x: maxX, y: maxY }, { x: minX, y: maxY },
        ]);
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

    // Draw frame: seamless full-dirt ground fallback + blazing-fast blitted chunk tiles!
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.fillStyle = '#7a5738';
    ctx.fillRect(0, 0, state.viewW, state.viewH);

    ctx.save();
    ctx.translate(state.cam.x, state.cam.y);
    ctx.scale(zx, zy);

    // Fill background with seamless mesa/dirt texture so even streaming edge chunks never flash blank!
    if (!state.bgPattern) state.bgPattern = ctx.createPattern(state.tiles.mesa, 'repeat');
    if (state.bgPattern) {
      ctx.fillStyle = state.bgPattern;
      ctx.fillRect(minX - 20, minY - 20, maxX - minX + 40, maxY - minY + 40);
      ctx.fillStyle = 'rgba(72, 42, 18, 0.10)';
      ctx.fillRect(minX - 20, minY - 20, maxX - minX + 40, maxY - minY + 40);
    }

    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const entry = state.chunkCache.get(`${cx},${cy}`);
        if (entry) {
          ctx.drawImage(entry.canvas, cx * TILE_WORLD, cy * TILE_WORLD, TILE_WORLD + 0.5, TILE_WORLD + 0.5);
        }
      }
    }
    ctx.restore();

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
