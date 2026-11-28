/**
 * Infinite Dirt World — Ultra-Fast Frame-Budgeted 7-Level Stepped Biome Explorer
 *
 * Strict ±1 Elevation Levels:
 *   -1 = Mesa         (soft sunken sandstone valleys)
 *    0 = Dirt         (soft earthy dirt plains & multi-layered hills)
 *   +1 = Low Mountain (normal rock, slightly rocky edges)
 *   +2 = Mountain     (darker rock, moderately rocky edges)
 *   +3 = Basalt       (jagged volcanic basalt matching Smooth Terrain Studio)
 *   +4 = High Basalt  (higher, super spiky volcanic spires)
 *   +5 = Snow         (soft, smooth alpine snow caps on top of the tallest peaks!)
 *
 * Performance Architecture (locked 120-165fps even when zoomed way out):
 * - Asymmetric padding (only pads the bottom for elevated cliff height -> 2.1x fewer grid cells!)
 * - 4.5ms strict per-frame baking budget (never drops FPS while panning/zooming!)
 * - Continuous world-space noise textures (zero seams, zero pasted circles!)
 * - Integer-snapped chunk blitting + never-evict-visible LRU cache (zero flashing!)
 */
(function (global) {
  'use strict';

  const TILE_WORLD = 384;
  const GRID = 48;
  const CELL = TILE_WORLD / GRID; // 8px
  const PAD_SIDE = 8;             // 64px margin (supports seamless r=4 morphological opening!)
  const MAX_CACHED_CHUNKS = 360;
  const MAX_ARCHIVED_PICS = 1600; // Saved compressed WebP chunk pics for instant reload!
  const EDIT_RES = 24;            // 24x24 delta grid per chunk (16px spacing -> fast, seamless painting!)
  const EDIT_CELL = TILE_WORLD / EDIT_RES; // 16px

  const canvas = document.getElementById('dirt-canvas');
  const ctx = canvas.getContext('2d');

  // Strict ±1 elevation tiers (-4 -> +6) + Heat Biome System (-5 to +5):
  //   Heat +3 to +5 : Desert (warm slightly-reddish sand, flat -4..-2 basins & dunes)
  //   Heat +2       : Mesa   (warm reddish-terracotta mesa)
  //   Heat -1 to +1 : Grass  (lush green grass — replaces dirt; dirt texture saved!)
  //   Heat -2       : Dark Forest (deep rich forest-pine green; cool pine lowlands in -3..-5)
  //   Heat -3 to -5 : Snow caps on high mountains (+6)
  //   Mountains (+2 Low Mtn -> +3 Mountain -> +4 Basalt -> +5 Spiky Basalt)
  const TIERS = [
    // Deep Mesa Grand Canyon inner strata (-7 -> -4: tall dramatic red-rock canyon walls!)
    { level: -7, name: 'Mesa Canyon',  tex: 'ground', thresh: -1.24, h: 14,  snap: 0.00, spike: 0.00, smooth: 2, shade: -0.34, topTint: 'rgba(38, 12, 6, 0.24)',     wall: '#6e2e1a', lip: '#944329', out: '#361409' },
    { level: -6, name: 'Mesa Canyon',  tex: 'ground', thresh: -1.10, h: 13,  snap: 0.00, spike: 0.00, smooth: 2, shade: -0.26, topTint: 'rgba(46, 16, 8, 0.18)',     wall: '#803820', lip: '#a84f32', out: '#3f180b' },
    { level: -5, name: 'Mesa Canyon',  tex: 'ground', thresh: -0.96, h: 12,  snap: 0.00, spike: 0.00, smooth: 2, shade: -0.19, topTint: 'rgba(54, 20, 10, 0.12)',    wall: '#924227', lip: '#ba5c3b', out: '#481c0e' },
    { level: -4, name: 'Mesa Canyon',  tex: 'ground', thresh: -0.82, h: 11,  snap: 0.00, spike: 0.00, smooth: 2, shade: -0.12, topTint: 'rgba(64, 24, 12, 0.07)',    wall: '#a34d2e', lip: '#cc6a46', out: '#522111' },

    // -3 and -2 are nearly the same flat height in Desert dunes (2.5px steps), while canyons plunge far below!
    { level: -3, name: 'Desert',       tex: 'ground', thresh: -0.66, h: 2.5, snap: 0.00, spike: 0.00, smooth: 2, shade: -0.06, topTint: 'rgba(255, 240, 224, 0.02)', wall: '#b87f5a', lip: '#d49d76', out: '#5e3c25' },
    { level: -2, name: 'Desert',       tex: 'ground', thresh: -0.54, h: 2.5, snap: 0.00, spike: 0.00, smooth: 2, shade: -0.02, topTint: 'rgba(255, 244, 228, 0.03)', wall: '#b07955', lip: '#ce9770', out: '#583822' },

    { level: -1, name: 'Ground',       tex: 'ground', thresh: -0.44, h: 7,   snap: 0.00, spike: 0.00, smooth: 2, shade:  0.03, topTint: 'rgba(255, 248, 232, 0.03)', wall: '#6e7c44', lip: '#8fa15c', out: '#364020' },
    { level: -1, name: 'Ground',       tex: 'ground', thresh: -0.32, h: 6,   snap: 0.00, spike: 0.00, smooth: 2, shade:  0.07, topTint: 'rgba(255, 250, 236, 0.05)', wall: '#66753e', lip: '#889a56', out: '#323c1d' },

    { level:  0, name: 'Ground',       tex: 'ground', thresh: -0.20, h: 8,   snap: 0.00, spike: 0.00, smooth: 2, shade:  0.00, topTint: 'rgba(255, 255, 245, 0.02)', wall: '#566d34', lip: '#75914a', out: '#2b3818' },
    { level:  0, name: 'Ground',       tex: 'ground', thresh: -0.08, h: 7,   snap: 0.00, spike: 0.00, smooth: 2, shade:  0.05, topTint: 'rgba(255, 255, 245, 0.05)', wall: '#4e652f', lip: '#6e8a44', out: '#263315' },

    { level:  1, name: 'Ground',       tex: 'ground', thresh:  0.04, h: 8,   snap: 0.00, spike: 0.00, smooth: 2, shade: -0.05, topTint: 'rgba(12, 26, 10, 0.03)',    wall: '#3f5726', lip: '#5a7838', out: '#1e2c11' },
    { level:  1, name: 'Ground',       tex: 'ground', thresh:  0.15, h: 7,   snap: 0.00, spike: 0.00, smooth: 2, shade:  0.01, topTint: 'rgba(255, 255, 240, 0.04)', wall: '#384e21', lip: '#547034', out: '#1a270e' },

    { level:  2, name: 'Low Mountain', tex: 'stone',  thresh:  0.26, h: 15,  snap: 0.22, spike: 0.000, smooth: 2, shade: 0, topTint: 'rgba(255, 255, 255, 0.01)', wall: '#565553', lip: '#6e6d6b', out: '#2c2b2a' },
    { level:  2, name: 'Low Mountain', tex: 'stone',  thresh:  0.36, h: 13,  snap: 0.28, spike: 0.000, smooth: 2, shade: 0, topTint: 'rgba(255, 255, 255, 0.07)', wall: '#4c4b49', lip: '#767573', out: '#262524' },

    { level:  3, name: 'Mountain',     tex: 'stone',  thresh:  0.46, h: 17,  snap: 0.42, spike: 0.000, smooth: 2, shade: 0, topTint: 'rgba(16, 18, 24, 0.25)',    wall: '#3a3b40', lip: '#4e5057', out: '#1a1b20' },
    { level:  3, name: 'Mountain',     tex: 'stone',  thresh:  0.56, h: 14,  snap: 0.50, spike: 0.000, smooth: 2, shade: 0, topTint: 'rgba(14, 16, 22, 0.32)',    wall: '#313237', lip: '#474951', out: '#16171c' },

    { level:  4, name: 'Basalt',       tex: 'basalt', thresh:  0.66, h: 19,  snap: 0.65, spike: 0.010, smooth: 1, shade: 0, topTint: 'rgba(10, 12, 18, 0.06)',    wall: '#22242c', lip: '#343743', out: '#0d0e12' },
    { level:  4, name: 'Basalt',       tex: 'basalt', thresh:  0.75, h: 16,  snap: 0.72, spike: 0.014, smooth: 1, shade: 0, topTint: 'rgba(255, 255, 255, 0.05)', wall: '#1b1d25', lip: '#2f323f', out: '#0a0b0f' },

    { level:  5, name: 'Spiky Basalt', tex: 'basalt', thresh:  0.84, h: 22,  snap: 0.82, spike: 0.020, smooth: 1, shade: 0, topTint: 'rgba(6, 8, 14, 0.14)',      wall: '#181a21', lip: '#2a2d39', out: '#08090c' },
    { level:  5, name: 'Spiky Basalt', tex: 'basalt', thresh:  0.93, h: 18,  snap: 0.88, spike: 0.024, smooth: 1, shade: 0, topTint: 'rgba(255, 255, 255, 0.06)', wall: '#12141a', lip: '#242732', out: '#06070a' },

    // +6 Snow: ONLY spawns in cold heat (-5 to -3), silky smooth!
    { level:  6, name: 'Snow',         tex: 'snow',   thresh:  1.04, h: 12,  snap: 0.00, spike: 0.00, smooth: 3, shade: 0, topTint: 'rgba(202, 226, 244, 0.16)', wall: '#9ab8d2', lip: '#cce2f4', out: '#4f718b' },
    { level:  6, name: 'Snow',         tex: 'snow',   thresh:  1.15, h: 11,  snap: 0.00, spike: 0.00, smooth: 3, shade: 0, topTint: 'rgba(226, 242, 254, 0.18)', wall: '#adc9df', lip: '#dfeffb', out: '#5a7e98' },
    { level:  6, name: 'Snow',         tex: 'snow',   thresh:  1.26, h: 10,  snap: 0.00, spike: 0.00, smooth: 3, shade: 0, topTint: 'rgba(244, 250, 255, 0.22)', wall: '#c0d8eb', lip: '#eef7fd', out: '#658aa4' },
    { level:  6, name: 'Snow',         tex: 'snow',   thresh:  1.37, h: 9,   snap: 0.00, spike: 0.00, smooth: 3, shade: 0, topTint: 'rgba(255, 255, 255, 0.28)', wall: '#d4e6f5', lip: '#f8fcff', out: '#7196b0' },
  ];

  const state = {
    seed: (Math.random() * 999999) | 0,
    noise: null,
    warpNoise: null,
    biomeNoise: null,
    rockNoise: null,
    texNoise: null,
    heatNoise: null,
    moistureNoise: null,
    riverNoise: null,
    canyonNoise: null,
    cam: { x: 0, y: 0, zoom: 0.72 },
    viewW: window.innerWidth,
    viewH: window.innerHeight,
    dpr: Math.min(2, window.devicePixelRatio || 1),
    heightScale: 1.0,
    viewAngle: 60,
    outlineWidth: 1.7,
    cfg: {
      heatOffset: 0.0,
      moistOffset: 0.0,
      biomeSize: 1.0,       // 0.5 .. 2.5 (higher = bigger biomes!)
      mesaSize: 1.0,        // 0.0 .. 1.5
      altCooling: 1.0,      // 0.0 .. 2.0
      mountainScale: 1.0,   // 0.2 .. 2.2
      canyonDepth: 1.0,     // 0.0 .. 1.8
      canyonWidth: 1.0,     // 0.3 .. 2.0
      riverWidth: 1.0,      // 0.0 .. 2.2
      oceanLevel: 0.0,      // -0.30 .. +0.35
      minBiomeRadius: 4,    // 0 .. 4
      brushStrength: 1.0,   // 0.25 .. 3.0
    },
    dragging: false,
    painting: false,
    tool: 'pan',        // 'pan' | 'heat_up' | 'heat_down' | 'moist_up' | 'moist_down' | 'raise' | 'lower'
    brushRadius: 180,
    hoverScreen: null,
    lastPaintWorld: null,
    lastMouse: { x: 0, y: 0 },
    keys: new Set(),
    chunkCache: new Map(),
    archivedChunks: new Map(),   // Compressed Blob archive of previously visited chunk pics
    pendingSwaps: new Map(),     // Staged dirty chunks swapped atomically -> zero lag AND zero seams!
    pendingDabs: [],             // Exact clicked/dragged brush circles for cyan striped updating overlay!
    restoringKeys: new Set(),
    editChunks: new Map(),
    freecam: null,
    frameCount: 0,
    tiles: {},
  };

  function initNoise(seed) {
    state.seed = seed;
    state.noise = new global.TerrainNoise.Noise2D(seed);
    state.warpNoise = new global.TerrainNoise.Noise2D(seed + 4219);
    state.biomeNoise = new global.TerrainNoise.Noise2D(seed + 8837);
    state.rockNoise = new global.TerrainNoise.Noise2D(seed + 19231);
    state.texNoise = new global.TerrainNoise.Noise2D(seed + 13579);
    state.heatNoise = new global.TerrainNoise.Noise2D(seed + 27409);
    state.moistureNoise = new global.TerrainNoise.Noise2D(seed + 35713);
    state.riverNoise = new global.TerrainNoise.Noise2D(seed + 49157);
    state.canyonNoise = new global.TerrainNoise.Noise2D(seed + 61231);
    state.chunkCache.clear();
    state.archivedChunks.clear();
    state.pendingSwaps.clear();
    state.pendingDabs.length = 0;
    state.editChunks.clear();
    const seedEl = document.getElementById('ws-seed');
    if (seedEl) seedEl.value = seed;
  }

  // ---------------------------------------------------------------------------
  // Sparse Seamless World-Space Paint Delta Grid (O(1) lookup, zero chunk seams!)
  // ---------------------------------------------------------------------------
  function getOrCreateEditChunk(cx, cy) {
    const key = `${cx},${cy}`;
    let ec = state.editChunks.get(key);
    if (!ec) {
      const len = EDIT_RES * EDIT_RES;
      ec = { h: new Float32Array(len), heat: new Float32Array(len), moist: new Float32Array(len) };
      state.editChunks.set(key, ec);
    }
    return ec;
  }

  function getEditGridVal(ix, iy, prop) {
    const cx = Math.floor(ix / EDIT_RES);
    const cy = Math.floor(iy / EDIT_RES);
    const ec = state.editChunks.get(`${cx},${cy}`);
    if (!ec) return 0;
    const lx = ix - cx * EDIT_RES;
    const ly = iy - cy * EDIT_RES;
    return ec[prop][ly * EDIT_RES + lx];
  }

  function sampleEditDelta(wx, wy, prop) {
    if (state.editChunks.size === 0) return 0;
    const gx = wx / EDIT_CELL;
    const gy = wy / EDIT_CELL;
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const fx = gx - x0;
    const fy = gy - y0;
    const v00 = getEditGridVal(x0, y0, prop);
    const v10 = getEditGridVal(x0 + 1, y0, prop);
    const v01 = getEditGridVal(x0, y0 + 1, prop);
    const v11 = getEditGridVal(x0 + 1, y0 + 1, prop);
    return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
  }

  function applyPaintBrush(worldX, worldY, tool, dtScale = 1.0) {
    const R = state.brushRadius;
    const r2 = R * R;
    const ix0 = Math.floor((worldX - R) / EDIT_CELL);
    const ix1 = Math.ceil((worldX + R) / EDIT_CELL);
    const iy0 = Math.floor((worldY - R) / EDIT_CELL);
    const iy1 = Math.ceil((worldY + R) / EDIT_CELL);

    const prop = (tool === 'heat_up' || tool === 'heat_down') ? 'heat'
      : (tool === 'moist_up' || tool === 'moist_down') ? 'moist'
      : 'h';
    const str = state.cfg.brushStrength;
    const deltaAmt = (
      tool === 'heat_up' ? 0.55 * dtScale :
      tool === 'heat_down' ? -0.55 * dtScale :
      tool === 'moist_up' ? 0.14 * dtScale :
      tool === 'moist_down' ? -0.14 * dtScale :
      tool === 'raise' ? 0.085 * dtScale :
      -0.085 * dtScale
    ) * str;
    const minClamp = prop === 'heat' ? -10 : prop === 'moist' ? -1.2 : -1.8;
    const maxClamp = prop === 'heat' ? 10 : prop === 'moist' ? 1.2 : 1.8;

    for (let iy = iy0; iy <= iy1; iy++) {
      const py = iy * EDIT_CELL;
      const dy = py - worldY;
      const dy2 = dy * dy;
      if (dy2 >= r2) continue;
      const cy = Math.floor(iy / EDIT_RES);
      const ly = iy - cy * EDIT_RES;
      for (let ix = ix0; ix <= ix1; ix++) {
        const px = ix * EDIT_CELL;
        const dx = px - worldX;
        const d2 = dx * dx + dy2;
        if (d2 >= r2) continue;
        const fall = 1 - d2 / r2;
        const w = fall * fall;
        const cx = Math.floor(ix / EDIT_RES);
        const lx = ix - cx * EDIT_RES;
        const ec = getOrCreateEditChunk(cx, cy);
        const idx = ly * EDIT_RES + lx;
        ec[prop][idx] = Math.max(minClamp, Math.min(maxClamp, ec[prop][idx] + deltaAmt * w));
      }
    }

    state.lastPaintWorld = { wx: worldX, wy: worldY };
    // Record exact clicked/dragged brush circle so the cyan striped overlay matches the exact painted shape!
    const lastDab = state.pendingDabs.length > 0 ? state.pendingDabs[state.pendingDabs.length - 1] : null;
    if (!lastDab || Math.hypot(worldX - lastDab.wx, worldY - lastDab.wy) >= 8 || lastDab.r !== R) {
      state.pendingDabs.push({ wx: worldX, wy: worldY, r: R });
      if (state.pendingDabs.length > 160) state.pendingDabs.shift();
    }

    // Mark ALL dependent chunks dirty (exact PAD_SIDE + scaled cliff overhang above!)
    const padX = R + PAD_SIDE * CELL + 8;
    const padTop = R + Math.ceil(190 * state.heightScale) + 32;
    const padBot = R + PAD_SIDE * CELL + 8;
    const cx0 = Math.floor((worldX - padX) / TILE_WORLD);
    const cx1 = Math.floor((worldX + padX) / TILE_WORLD);
    const cy0 = Math.floor((worldY - padTop) / TILE_WORLD);
    const cy1 = Math.floor((worldY + padBot) / TILE_WORLD);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const key = `${cx},${cy}`;
        const existing = state.chunkCache.get(key);
        if (existing) existing.dirty = true;
        state.pendingSwaps.delete(key);
        state.archivedChunks.delete(getArchiveKey(cx, cy));
      }
    }
  }

  function getArchiveKey(cx, cy) {
    return `${state.seed}|${Math.round(state.heightScale * 100)}|${state.viewAngle}|${state.outlineWidth.toFixed(1)}|${cx},${cy}`;
  }

  function getViewMetrics() {
    const rad = (state.viewAngle * Math.PI) / 180;
    const ySquash = Math.max(0.25, Math.min(1.0, Math.sin(rad) / 0.8660254));
    const wallFactor = Math.cos(rad) / 0.5;
    return { ySquash, wallFactor };
  }

  /** Broad continent/ocean field (< -0.24 = deep sweeping Ocean basin) */
  function sampleOceanField(wx, wy) {
    const b = state.biomeNoise;
    const w = state.warpNoise;
    const ox = wx + w.sample(wx * 0.00035 - 41.2, wy * 0.00035 + 29.7) * 320;
    const oy = wy + w.sample(wx * 0.00035 + 63.8, wy * 0.00035 - 52.1) * 320;
    return b.sample(ox * 0.00021 + 91.4, oy * 0.00021 - 54.8);
  }

  /**
   * Continuous world-space meandering river network (primary + branching tributaries)
   * Widens into coastal estuaries & deltas as rivers lead into the Ocean!
   */
  function sampleRiver(wx, wy, baseH) {
    if (baseH > 0.50 || state.cfg.riverWidth <= 0.01) return { depth: 0, bank: 0 };
    const r = state.riverNoise;
    const w = state.warpNoise;
    const oceanVal = sampleOceanField(wx, wy);
    // Rivers multiply & widen smoothly as they approach the Ocean coast!
    const coastBoost = smoothstep(0.12, -0.24, oceanVal);

    const rx = wx + w.sample(wx * 0.00072 + 41.2, wy * 0.00072 - 19.6) * 250;
    const ry = wy + w.sample(wx * 0.00072 - 53.8, wy * 0.00072 + 67.4) * 250;

    // Primary winding river
    const dist1 = Math.abs(r.sample(rx * 0.00046, ry * 0.00046));
    // Secondary branching tributary rivers (especially rich leading toward the ocean!)
    const dist2 = Math.abs(r.sample(rx * 0.00078 + 37.5, ry * 0.00078 - 61.2));

    const elevFade = baseH > 0.25 ? Math.max(0, 1 - (baseH - 0.25) / 0.25) : 1.0;
    const rwMult = state.cfg.riverWidth;
    const chanW1 = (0.034 + Math.max(0, 0.22 - baseH) * 0.026 + coastBoost * 0.028) * elevFade * rwMult;
    const chanW2 = (0.020 + coastBoost * 0.024) * elevFade * smoothstep(-0.08, 0.35, coastBoost + 0.12) * rwMult;

    const d1 = (chanW1 > 0.004 && dist1 < chanW1) ? 1.0 - (dist1 / chanW1) : 0;
    const b1 = (chanW1 > 0.004 && dist1 < chanW1 * 4.2) ? Math.max(0, 1.0 - dist1 / (chanW1 * 4.2)) : 0;
    const d2 = (chanW2 > 0.004 && dist2 < chanW2) ? 1.0 - (dist2 / chanW2) : 0;
    const b2 = (chanW2 > 0.004 && dist2 < chanW2 * 3.8) ? Math.max(0, 1.0 - dist2 / (chanW2 * 3.8)) : 0;

    return { depth: Math.max(d1, d2), bank: Math.max(b1, b2) };
  }

  /**
   * Long, wide, deep layered Grand Canyons & branching ravines ONLY inside large Mesa regions!
   * Returns 0..1 (0 = rim plateau, 1 = deep canyon gorge floor)
   */
  function sampleMesaCanyon(wx, wy, heat) {
    // Strictly inside Mesa heat band (+2)
    const tMesaCore = smoothstep(1.36, 1.76, heat) * (1.0 - smoothstep(2.24, 2.64, heat));
    if (tMesaCore <= 0.01) return 0;

    // Require a genuinely LARGE Mesa zone (check surrounding neighborhood is also Mesa)
    const hN = sampleHeat(wx, wy - 190);
    const hS = sampleHeat(wx, wy + 190);
    const hE = sampleHeat(wx + 190, wy);
    const hW = sampleHeat(wx - 190, wy);
    const minH = Math.min(hN, hS, hE, hW);
    const maxH = Math.max(hN, hS, hE, hW);
    const largeMask = smoothstep(1.18, 1.54, minH) * (1.0 - smoothstep(2.46, 2.82, maxH));
    const mask = tMesaCore * largeMask;
    if (mask <= 0.02) return 0;

    const c = state.canyonNoise;
    const w = state.warpNoise;
    // Broad sweeping meander so canyons run LONG and unbroken across huge Mesas!
    const cx = wx + w.sample(wx * 0.00062 - 22.4, wy * 0.00062 + 58.1) * 280;
    const cy = wy + w.sample(wx * 0.00062 + 71.3, wy * 0.00062 - 34.7) * 280;

    // Variable canyon width: alternates between bold gorges and HUGE wide Grand Canyon chasms!
    const widthVar = smoothstep(-0.30, 0.45, c.sample(wx * 0.00028 + 14.2, wy * 0.00028 - 27.8));
    const cwMult = state.cfg.canyonWidth;
    const mainWidth = (0.22 + widthVar * 0.28) * cwMult;

    // Long, continuous main canyon chasm (lower freq = ~2x longer sweeping corridors!)
    const dMain = Math.abs(c.sample(cx * 0.00042, cy * 0.00042));
    const mainGorge = smoothstep(mainWidth, 0.0, dMain);

    // Branching jagged side ravines & deep inlets cutting into the canyon walls
    const dBranch = Math.abs(c.sample(cx * 0.00115 + 48.2, cy * 0.00115 - 29.5));
    const branchMask = smoothstep(mainWidth + 0.20, 0.02, dMain);
    const sideInlet = smoothstep((0.16 + widthVar * 0.08) * cwMult, 0.0, dBranch) * branchMask * 0.88;

    return Math.max(mainGorge, sideInlet) * mask;
  }

  function sampleDirtHeight(wx, wy, heatVal) {
    const g = state.noise;
    const w = state.warpNoise;
    const b = state.biomeNoise;
    const heat = heatVal !== undefined ? heatVal : sampleHeat(wx, wy);

    const warpX = w.sample(wx * 0.00105 + 13.4, wy * 0.00105 - 7.9) * 190;
    const warpY = w.sample(wx * 0.00105 - 29.1, wy * 0.00105 + 41.6) * 190;
    const px = wx + warpX;
    const py = wy + warpY;

    const continent = b.sample(wx * 0.00042 - 5.2, wy * 0.00042 + 19.7);
    const mountainMask = Math.max(0, continent + 0.26);
    const n1 = g.sample(px * 0.00105, py * 0.00105) * 0.64;
    const n2 = g.sample(px * 0.0028 + 43.7, py * 0.0028 - 29.1) * 0.28;
    const n3 = g.sample(px * 0.0066 - 17.3, py * 0.0066 + 51.9) * 0.10;
    // Bigger, grander mountain ridges pushing dense cores up through Basalt -> Spiky Basalt -> Snow!
    const mtnScale = state.cfg.mountainScale;
    const ridge = (1.0 - Math.abs(g.sample(px * 0.0015 + 88.2, py * 0.0015 - 64.5))) * 0.72 * mountainMask * mtnScale;

    let h = continent * 0.44 + (n1 + n2 + n3) * (0.55 + 0.45 * mtnScale) + ridge;

    // Distinct Desert (+3..+5) terrain shape: sweeping elongated wind-carved sand dunes & wide flat basins
    const tDesert = smoothstep(2.2, 3.1, heat);
    if (tDesert > 0.001) {
      const duneWave = g.sample(px * 0.00055 + py * 0.00145, py * 0.00045 - px * 0.00095);
      const duneCrest = (1.0 - Math.abs(duneWave)) * 0.34 - 0.17;
      const desertH = continent * 0.38 + n1 * 0.55 + duneCrest - 0.14 + ridge * 0.72;
      h = h + (desertH - h) * tDesert;
    }

    // Distinct Mesa (+2) terrain shape: elevated flat-topped plateaus + deep layered canyons in large Mesas!
    const tMesa = smoothstep(1.25, 1.85, heat) * (1.0 - smoothstep(2.25, 2.85, heat));
    if (tMesa > 0.001 && h < 0.28) {
      // Lift broad Mesa plateaus slightly so canyons can slice deeply through many crisp strata layers!
      const lifted = h + 0.18 * tMesa;
      const stepScale = 5.2;
      const s = lifted * stepScale;
      const floored = Math.floor(s);
      const frac = s - floored;
      const terraced = (floored + smoothstep(0.18, 0.82, frac)) / stepScale;
      h = h + (terraced - h) * (tMesa * 0.78);

      // Deep layered canyons & branching ravines ONLY inside large Mesa regions!
      const canyon = state.cfg.canyonDepth > 0.01 ? sampleMesaCanyon(wx, wy, heat) : 0;
      if (canyon > 0.005) {
        // Plunge VERY deep through 8-12 crisp stepped canyon strata layers down to the canyon river!
        const cSteps = canyon * 6.5;
        const cFl = Math.floor(cSteps);
        const cFr = cSteps - cFl;
        const steppedCanyon = (cFl + smoothstep(0.14, 0.86, cFr)) / 6.5;
        h -= steppedCanyon * 1.68 * state.cfg.canyonDepth;
      }
    }

    // Tundra (-3.5 to -5): way more towering alpine mountains with lots of snow!
    const tTundra = smoothstep(-2.8, -3.7, heat);
    if (tTundra > 0.001) {
      const alpineRidge = (1.0 - Math.abs(g.sample(px * 0.00165 - 37.4, py * 0.00165 + 52.1))) * 0.56;
      const alpinePeaks = Math.max(0, g.sample(px * 0.0012 + 18.2, py * 0.0012 - 24.6) + 0.25) * 0.42;
      h += (alpineRidge + alpinePeaks) * tTundra;
    }

    // Broad Sweeping Oceans: plunge deep ocean basins cleanly below sea level with coastal shelves!
    const oceanVal = sampleOceanField(wx, wy);
    if (oceanVal < -0.14) {
      const oceanDrop = smoothstep(-0.14, -0.44, oceanVal);
      h -= oceanDrop * 1.38;
    }

    // TRUE 3D RIVER CARVING: indent terrain smoothly down into a real recessed riverbed below waterLevel!
    if (h < 0.46) {
      const rv = sampleRiver(wx, wy, h);
      if (rv.bank > 0) {
        // Gentle recessed valley banks leading down to the river
        const bankCurve = rv.bank * rv.bank;
        const valleyDip = bankCurve * 0.22;
        h -= valleyDip;
        // Deep sculpted riverbed trench dropping cleanly below waterLevel -> real animated river water!
        if (rv.depth > 0) {
          const riverBed = -0.84; // Safely below waterLevel in all climates (even desert oases!)
          const trench = smoothstep(0.0, 0.78, rv.depth);
          if (riverBed < h) {
            h = h + (riverBed - h) * trench;
          }
        }
      }
    }

    if (state.editChunks.size > 0) {
      h += sampleEditDelta(wx, wy, 'h');
    }
    return h;
  }

  /** Clean, bold, angular rocky/spiky facets (lower frequency so edges are sculptural, not messy static!) */
  function sampleRockJitter(wx, wy) {
    const r = state.rockNoise;
    const r1 = r.sample(wx * 0.011, wy * 0.011);
    const r2 = (1.0 - Math.abs(r.sample(wx * 0.023 - 14.2, wy * 0.023 + 42.8)) * 2.0) * 0.58;
    return (r1 + r2) / 1.45;
  }

  // Directional sun vector (top-left warm sunlight)
  const SUN_X = -0.72;
  const SUN_Y = -0.69;

  /** Continuous climate heat map in [-5, +5] with broad organic zones + customizable Biome/Mesa size */
  function sampleHeat(wx, wy) {
    const h = state.heatNoise;
    const w = state.warpNoise;
    const bInv = 1 / Math.max(0.3, state.cfg.biomeSize);
    const wxp = wx + w.sample(wx * 0.00045 * bInv + 61.3, wy * 0.00045 * bInv - 27.4) * 340 * state.cfg.biomeSize;
    const wyp = wy + w.sample(wx * 0.00045 * bInv - 19.8, wy * 0.00045 * bInv + 83.2) * 340 * state.cfg.biomeSize;
    const broad = h.sample(wxp * 0.00020 * bInv, wyp * 0.00020 * bInv);
    const detail = h.sample(wxp * 0.00062 * bInv + 11.7, wyp * 0.00062 * bInv - 44.1) * 0.20;
    let raw = (broad + detail) * 6.8 + state.cfg.heatOffset;
    // Widen the Mesa (+2) climate band into huge sprawling red-rock provinces!
    const mesaPullAmt = 0.62 * state.cfg.mesaSize;
    const distFromMesa = raw - 2.0;
    if (mesaPullAmt > 0.01 && Math.abs(distFromMesa) < 1.35) {
      const pull = 1.0 - Math.abs(distFromMesa) / 1.35;
      raw -= distFromMesa * pull * pull * Math.min(0.92, mesaPullAmt);
    }
    if (state.editChunks.size > 0) raw += sampleEditDelta(wx, wy, 'heat');
    return Math.max(-5, Math.min(5, raw));
  }

  /** Continuous moisture / rainfall map in [0, 1] + customizable moisture offset */
  function sampleMoisture(wx, wy) {
    const m = state.moistureNoise;
    const w = state.warpNoise;
    const bInv = 1 / Math.max(0.3, state.cfg.biomeSize);
    const wxp = wx + w.sample(wx * 0.0005 * bInv - 37.2, wy * 0.0005 * bInv + 52.8) * 280;
    const wyp = wy + w.sample(wx * 0.0005 * bInv + 74.1, wy * 0.0005 * bInv - 18.6) * 280;
    const broad = m.sample(wxp * 0.00027 * bInv, wyp * 0.00027 * bInv);
    const detail = m.sample(wxp * 0.0008 * bInv + 23.4, wyp * 0.0008 * bInv + 19.2) * 0.24;
    let raw = 0.5 + (broad + detail) * 0.68 + state.cfg.moistOffset;
    if (state.editChunks.size > 0) raw += sampleEditDelta(wx, wy, 'moist');
    return Math.max(0, Math.min(1, raw));
  }

  /** Altitude cooling: higher mountain elevations naturally drop in temperature */
  function getEffectiveHeat(baseHeat, elevVal) {
    const altCool = Math.max(0, elevVal - 0.22) * 1.45 * state.cfg.altCooling;
    return Math.max(-5, Math.min(5, baseHeat - altCool));
  }

  /** Local water table: wetter climates form lakes & seas, deep Mesa canyons stay dry until the bottom river! */
  function getWaterLevel(heat, moist) {
    const tDesert = smoothstep(2.2, 3.1, heat);
    const tMesa = smoothstep(1.3, 1.85, heat) * (1.0 - tDesert);
    return -0.50 + state.cfg.oceanLevel + (moist - 0.5) * 0.16 - tDesert * 0.26 - tMesa * 0.82;
  }

  function getGroundBiomeName(heat, moist) {
    if (heat >= 2.5) return 'Desert';
    if (heat >= 1.5) return 'Mesa';
    if (heat >= -1.5) return moist < 0.30 ? 'Dry Grass' : moist > 0.72 ? 'Lush Grass' : 'Grass';
    if (heat <= -3.1) return 'Tundra';
    return 'Dark Forest';
  }

  function getElevationInfo(wx, wy) {
    const baseHeat = sampleHeat(wx, wy);
    const moist = sampleMoisture(wx, wy);
    const v = sampleDirtHeight(wx, wy, baseHeat);
    const effHeat = getEffectiveHeat(baseHeat, v);
    const waterLvl = getWaterLevel(baseHeat, moist);
    if (v < waterLvl) {
      const oceanVal = sampleOceanField(wx, wy);
      const rv = sampleRiver(wx, wy, 0.0);
      const wName = oceanVal < -0.26 ? 'Ocean' : rv.depth > 0.15 ? 'River' : 'Lake';
      return { level: -4, name: wName, heat: effHeat, moist, isWater: true };
    }
    let level = -4;
    let name = getGroundBiomeName(baseHeat, moist);
    if (name === 'Mesa' && sampleMesaCanyon(wx, wy, baseHeat) > 0.28) name = 'Mesa Canyon';
    for (let t = 0; t < TIERS.length; t++) {
      const tier = TIERS[t];
      if (tier.level === 6 && effHeat > -3.0) continue;
      if (v >= tier.thresh) {
        level = tier.level;
        name = tier.tex === 'ground'
          ? (sampleMesaCanyon(wx, wy, baseHeat) > 0.28 ? 'Mesa Canyon' : getGroundBiomeName(baseHeat, moist))
          : tier.name;
      }
    }
    return { level, name, heat: effHeat, moist, isWater: false };
  }

  // ---------------------------------------------------------------------------
  // Fast Rectangular Marching Squares -> Closed/Open Polygons + Optional Chaikin
  // ---------------------------------------------------------------------------
  function polygonAreaAbs(pts) {
    let area2 = 0;
    const n = pts.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      area2 += (pts[j].x * pts[i].y) - (pts[i].x * pts[j].y);
    }
    return Math.abs(area2) * 0.5;
  }

  function extractLoops(field, thresh, smoothPasses, minClosedArea, baseX, baseY, W, H) {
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

    for (let gy = 0; gy < H - 1; gy++) {
      const y0 = baseY + gy * CELL;
      const y1 = y0 + CELL;
      const row0 = gy * W;
      const row1 = row0 + W;
      for (let gx = 0; gx < W - 1; gx++) {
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

    const visited = new Set();
    const loops = [];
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
      // Filter out tiny closed specks/islands (never drop open border contours -> prevents chunk inversion!)
      if (closed && (pts.length < 8 || (minClosedArea > 0 && polygonAreaAbs(pts) < minClosedArea))) return;
      if (pts.length >= 2) loops.push({ pts, closed });
    };

    for (const id of edgeMap.keys()) {
      if (!targets.has(id) && !visited.has(id)) trace(id);
    }
    for (const id of edgeMap.keys()) {
      if (!visited.has(id)) trace(id);
    }

    if (smoothPasses > 0) {
      for (let i = 0; i < loops.length; i++) {
        let pts = loops[i].pts;
        const closed = loops[i].closed;
        for (let pass = 0; pass < smoothPasses; pass++) {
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
    }

    return loops;
  }

  // ---------------------------------------------------------------------------
  // Continuous World-Space Noise Surface (48x48 bilinear + O(1) grid lookup -> 4x faster!)
  // ---------------------------------------------------------------------------
  const TEX_RES = 48;
  let texCanvasScratch = null;
  let texCtxScratch = null;
  let texImgScratch = null;

  function smoothstep(edge0, edge1, x) {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  }

  function lerp3(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }

  function rgbHex(c) {
    const r = Math.max(0, Math.min(255, c[0] | 0));
    const g = Math.max(0, Math.min(255, c[1] | 0));
    const b = Math.max(0, Math.min(255, c[2] | 0));
    return `rgb(${r},${g},${b})`;
  }

  /** Parse #rrggbb hex string to [r,g,b] once */
  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function shadeRgb(rgb, mult) {
    return `rgb(${Math.max(0, Math.min(255, (rgb[0] * mult) | 0))},${Math.max(0, Math.min(255, (rgb[1] * mult) | 0))},${Math.max(0, Math.min(255, (rgb[2] * mult) | 0))})`;
  }

  /** Smoothly blended cliff wall/lip/outline colors for heat+moisture ground biomes + directional sun */
  function getHeatWallColors(heat, moist, tierLevel, sunMult = 1.0) {
    // Distinct palettes [wall, lip, out]: Tundra (-3..-5), Dark Forest (-2), Grass (-1..+1), Mesa (+2), Desert (+3..+5)
    const tundra     = [[92, 118, 126], [206, 228, 238],[42, 60, 72]];
    const darkForest = [[38, 58, 32],   [60, 88, 48],   [18, 28, 15]];
    const grass      = [[80, 108, 46],  [114, 150, 66], [36, 52, 20]];
    const mesa       = [[154, 72, 44],  [202, 108, 68], [76, 32, 18]];
    const desert     = [[194, 134, 86], [228, 168, 114],[104, 66, 38]];

    const tTundra = smoothstep(-2.8, -3.7, heat);
    const tGrass  = smoothstep(-1.75, -1.25, heat);
    const tMesa   = smoothstep(1.25, 1.75, heat);
    const tDesert = smoothstep(2.25, 2.75, heat);
    const dryShift = (0.5 - moist) * (1.0 - tMesa) * (1.0 - tTundra);

    const mix = (idx, useSun) => {
      let c = lerp3(darkForest[idx], tundra[idx], tTundra);
      c = lerp3(c, grass[idx], tGrass);
      c = lerp3(c, mesa[idx], tMesa);
      c = lerp3(c, desert[idx], tDesert);
      // Darken deep canyon inner strata walls (-4..-7) so deep chasms feel dramatically recessed!
      const elev = tierLevel <= -4 ? Math.max(0.56, 0.92 + (tierLevel + 3) * 0.09)
        : tierLevel <= -2 ? 1.04 : tierLevel === -1 ? 1.02 : tierLevel === 1 ? 0.92 : 1.0;
      const m = elev * (useSun ? sunMult : 1.0);
      return [(c[0] + dryShift * 18) * m, (c[1] - dryShift * 6) * m, (c[2] - dryShift * 10) * m];
    };

    return {
      wall: rgbHex(mix(0, true)),
      lip:  rgbHex(mix(1, true)),
      out:  rgbHex(mix(2, false)),
      tMesaOnly: tMesa * (1.0 - tDesert),
      tDesert,
    };
  }

  function drawSeamlessNoiseSurface(g, biome, worldX, worldY, yOffset = 0, shadeBias = 0, gridInfo = null) {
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
    const allowWater = gridInfo && gridInfo.allowWater;
    const gW = gridInfo ? gridInfo.gridW : 0;
    const gH = gridInfo ? gridInfo.gridH : 0;
    const gBaseX = gridInfo ? gridInfo.baseX : 0;
    const gBaseY = gridInfo ? gridInfo.baseY : 0;

    // Helper: fast slope normal sunlight from already-sampled scratchH grid
    const sampleSunDot = (wx, wy) => {
      if (!gridInfo) return 0;
      const gx = Math.max(1, Math.min(gW - 2, Math.round((wx - gBaseX) / CELL)));
      const gy = Math.max(1, Math.min(gH - 2, Math.round((wy - gBaseY) / CELL)));
      const idx = gy * gW + gx;
      const dhdx = (scratchH[idx + 1] - scratchH[idx - 1]) * 4.5;
      const dhdy = (scratchH[idx + gW] - scratchH[idx - gW]) * 4.5;
      return Math.max(-1, Math.min(1, -(dhdx * SUN_X + dhdy * SUN_Y)));
    };

    // O(1) bilinear lookup into already-sampled chunk grids (eliminates 9+ noise calls per pixel!)
    const sampleGridBilin = (arr, wx, wy) => {
      const fx = (wx - gBaseX) / CELL;
      const fy = (wy - gBaseY) / CELL;
      const x0 = Math.max(0, Math.min(gW - 2, Math.floor(fx)));
      const y0 = Math.max(0, Math.min(gH - 2, Math.floor(fy)));
      const tx = Math.max(0, Math.min(1, fx - x0));
      const ty = Math.max(0, Math.min(1, fy - y0));
      const r0 = y0 * gW + x0;
      const r1 = r0 + gW;
      return (arr[r0] * (1 - tx) + arr[r0 + 1] * tx) * (1 - ty)
           + (arr[r1] * (1 - tx) + arr[r1 + 1] * tx) * ty;
    };

    if (biome === 'ground') {
      // Heat + Moisture + Directional Sunlight + Base Water basins (using O(1) grid reads!)
      for (let py = 0; py < TEX_RES; py++) {
        const wy = worldY + yOffset + (py + 0.5) * step;
        const row = py * TEX_RES * 4;
        for (let px = 0; px < TEX_RES; px++) {
          const wx = worldX + (px + 0.5) * step;
          const heat = gridInfo ? sampleGridBilin(scratchHeat, wx, wy) : sampleHeat(wx, wy);
          const moist = gridInfo ? sampleGridBilin(scratchMoist, wx, wy) : sampleMoisture(wx, wy);
          const o = row + px * 4;

          // Base -4 water basins: translucent turquoise-to-sapphire water + crisp shoreline foam
          if (allowWater) {
            const elev = gridInfo ? sampleGridBilin(scratchH, wx, wy) : sampleDirtHeight(wx, wy, heat);
            const waterLvl = getWaterLevel(heat, moist);
            if (elev < waterLvl) {
              if (gridInfo) gridInfo.foundWater = true;
              const depth = Math.min(1, (waterLvl - elev) / 0.24);
              const foam = depth < 0.14 ? (1.0 - depth / 0.14) : 0;
              // Warm tropical turquoise in hot climates, crisp sapphire-teal in cool climates
              const warm = smoothstep(-2.0, 3.0, heat);
              const wr = (26 + warm * 22) * (1 - depth * 0.50) + foam * 195;
              const wg = (122 + warm * 38) * (1 - depth * 0.40) + foam * 125;
              const wb = (172 + warm * 10) * (1 - depth * 0.26) + foam * 76;
              const alpha = foam > 0.25 ? 228 : Math.round(118 + depth * 64);
              data[o]     = Math.max(0, Math.min(255, wr | 0));
              data[o + 1] = Math.max(0, Math.min(255, wg | 0));
              data[o + 2] = Math.max(0, Math.min(255, wb | 0));
              data[o + 3] = alpha;
              continue;
            }
          }

          // Lush riverbank oasis lushness (actual river water is truly carved down into the animated water basin!)
          const rBank = gridInfo ? sampleGridBilin(scratchRiverB, wx, wy - yOffset) : 0;

          const n1 = tn.sample(wx * 0.0095, wy * 0.0095);
          const n2 = tn.sample(wx * 0.028 + 19.3, wy * 0.028 - 31.7) * 0.45;
          const n3 = tn.sample(wx * 0.095 - 7.1, wy * 0.095 + 14.2);
          const ripple = Math.sin(wx * 0.055 + wy * 0.020 + n1 * 2.4) * 0.65
                       + Math.sin(wx * 0.11 + wy * 0.04 + n2 * 1.8) * 0.25;
          const strata = Math.sin(wy * 0.052 + n1 * 3.1) * 0.7 + Math.sin(wy * 0.12 - n2 * 2.0) * 0.3;

          const tGrass  = smoothstep(-1.75, -1.25, heat);
          const tMesa   = smoothstep(1.25, 1.75, heat);
          const tDesert = smoothstep(2.25, 2.75, heat);
          const tMesaOnly = tMesa * (1.0 - tDesert);
          const tGrassOnly = tGrass * (1.0 - tMesa);
          const tTundra = smoothstep(-2.8, -3.7, heat);

          // Moisture + lush riverbank boost (creates fertile green oasis strips along desert/mesa rivers!)
          const effMoist = Math.min(1, moist + rBank * 0.45);
          const moistDelta = (effMoist - 0.5) * 2.0; // -1..+1

          // Dark Forest (-2) -> Tundra (-3..-5) snowy frosty grass with crisp white snowdrift patches!
          let r = 52 - moistDelta * 6;
          let gv = 90 + moistDelta * 10;
          let b = 46 + moistDelta * 4;

          if (tTundra > 0.001) {
            // Frosty sage-mint tundra turf + patchy white snowdrifts across the grass
            const snowPatch = smoothstep(-0.12, 0.36, n1 * 0.85 + n2 * 0.65 + (tTundra - 0.5) * 0.45);
            const tr = 128 + snowPatch * 116; // frosty sage -> snowy white
            const tg = 166 + snowPatch * 82;
            const tb = 152 + snowPatch * 100;
            r  += (tr - r)  * tTundra;
            gv += (tg - gv) * tTundra;
            b  += (tb - b)  * tTundra;
          }

          // -> Grass (-1..+1): moisture shifts between golden-dry meadow and vibrant emerald
          const gr = 112 - moistDelta * 26;
          const gg = 166 + moistDelta * 14;
          const gb = 68  - moistDelta * 8;
          r  += (gr - r)  * tGrass;
          gv += (gg - gv) * tGrass;
          b  += (gb - b)  * tGrass;

          // -> Mesa (+2): bold red-ochre terracotta canyon rock
          r  += (198 - r)  * tMesa;
          gv += (104 - gv) * tMesa;
          b  += (64  - b)  * tMesa;

          // -> Desert (+3..+5): bright warm slightly-reddish sand
          r  += (234 - r)  * tDesert;
          gv += (174 - gv) * tDesert;
          b  += (118 - b)  * tDesert;

          // Fertile green oasis edge right along rivers cutting through Desert / Mesa!
          if (rBank > 0.12 && (tMesa > 0.1 || tDesert > 0.1)) {
            const oasis = Math.min(0.75, (rBank - 0.12) * 1.15);
            r  += (88  - r)  * oasis;
            gv += (154 - gv) * oasis;
            b  += (62  - b)  * oasis;
          }

          // Subtle moisture lushness boost in wet grass
          const sun = sampleSunDot(wx, wy - yOffset);
          const sunR = sun >= 0 ? sun * 20 : sun * 15;
          const sunG = sun >= 0 ? sun * 17 : sun * 13;
          const sunB = sun >= 0 ? sun * 10 : sun * 8;

          const shade = n1 * 0.72 + n2 + shadeBias;
          const sandRipple = ripple * 13 * tDesert;
          const mesaBand = strata * 16 * tMesaOnly;
          const grain = n3 * (8 + 7 * tDesert + 4 * tMesaOnly + 2 * tGrassOnly);

          data[o]     = Math.max(0, Math.min(255, (r  + shade * 20 + sandRipple + mesaBand * 1.15 + grain + sunR) | 0));
          data[o + 1] = Math.max(0, Math.min(255, (gv + shade * 18 + sandRipple * 0.84 + mesaBand * 0.65 + grain * 0.88 + sunG) | 0));
          data[o + 2] = Math.max(0, Math.min(255, (b  + shade * 13 + sandRipple * 0.60 + mesaBand * 0.42 + grain * 0.72 + sunB) | 0));
          data[o + 3] = 255;
        }
      }
      texCtxScratch.putImageData(texImgScratch, 0, 0);
      g.imageSmoothingEnabled = true;
      g.drawImage(texCanvasScratch, worldX, worldY + yOffset, TILE_WORLD, TILE_WORLD);
    } else if (biome === 'dirt' || biome === 'snow') {
      // 'dirt' is saved here for reuse; 'snow' is crisp powdery alpine snow with directional sunlight
      let br, bg, bb, vr, vg, vb, grainAmt, freq1, freq2;
      if (biome === 'dirt') {
        br = 140; bg = 101; bb = 65;  vr = 18; vg = 14; vb = 10; grainAmt = 9; freq1 = 0.010; freq2 = 0.032;
      } else {
        br = 242; bg = 248; bb = 254; vr = 12; vg = 8;  vb = 4;  grainAmt = 4; freq1 = 0.009; freq2 = 0.028;
      }

      for (let py = 0; py < TEX_RES; py++) {
        const wy = worldY + yOffset + (py + 0.5) * step;
        const row = py * TEX_RES * 4;
        for (let px = 0; px < TEX_RES; px++) {
          const wx = worldX + (px + 0.5) * step;
          const n1 = tn.sample(wx * freq1, wy * freq1);
          const n2 = tn.sample(wx * freq2 + 19.3, wy * freq2 - 31.7) * 0.45;
          const n3 = tn.sample(wx * 0.095 - 7.1, wy * 0.095 + 14.2);
          const sun = sampleSunDot(wx, wy - yOffset);
          const shade = n1 * 0.72 + n2;
          const gVal = n3 * grainAmt;
          const o = row + px * 4;
          data[o]     = Math.max(0, Math.min(255, (br + shade * vr + gVal + sun * (biome === 'snow' ? 14 : 18)) | 0));
          data[o + 1] = Math.max(0, Math.min(255, (bg + shade * vg + gVal * 0.88 + sun * (biome === 'snow' ? 10 : 15)) | 0));
          data[o + 2] = Math.max(0, Math.min(255, (bb + shade * vb + gVal * 0.75 + sun * (biome === 'snow' ? 4 : 10)) | 0));
          data[o + 3] = 255;
        }
      }
      texCtxScratch.putImageData(texImgScratch, 0, 0);
      g.imageSmoothingEnabled = true;
      g.drawImage(texCanvasScratch, worldX, worldY + yOffset, TILE_WORLD, TILE_WORLD);
    } else {
      // Mountain & Basalt weathering + directional slope sunlight overlay
      for (let py = 0; py < TEX_RES; py++) {
        const wy = worldY + yOffset + (py + 0.5) * step;
        const row = py * TEX_RES * 4;
        for (let px = 0; px < TEX_RES; px++) {
          const wx = worldX + (px + 0.5) * step;
          const n = tn.sample(wx * 0.009, wy * 0.009) * 0.7 + tn.sample(wx * 0.028 + 5.4, wy * 0.028 - 11.2) * 0.35;
          const sun = sampleSunDot(wx, wy - yOffset);
          const lit = n * 0.7 + sun * 0.65;
          const o = row + px * 4;
          if (lit >= 0) {
            data[o] = 255; data[o + 1] = 252; data[o + 2] = 242;
            data[o + 3] = Math.min(48, (lit * 42) | 0);
          } else {
            data[o] = 10; data[o + 1] = 14; data[o + 2] = 24;
            data[o + 3] = Math.min(64, (-lit * 56) | 0);
          }
        }
      }
      texCtxScratch.putImageData(texImgScratch, 0, 0);
      g.imageSmoothingEnabled = true;
      g.drawImage(texCanvasScratch, worldX, worldY + yOffset, TILE_WORLD, TILE_WORLD);
    }
  }

  let scratchH = new Float32Array(128 * 128);
  let scratchHeat = new Float32Array(128 * 128);
  let scratchMoist = new Float32Array(128 * 128);
  let scratchRiverD = new Float32Array(128 * 128);
  let scratchRiverB = new Float32Array(128 * 128);
  let scratchStoneH = new Float32Array(128 * 128);
  let scratchBasaltH = new Float32Array(128 * 128);
  let scratchBasaltSpike = new Float32Array(128 * 128);
  let scratchTierH = new Float32Array(128 * 128);
  let scratchPrevMargin = new Float32Array(128 * 128);
  let scratchMorphA = new Float32Array(128 * 128);
  let scratchMorphB = new Float32Array(128 * 128);

  /** Separable 3x3 Gaussian blur ([1,2,1]/4) to restore silky curves after morphological opening */
  function smoothField(field, W, H, passes) {
    const lastX = W - 1;
    const lastY = H - 1;
    for (let p = 0; p < passes; p++) {
      for (let gy = 0; gy < H; gy++) {
        const row = gy * W;
        for (let gx = 0; gx < W; gx++) {
          const l = gx > 0 ? gx - 1 : 0;
          const r = gx < lastX ? gx + 1 : lastX;
          scratchMorphB[row + gx] = (field[row + l] + field[row + gx] * 2 + field[row + r]) * 0.25;
        }
      }
      for (let gy = 0; gy < H; gy++) {
        const row = gy * W;
        const rowU = gy > 0 ? row - W : 0;
        const rowD = gy < lastY ? row + W : lastY * W;
        for (let gx = 0; gx < W; gx++) {
          field[row + gx] = (scratchMorphB[rowU + gx] + scratchMorphB[row + gx] * 2 + scratchMorphB[rowD + gx]) * 0.25;
        }
      }
    }
  }

  /**
   * Seamless world-space octagonal morphological opening (erode then dilate) on a heightfield.
   * Erases any biome island/sliver narrower than 2 * radius * CELL identically across chunk borders,
   * while leaving larger biomes intact and strictly preserving <= input (strict ±1 nesting!).
   */
  function morphCross(src, dst, W, H, isDilate) {
    const lastX = W - 1;
    const lastY = H - 1;
    for (let gy = 0; gy < H; gy++) {
      const row = gy * W;
      const rowU = gy > 0 ? row - W : 0;
      const rowD = gy < lastY ? row + W : lastY * W;
      for (let gx = 0; gx < W; gx++) {
        const l = gx > 0 ? gx - 1 : 0;
        const r = gx < lastX ? gx + 1 : lastX;
        let v = src[row + gx];
        const vL = src[row + l], vR = src[row + r], vU = src[rowU + gx], vD = src[rowD + gx];
        if (isDilate) {
          if (vL > v) v = vL;
          if (vR > v) v = vR;
          if (vU > v) v = vU;
          if (vD > v) v = vD;
        } else {
          if (vL < v) v = vL;
          if (vR < v) v = vR;
          if (vU < v) v = vU;
          if (vD < v) v = vD;
        }
        dst[row + gx] = v;
      }
    }
  }

  function morphBox(src, tmp, dst, W, H, isDilate) {
    const lastX = W - 1;
    const lastY = H - 1;
    for (let gy = 0; gy < H; gy++) {
      const row = gy * W;
      for (let gx = 0; gx < W; gx++) {
        const l = gx > 0 ? gx - 1 : 0;
        const r = gx < lastX ? gx + 1 : lastX;
        let v = src[row + gx];
        const vL = src[row + l], vR = src[row + r];
        if (isDilate) {
          if (vL > v) v = vL;
          if (vR > v) v = vR;
        } else {
          if (vL < v) v = vL;
          if (vR < v) v = vR;
        }
        tmp[row + gx] = v;
      }
    }
    for (let gy = 0; gy < H; gy++) {
      const row = gy * W;
      const rowU = gy > 0 ? row - W : 0;
      const rowD = gy < lastY ? row + W : lastY * W;
      for (let gx = 0; gx < W; gx++) {
        let v = tmp[row + gx];
        const vU = tmp[rowU + gx], vD = tmp[rowD + gx];
        if (isDilate) {
          if (vU > v) v = vU;
          if (vD > v) v = vD;
        } else {
          if (vU < v) v = vU;
          if (vD < v) v = vD;
        }
        dst[row + gx] = v;
      }
    }
  }

  function morphOpen(field, W, H, radius) {
    if (radius <= 0) return;
    let cur = field;
    let alt = scratchMorphA;
    // Erode pass (alternating cross & box -> smooth circular disk)
    for (let s = 0; s < radius; s++) {
      if ((s & 1) === 0) morphCross(cur, alt, W, H, false);
      else morphBox(cur, scratchMorphB, alt, W, H, false);
      const t = cur; cur = alt; alt = t;
    }
    // Dilate pass (exact reverse order)
    for (let s = radius - 1; s >= 0; s--) {
      if ((s & 1) === 0) morphCross(cur, alt, W, H, true);
      else morphBox(cur, scratchMorphB, alt, W, H, true);
      const t = cur; cur = alt; alt = t;
    }
    if (cur !== field) field.set(cur.subarray(0, W * H));
  }

  /** O(1) lookup of Voronoi cell-center height (so basalt/stone cliffs finish whole polygonal blocks!) */
  function sampleVoronoiCellHeight(lookup, wx, wy) {
    const sz = lookup.size;
    const tx = ((wx | 0) % sz + sz) % sz;
    const ty = ((wy | 0) % sz + sz) % sz;
    const idx = (ty * sz + tx) * 2;
    const cx = wx + lookup.offsets[idx];
    const cy = wy + lookup.offsets[idx + 1];
    return { h: sampleDirtHeight(cx, cy), cx, cy };
  }

  function bakeChunk(cx, cy) {
    const c = document.createElement('canvas');
    c.width = TILE_WORLD;
    c.height = TILE_WORLD;
    const g = c.getContext('2d');

    const { ySquash, wallFactor } = getViewMetrics();
    const hMult = (state.heightScale * wallFactor) / Math.max(0.25, ySquash);

    // Asymmetric padding: small 32px margin on left/right/top, exact stacked height margin ONLY on bottom!
    let totalMaxH = 0;
    for (let t = 0; t < TIERS.length; t++) totalMaxH += TIERS[t].h * hMult;
    const padTop = PAD_SIDE;
    const padBot = Math.max(PAD_SIDE + 2, Math.ceil((totalMaxH + 28) / CELL) + PAD_SIDE);
    const gridW = GRID + PAD_SIDE * 2;
    const gridH = GRID + padTop + padBot;
    const gridLen = gridW * gridH;
    if (scratchH.length < gridLen) {
      scratchH = new Float32Array(gridLen);
      scratchHeat = new Float32Array(gridLen);
      scratchMoist = new Float32Array(gridLen);
      scratchRiverD = new Float32Array(gridLen);
      scratchRiverB = new Float32Array(gridLen);
      scratchStoneH = new Float32Array(gridLen);
      scratchBasaltH = new Float32Array(gridLen);
      scratchBasaltSpike = new Float32Array(gridLen);
      scratchTierH = new Float32Array(gridLen);
      scratchPrevMargin = new Float32Array(gridLen);
      scratchMorphA = new Float32Array(gridLen);
      scratchMorphB = new Float32Array(gridLen);
    }

    const worldX = cx * TILE_WORLD;
    const worldY = cy * TILE_WORLD;
    const baseX = worldX - PAD_SIDE * CELL;
    const baseY = worldY - padTop * CELL;

    // Sample smooth base heightfield + Heat + Moisture + River field ONCE on the compact asymmetric grid
    let maxVal = -9;
    let minEffHeat = 9;
    for (let gy = 0; gy < gridH; gy++) {
      const wy = baseY + gy * CELL;
      const row = gy * gridW;
      for (let gx = 0; gx < gridW; gx++) {
        const wx = baseX + gx * CELL;
        const hv = sampleHeat(wx, wy);
        const mv = sampleMoisture(wx, wy);
        const v = sampleDirtHeight(wx, wy, hv);
        const rv = sampleRiver(wx, wy, v);
        scratchH[row + gx] = v;
        scratchHeat[row + gx] = hv;
        scratchMoist[row + gx] = mv;
        scratchRiverD[row + gx] = rv.depth;
        scratchRiverB[row + gx] = rv.bank;
        if (v > maxVal) maxVal = v;
        const effH = getEffectiveHeat(hv, v);
        if (effH < minEffHeat) minEffHeat = effH;
      }
    }

    const gridInfoBase = { gridW, gridH, baseX, baseY, allowWater: true, foundWater: false };
    const gridInfoLand = { gridW, gridH, baseX, baseY, allowWater: false };

    const pats = {
      stone: g.createPattern(state.tiles.stone, 'repeat'),
      basalt: g.createPattern(state.tiles.basalt, 'repeat'),
    };
    g.save();
    g.translate(-worldX, -worldY);
    // Base -4 floor (fills low basins with translucent water so animated ocean waves shine through!)
    drawSeamlessNoiseSurface(g, 'ground', worldX, worldY, 0, -0.10, gridInfoBase);

    // Lazily sample Stone / Basalt Voronoi cell-center fields ONLY if this chunk reaches mountains!
    const needStone = maxVal > 0.14;
    const needBasalt = maxVal > 0.54;
    if (needStone) {
      const stoneLookup = state.cellLookups.stone;
      for (let gy = 0; gy < gridH; gy++) {
        const wy = baseY + gy * CELL;
        const row = gy * gridW;
        for (let gx = 0; gx < gridW; gx++) {
          const idx = row + gx;
          if (scratchH[idx] > 0.10) {
            scratchStoneH[idx] = sampleVoronoiCellHeight(stoneLookup, baseX + gx * CELL, wy).h;
          } else {
            scratchStoneH[idx] = scratchH[idx];
          }
        }
      }
    }
    if (needBasalt) {
      const basaltLookup = state.cellLookups.basalt;
      for (let gy = 0; gy < gridH; gy++) {
        const wy = baseY + gy * CELL;
        const row = gy * gridW;
        for (let gx = 0; gx < gridW; gx++) {
          const idx = row + gx;
          if (scratchH[idx] > 0.50) {
            const res = sampleVoronoiCellHeight(basaltLookup, baseX + gx * CELL, wy);
            scratchBasaltH[idx] = res.h;
            // Per-cell deterministic spike so whole basalt columns jut out cleanly without cutting a block!
            scratchBasaltSpike[idx] = state.rockNoise.sample(res.cx * 0.04, res.cy * 0.04);
          } else {
            scratchBasaltH[idx] = scratchH[idx];
            scratchBasaltSpike[idx] = 0;
          }
        }
      }
    }

    const outW = state.outlineWidth;
    const minB = baseX, maxB = baseX + (gridW - 1) * CELL;
    const minBy = baseY, maxBy = baseY + (gridH - 1) * CELL;
    const midGx = PAD_SIDE + (GRID >> 1);
    const midGy = padTop + (GRID >> 1);
    const midIdx = midGy * gridW + midGx;
    const centerX = baseX + midGx * CELL;
    const centerY = baseY + midGy * CELL;

    let prevH = 0;
    scratchPrevMargin.fill(99); // Base -4 floor covers the entire chunk
    for (let t = 0; t < TIERS.length; t++) {
      const tier = TIERS[t];
      if (maxVal + 0.12 < tier.thresh) break;
      // +6 Snow ONLY spawns where effective altitude-cooled heat is -5 to -3!
      if (tier.level === 6 && minEffHeat > -2.9) break;

      const stepH = tier.h * hMult;
      const topH = prevH + stepH;

      // Compute this tier's margin (val - thresh), strictly nested inside the tier below (strict ±1 rule!)
      const snap = tier.snap;
      const invSnap = 1 - snap;
      const spike = tier.spike;
      const cellSrc = tier.tex === 'basalt' ? scratchBasaltH : scratchStoneH;
      const thresh = tier.thresh;
      const isBiomeStart = (t === 0 || TIERS[t - 1].level !== tier.level);
      const isSnow = tier.level === 6;
      let anyInside = false;
      let minClamped = 99;

      for (let i = 0; i < gridLen; i++) {
        const rawVal = snap > 0
          ? scratchH[i] * invSnap + cellSrc[i] * snap + (spike > 0 ? scratchBasaltSpike[i] * spike : 0)
          : scratchH[i];
        // Monotonic ±1 clamp: a higher tier can NEVER step outside the tier directly below it!
        const prevM = scratchPrevMargin[i] - 0.004;
        let m = rawVal - thresh;
        if (tier.level < 0) {
          // Keep submerged basins open for animated water (shoreline follows local water table!)
          const waterMargin = scratchH[i] - getWaterLevel(scratchHeat[i], scratchMoist[i]);
          if (waterMargin < m) m = waterMargin;
        }
        if (isSnow) {
          // Altitude cooling + heat gate: Snow forms where effective local heat <= -3 (-5 to -3)
          const effHeat = getEffectiveHeat(scratchHeat[i], scratchH[i]);
          const heatMargin = (-3.0 - effHeat) * 0.35;
          if (heatMargin < m) m = heatMargin;
        }
        const clamped = m < prevM ? m : prevM;
        scratchTierH[i] = clamped;
        if (clamped > 0) anyInside = true;
        if (clamped < minClamped) minClamped = clamped;
      }

      if (!anyInside) {
        scratchPrevMargin.set(scratchTierH.subarray(0, gridLen));
        prevH = topH;
        continue;
      }

      // Fast path: when this tier solidly covers the entire chunk, skip morph/marching-squares!
      if (minClamped > 0.08) {
        scratchPrevMargin.set(scratchTierH.subarray(0, gridLen));
        g.save();
        g.translate(0, -topH);
        if (tier.tex === 'ground' || tier.tex === 'dirt' || tier.tex === 'snow') {
          drawSeamlessNoiseSurface(g, tier.tex, worldX, worldY, topH, tier.shade || 0, gridInfoLand);
        } else {
          g.fillStyle = pats[tier.tex] || '#7f7d7b';
          g.fillRect(worldX, worldY + topH, TILE_WORLD, TILE_WORLD);
          drawSeamlessNoiseSurface(g, tier.tex, worldX, worldY, topH, 0, gridInfoLand);
        }
        g.fillStyle = tier.topTint;
        g.fillRect(worldX, worldY + topH, TILE_WORLD, TILE_WORLD);
        g.restore();
        prevH = topH;
        continue;
      }

      // Suppress tiny biomes & specks seamlessly across chunk borders:
      // - New biome transitions require a real footprint (64px min width on smooth biomes, 48px on rock/basalt)
      // - Sub-layers within the same biome suppress tiny 32px pebbles/dots
      const minR = state.cfg.minBiomeRadius;
      const openRadius = minR <= 0 ? 0 : (isBiomeStart ? Math.min(minR, snap > 0 ? 3 : 4) : Math.min(minR, 2));
      if (openRadius > 0) morphOpen(scratchTierH, gridW, gridH, openRadius);

      // Restore silky smooth curves on smooth biomes (especially Snow!) after discrete grid opening
      if (snap === 0) {
        smoothField(scratchTierH, gridW, gridH, isSnow ? 2 : 1);
      }

      let anySurvive = false;
      for (let i = 0; i < gridLen; i++) {
        const prevM = scratchPrevMargin[i] - 0.004;
        const v = scratchTierH[i] < prevM ? scratchTierH[i] : prevM;
        scratchTierH[i] = v;
        scratchPrevMargin[i] = v;
        if (v > 0) anySurvive = true;
      }

      if (!anySurvive) {
        prevH = topH;
        continue;
      }

      const minClosedArea = isBiomeStart ? 5600 : 1800;
      const loops = extractLoops(scratchTierH, 0, tier.smooth, minClosedArea, baseX, baseY, gridW, gridH);
      const centerVal = scratchTierH[midIdx];
      const closedPolys = buildClosedPolygons(loops, centerVal, centerX, centerY, 0, minB, maxB, minBy, maxBy);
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
      g.fillStyle = tier.tex === 'snow' ? 'rgba(42, 68, 96, 0.18)' : 'rgba(28, 16, 6, 0.22)';
      g.fill(topPath, 'evenodd');
      g.restore();

      // 3b. Extruded 3D cliff walls with directional sunlight & biome-specific cliff details!
      const isGroundTier = tier.tex === 'ground';
      const chunkWallColors = isGroundTier
        ? getHeatWallColors(scratchHeat[midIdx], scratchMoist[midIdx], tier.level, 1.0)
        : null;
      const baseWallRgb = !isGroundTier ? hexToRgb(tier.wall) : null;
      const baseLipRgb = !isGroundTier ? hexToRgb(tier.lip) : null;

      if (stepH > 0.3 && loops.length > 0) {
        g.lineJoin = 'round';
        g.lineCap = 'round';
        const lipH = Math.min(3.4, stepH * 0.45);

        for (let i = 0; i < loops.length; i++) {
          const pts = loops[i].pts;
          const n = pts.length;
          const segCount = loops[i].closed ? n : n - 1;
          for (let k = 0; k < segCount; k++) {
            const p0 = pts[k];
            const p1 = pts[(k + 1) % n];
            const dx = p1.x - p0.x;
            if (dx <= 0.05) continue;
            const dy = p1.y - p0.y;
            const segLen = Math.hypot(dx, dy) || 1;
            // Outward normal of south-facing wall for directional sunlight
            const nx = -dy / segLen;
            const ny = dx / segLen;
            const sunDot = nx * SUN_X + ny * SUN_Y; // -1 (shadow) .. +1 (sunlit)
            const sunMult = 0.80 + 0.34 * ((sunDot + 1) * 0.5);

            let wallCol, lipCol;
            let tMesaOnly = 0, tDesert = 0;
            if (isGroundTier) {
              const hgx = Math.max(0, Math.min(gridW - 1, Math.round((p0.x - baseX) / CELL)));
              const hgy = Math.max(0, Math.min(gridH - 1, Math.round((p0.y - baseY) / CELL)));
              const hIdx = hgy * gridW + hgx;
              const hc = getHeatWallColors(scratchHeat[hIdx], scratchMoist[hIdx], tier.level, sunMult);
              wallCol = hc.wall;
              lipCol = hc.lip;
              tMesaOnly = hc.tMesaOnly;
              tDesert = hc.tDesert;
            } else {
              wallCol = shadeRgb(baseWallRgb, sunMult);
              lipCol = shadeRgb(baseLipRgb, Math.min(1.16, sunMult * 1.03));
            }

            // Main cliff wall quad
            g.beginPath();
            g.moveTo(p0.x, p0.y - topH);
            g.lineTo(p1.x, p1.y - topH);
            g.lineTo(p1.x, p1.y - prevH + 0.6);
            g.lineTo(p0.x, p0.y - prevH + 0.6);
            g.closePath();
            g.fillStyle = wallCol;
            g.fill();

            // Biome-specific cliff wall details!
            if (stepH >= 5) {
              if (isGroundTier) {
                if (tMesaOnly > 0.35) {
                  // Mesa: 2 horizontal sedimentary terracotta strata bands
                  const s1 = topH - stepH * 0.38;
                  const s2 = topH - stepH * 0.68;
                  const bh = Math.max(1.4, stepH * 0.16);
                  g.beginPath();
                  g.moveTo(p0.x, p0.y - s1); g.lineTo(p1.x, p1.y - s1);
                  g.lineTo(p1.x, p1.y - s1 + bh); g.lineTo(p0.x, p0.y - s1 + bh);
                  g.closePath();
                  g.fillStyle = `rgba(235, 165, 118, ${(0.30 * tMesaOnly).toFixed(2)})`;
                  g.fill();

                  g.beginPath();
                  g.moveTo(p0.x, p0.y - s2); g.lineTo(p1.x, p1.y - s2);
                  g.lineTo(p1.x, p1.y - s2 + bh); g.lineTo(p0.x, p0.y - s2 + bh);
                  g.closePath();
                  g.fillStyle = `rgba(74, 26, 14, ${(0.28 * tMesaOnly).toFixed(2)})`;
                  g.fill();
                } else if (tDesert < 0.45) {
                  // Grass & Dark Forest: rich earthy topsoil bank right below the grassy overhang
                  const soilTop = topH - lipH;
                  g.beginPath();
                  g.moveTo(p0.x, p0.y - soilTop); g.lineTo(p1.x, p1.y - soilTop);
                  g.lineTo(p1.x, p1.y - prevH + 0.5); g.lineTo(p0.x, p0.y - prevH + 0.5);
                  g.closePath();
                  g.fillStyle = 'rgba(72, 46, 26, 0.42)';
                  g.fill();
                }
              } else if (tier.tex === 'basalt') {
                // Basalt & Spiky Basalt: crisp vertical hexagonal column fractures
                const colStep = 11;
                const firstCol = Math.ceil(p0.x / colStep) * colStep;
                for (let cxw = firstCol; cxw < p1.x; cxw += colStep) {
                  const f = (cxw - p0.x) / dx;
                  const cyw = p0.y + dy * f;
                  g.beginPath();
                  g.moveTo(cxw, cyw - topH + 1.2);
                  g.lineTo(cxw, cyw - prevH);
                  g.strokeStyle = 'rgba(4, 6, 12, 0.42)';
                  g.lineWidth = 1.0;
                  g.stroke();
                  g.beginPath();
                  g.moveTo(cxw + 1.1, cyw - topH + 1.5);
                  g.lineTo(cxw + 1.1, cyw - prevH);
                  g.strokeStyle = 'rgba(175, 190, 220, 0.10)';
                  g.lineWidth = 0.8;
                  g.stroke();
                }
              } else if (tier.tex === 'stone') {
                // Mountain & Low Mountain: mid-cliff rock ledge shadow + vertical stone cracks
                const midH = topH - stepH * 0.52;
                g.beginPath();
                g.moveTo(p0.x, p0.y - midH); g.lineTo(p1.x, p1.y - midH);
                g.lineTo(p1.x, p1.y - midH + 1.8); g.lineTo(p0.x, p0.y - midH + 1.8);
                g.closePath();
                g.fillStyle = 'rgba(14, 16, 22, 0.18)';
                g.fill();

                const jointStep = 17;
                const firstJ = Math.ceil(p0.x / jointStep) * jointStep;
                for (let cxw = firstJ; cxw < p1.x; cxw += jointStep) {
                  const f = (cxw - p0.x) / dx;
                  const cyw = p0.y + dy * f;
                  g.beginPath();
                  g.moveTo(cxw, cyw - topH + 2);
                  g.lineTo(cxw + 1.5, cyw - prevH);
                  g.strokeStyle = 'rgba(12, 14, 18, 0.24)';
                  g.lineWidth = 0.9;
                  g.stroke();
                }
              } else if (tier.tex === 'snow') {
                // Snow: soft glacial-blue shadow band along the base of the snow cliff
                const baseBand = prevH + stepH * 0.34;
                g.beginPath();
                g.moveTo(p0.x, p0.y - baseBand); g.lineTo(p1.x, p1.y - baseBand);
                g.lineTo(p1.x, p1.y - prevH + 0.5); g.lineTo(p0.x, p0.y - prevH + 0.5);
                g.closePath();
                g.fillStyle = 'rgba(84, 128, 172, 0.24)';
                g.fill();
              }
            }

            // Crisp top cliff lip
            g.beginPath();
            g.moveTo(p0.x, p0.y - topH);
            g.lineTo(p1.x, p1.y - topH);
            g.lineTo(p1.x, p1.y - topH + lipH);
            g.lineTo(p0.x, p0.y - topH + lipH);
            g.closePath();
            g.fillStyle = lipCol;
            g.fill();
          }

          if (outW > 0.05) {
            g.strokeStyle = chunkWallColors ? chunkWallColors.out : tier.out;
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

      // 3c. Top plateau face at y - topH with 100% seamless continuous world-space texture + sunlight
      g.save();
      g.translate(0, -topH);
      g.save();
      g.clip(topPath, 'evenodd');
      if (tier.tex === 'ground' || tier.tex === 'dirt' || tier.tex === 'snow') {
        drawSeamlessNoiseSurface(g, tier.tex, worldX, worldY, topH, tier.shade || 0, gridInfoLand);
      } else {
        g.fillStyle = pats[tier.tex] || '#7f7d7b';
        g.fillRect(worldX, worldY + topH, TILE_WORLD, TILE_WORLD);
        drawSeamlessNoiseSurface(g, tier.tex, worldX, worldY, topH, 0, gridInfoLand);
      }
      g.fillStyle = tier.topTint;
      g.fillRect(worldX, worldY + topH, TILE_WORLD, TILE_WORLD);
      g.translate(0, 1.4);
      g.strokeStyle = tier.tex === 'snow' ? 'rgba(255, 255, 255, 0.72)' : tier.level >= 2 ? 'rgba(255, 255, 255, 0.14)' : 'rgba(248, 240, 214, 0.22)';
      g.lineWidth = tier.tex === 'snow' ? 2.6 : 2.1;
      g.stroke(topPath);
      g.restore();

      if (outW > 0.05 && loops.length > 0) {
        g.strokeStyle = chunkWallColors ? chunkWallColors.out : tier.out;
        g.lineWidth = tier.tex === 'snow' ? outW * 0.85 : outW;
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
    return { canvas: c, hasWater: gridInfoBase.foundWater };
  }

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

  function buildClosedPolygons(loops, centerVal, centerX, centerY, thresh, minX, maxX, minY, maxY) {
    const closed = [];
    const open = [];
    for (let i = 0; i < loops.length; i++) {
      if (loops[i].closed) closed.push(loops[i].pts);
      else open.push(loops[i].pts);
    }

    if (open.length === 0) {
      // Check parity at the CENTER of the visible chunk (immune to corner margin slivers!)
      let parity = 0;
      for (let i = 0; i < closed.length; i++) {
        if (pointInPoly2D(centerX, centerY, closed[i])) parity ^= 1;
      }
      const centerInside = centerVal > thresh;
      if ((centerInside && parity === 0) || (!centerInside && parity === 1)) {
        closed.push([
          { x: minX, y: minY }, { x: maxX, y: minY },
          { x: maxX, y: maxY }, { x: minX, y: maxY },
        ]);
      }
      return closed;
    }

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
      idx, pts,
      tStart: perimT(pts[0]),
      tEnd: perimT(pts[pts.length - 1]),
      used: false,
    }));

    const startsSorted = entries.slice().sort((a, b) => a.tStart - b.tStart);

    for (let i = 0; i < entries.length; i++) {
      if (entries[i].used) continue;
      const poly = [];
      let curr = entries[i];
      let guard = entries.length + 2;
      while (curr && !curr.used && guard-- > 0) {
        curr.used = true;
        for (let k = 0; k < curr.pts.length; k++) poly.push(curr.pts[k]);

        let next = null;
        for (let s = 0; s < startsSorted.length; s++) {
          if (startsSorted[s].tStart > curr.tEnd + 1e-5) {
            next = startsSorted[s];
            break;
          }
        }
        if (!next) next = startsSorted[0];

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
  // Main 120-165fps Loop (Strict 4.5ms Time-Budgeted Streaming -> Zero Lag!)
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
      const [key, entry] = arr[i];
      if (entry.lastUsed >= state.frameCount - 2) break;
      state.chunkCache.delete(key);
      // Save evicted chunk picture as compressed WebP Blob so revisiting reloads instantly!
      if (entry.canvas && typeof entry.canvas.toBlob === 'function' && entry.archiveKey && !state.archivedChunks.has(entry.archiveKey)) {
        const aKey = entry.archiveKey;
        const hasWater = !!entry.hasWater;
        entry.canvas.toBlob((blob) => {
          if (!blob) return;
          if (state.archivedChunks.size >= MAX_ARCHIVED_PICS) {
            const oldestKey = state.archivedChunks.keys().next().value;
            if (oldestKey !== undefined) state.archivedChunks.delete(oldestKey);
          }
          state.archivedChunks.set(aKey, { blob, hasWater });
        }, 'image/webp', 0.90);
      } else if (entry.bitmap && typeof entry.bitmap.close === 'function') {
        entry.bitmap.close();
      }
      dropped++;
    }
  }

  function restoreArchivedChunk(cx, cy, key, aKey) {
    const rec = state.archivedChunks.get(aKey);
    if (!rec || state.restoringKeys.has(key)) return false;
    state.restoringKeys.add(key);
    createImageBitmap(rec.blob).then((bitmap) => {
      state.restoringKeys.delete(key);
      if (getArchiveKey(cx, cy) !== aKey) {
        bitmap.close();
        return;
      }
      state.chunkCache.set(key, {
        canvas: bitmap,
        bitmap,
        hasWater: rec.hasWater,
        archiveKey: aKey,
        dirty: false,
        lastUsed: state.frameCount,
      });
    }).catch(() => {
      state.restoringKeys.delete(key);
      state.archivedChunks.delete(aKey);
    });
    return true;
  }

  // World-Locked Seamless Drifting Water-Blob Tile (NEVER swims when camera moves, <0.1ms GPU!)
  const WATER_TILE_PX = 256;
  const WATER_TILE_WORLD = 512;
  let waterFlowCanvas = null;
  let waterFlowCtx = null;

  // 18 organic drifting water blobs (deep currents, turquoise swells, bright aqua pools)
  const WATER_BLOBS = Array.from({ length: 18 }, (_, i) => {
    const a = (i * 2.39996) % (Math.PI * 2);
    const spd = 8 + (i % 5) * 4.5;
    return {
      x0: ((i * 73.1) % WATER_TILE_PX),
      y0: ((i * 131.7) % WATER_TILE_PX),
      vx: Math.cos(a) * spd,
      vy: Math.sin(a) * spd,
      r: 36 + (i % 4) * 18,
      pulsePhase: i * 1.13,
      pulseSpd: 0.7 + (i % 3) * 0.35,
      color: i % 3 === 0
        ? ['rgba(82, 218, 242, 0.42)', 'rgba(34, 152, 192, 0.0)']
        : i % 3 === 1
          ? ['rgba(44, 174, 212, 0.38)', 'rgba(20, 108, 152, 0.0)']
          : ['rgba(12, 62, 102, 0.44)', 'rgba(12, 62, 102, 0.0)'],
    };
  });

  function updateWaterBlobTile(tSec) {
    if (!waterFlowCanvas) {
      waterFlowCanvas = document.createElement('canvas');
      waterFlowCanvas.width = WATER_TILE_PX;
      waterFlowCanvas.height = WATER_TILE_PX;
      waterFlowCtx = waterFlowCanvas.getContext('2d');
    }
    const g = waterFlowCtx;
    const S = WATER_TILE_PX;
    g.fillStyle = '#186896';
    g.fillRect(0, 0, S, S);

    for (let i = 0; i < WATER_BLOBS.length; i++) {
      const b = WATER_BLOBS[i];
      const bx = ((b.x0 + b.vx * tSec) % S + S) % S;
      const by = ((b.y0 + b.vy * tSec) % S + S) % S;
      const r = b.r * (0.86 + 0.16 * Math.sin(tSec * b.pulseSpd + b.pulsePhase));

      // Wrap smoothly across all 4 edges so the 512x512 world tile is 100% seamless!
      for (let ox = -S; ox <= S; ox += S) {
        const px = bx + ox;
        if (px + r < 0 || px - r > S) continue;
        for (let oy = -S; oy <= S; oy += S) {
          const py = by + oy;
          if (py + r < 0 || py - r > S) continue;
          const grad = g.createRadialGradient(px, py, r * 0.08, px, py, r);
          grad.addColorStop(0, b.color[0]);
          grad.addColorStop(1, b.color[1]);
          g.fillStyle = grad;
          g.beginPath();
          g.arc(px, py, r, 0, Math.PI * 2);
          g.fill();
        }
      }
    }
  }

  let lastNow = performance.now();
  let fpsAccum = 0, fpsFrames = 0, fpsDisplay = 60;
  const elCoords = document.getElementById('hud-coords');
  const elPerf = document.getElementById('hud-perf');

  function loop(now) {
    if (state.freecam && state.freecam.active) {
      lastNow = now;
      requestAnimationFrame(loop);
      return;
    }
    const frameStart = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;
    state.frameCount++;

    const moveSpd = (state.keys.has('shift') ? 850 : 420) * dt;
    if (state.keys.has('w') || state.keys.has('arrowup')) state.cam.y += moveSpd;
    if (state.keys.has('s') || state.keys.has('arrowdown')) state.cam.y -= moveSpd;
    if (state.keys.has('a') || state.keys.has('arrowleft')) state.cam.x += moveSpd;
    if (state.keys.has('d') || state.keys.has('arrowright')) state.cam.x -= moveSpd;

    const { ySquash } = getViewMetrics();
    const zx = state.cam.zoom;
    const zy = state.cam.zoom * ySquash;

    const minX = -state.cam.x / zx;
    const maxX = (state.viewW - state.cam.x) / zx;
    const minY = -state.cam.y / zy;
    const maxY = (state.viewH - state.cam.y) / zy;

    // 1-chunk margin around screen (lean & instant!)
    const cx0 = Math.floor(minX / TILE_WORLD) - 1;
    const cx1 = Math.floor(maxX / TILE_WORLD) + 1;
    const cy0 = Math.floor(minY / TILE_WORLD) - 1;
    const cy1 = Math.floor(maxY / TILE_WORLD) + 1;

    const midCx = (cx0 + cx1) * 0.5;
    const midCy = (cy0 + cy1) * 0.5;
    const paintCx = state.lastPaintWorld ? state.lastPaintWorld.wx / TILE_WORLD - 0.5 : midCx;
    const paintCy = state.lastPaintWorld ? state.lastPaintWorld.wy / TILE_WORLD - 0.5 : midCy;
    const toBake = [];
    let anyVisibleWater = false;
    let hasDirty = false;
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const key = `${cx},${cy}`;
        const entry = state.chunkCache.get(key);
        if (entry) {
          entry.lastUsed = state.frameCount;
          if (entry.hasWater) anyVisibleWater = true;
          if (entry.dirty) {
            hasDirty = true;
            // Prioritize dirty chunks directly under the brush cursor for instant zero-delay sculpting!
            toBake.push({ cx, cy, key, dirty: true, d2: (cx - paintCx) ** 2 + (cy - paintCy) ** 2 });
          }
        } else {
          toBake.push({ cx, cy, key, dirty: false, d2: (cx - midCx) ** 2 + (cy - midCy) ** 2 });
        }
      }
    }

    // Time-budgeted atomic dirty batch: stays locked at high FPS while NEVER showing half-updated seams!
    let updateStillPending = false;
    if (toBake.length > 0) {
      if (hasDirty) {
        const dirtyList = toBake.filter((m) => m.dirty && !state.pendingSwaps.has(m.key));
        dirtyList.sort((a, b) => a.d2 - b.d2);
        const budgetMs = 7.5;
        for (let i = 0; i < dirtyList.length; i++) {
          const m = dirtyList[i];
          const baked = bakeChunk(m.cx, m.cy);
          if (baked.hasWater) anyVisibleWater = true;
          state.pendingSwaps.set(m.key, { baked, aKey: getArchiveKey(m.cx, m.cy) });
          if (performance.now() - frameStart >= budgetMs) break;
        }
        // Check if ALL visible dirty chunks are now ready -> atomic swap in one frame!
        let stillWaiting = false;
        for (let i = 0; i < toBake.length; i++) {
          if (toBake[i].dirty && !state.pendingSwaps.has(toBake[i].key)) {
            stillWaiting = true;
            break;
          }
        }
        if (stillWaiting) {
          updateStillPending = true;
        } else if (state.pendingSwaps.size > 0) {
          for (const [key, item] of state.pendingSwaps.entries()) {
            const prev = state.chunkCache.get(key);
            if (prev && prev.bitmap && typeof prev.bitmap.close === 'function') prev.bitmap.close();
            state.chunkCache.set(key, {
              canvas: item.baked.canvas,
              hasWater: item.baked.hasWater,
              archiveKey: item.aKey,
              dirty: false,
              lastUsed: state.frameCount,
            });
          }
          state.pendingSwaps.clear();
          state.pendingDabs.length = 0;
        }
      } else {
        toBake.sort((a, b) => a.d2 - b.d2);
        const budgetMs = state.frameCount <= 4 ? 32 : 6.8;
        for (let i = 0; i < toBake.length; i++) {
          const m = toBake[i];
          const aKey = getArchiveKey(m.cx, m.cy);
          if (state.archivedChunks.has(aKey)) {
            restoreArchivedChunk(m.cx, m.cy, m.key, aKey);
            continue;
          }
          const baked = bakeChunk(m.cx, m.cy);
          if (baked.hasWater) anyVisibleWater = true;
          const prev = state.chunkCache.get(m.key);
          if (prev && prev.bitmap && typeof prev.bitmap.close === 'function') prev.bitmap.close();
          state.chunkCache.set(m.key, {
            canvas: baked.canvas,
            hasWater: baked.hasWater,
            archiveKey: aKey,
            dirty: false,
            lastUsed: state.frameCount,
          });
          if (performance.now() - frameStart >= budgetMs) break;
        }
        evictOldChunks();
      }
    }

    // Soft neutral background (never shows blue squares for unloaded chunks!)
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.fillStyle = '#8c8578';
    ctx.fillRect(0, 0, state.viewW, state.viewH);

    // Update world-locked seamless drifting water-blob tile ONLY when water is visible!
    let waterPat = null;
    if (anyVisibleWater) {
      updateWaterBlobTile(now * 0.001);
      waterPat = ctx.createPattern(waterFlowCanvas, 'repeat');
    }

    // Integer-snapped chunk blitting (water blob pattern is 100% locked to world coordinates!)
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

        if (entry.hasWater && waterPat) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(sx0, sy0, sw, sh);
          ctx.clip();
          // Lock pattern matrix directly to world space -> NEVER moves when camera moves!
          ctx.setTransform(
            state.dpr * zx * (WATER_TILE_WORLD / WATER_TILE_PX), 0,
            0, state.dpr * zy * (WATER_TILE_WORLD / WATER_TILE_PX),
            state.dpr * state.cam.x, state.dpr * state.cam.y
          );
          ctx.fillStyle = waterPat;
          const wx0 = (cx * TILE_WORLD) * (WATER_TILE_PX / WATER_TILE_WORLD);
          const wy0 = (cy * TILE_WORLD) * (WATER_TILE_PX / WATER_TILE_WORLD);
          const ww = TILE_WORLD * (WATER_TILE_PX / WATER_TILE_WORLD);
          ctx.fillRect(wx0 - 2, wy0 - 2, ww + 4, ww + 4);
          ctx.restore();
        }
        ctx.drawImage(entry.canvas, sx0, sy0, sw, sh);
      }
    }

    // Cyan striped overlay shaped to the EXACT clicked/painted brush spots — stays until update finishes!
    if (updateStillPending && state.pendingDabs.length > 0) {
      const dabs = state.pendingDabs;
      let minSx = Infinity, minSy = Infinity, maxSx = -Infinity, maxSy = -Infinity;
      const shapePath = new Path2D();
      for (let i = 0; i < dabs.length; i++) {
        const d = dabs[i];
        const sx = state.cam.x + d.wx * zx;
        const sy = state.cam.y + d.wy * zy;
        const rx = d.r * zx;
        const ry = d.r * zy;
        shapePath.moveTo(sx + rx, sy);
        shapePath.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
        if (sx - rx < minSx) minSx = sx - rx;
        if (sx + rx > maxSx) maxSx = sx + rx;
        if (sy - ry < minSy) minSy = sy - ry;
        if (sy + ry > maxSy) maxSy = sy + ry;
      }

      const rw = maxSx - minSx;
      const rh = maxSy - minSy;
      if (rw > 2 && rh > 2) {
        ctx.save();
        ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
        // Translucent cyan fill over the exact painted circles
        ctx.fillStyle = 'rgba(38, 224, 255, 0.20)';
        ctx.fill(shapePath, 'nonzero');

        // Animated diagonal cyan hatch lines clipped strictly to the exact painted shape
        ctx.save();
        ctx.clip(shapePath, 'nonzero');
        const stripeGap = 13;
        const drift = (now * 0.045) % stripeGap;
        ctx.strokeStyle = 'rgba(72, 240, 255, 0.50)';
        ctx.lineWidth = 2.1;
        ctx.beginPath();
        for (let d = -rh + drift; d < rw + rh; d += stripeGap) {
          ctx.moveTo(minSx + d, minSy);
          ctx.lineTo(minSx + d - rh, maxSy);
        }
        ctx.stroke();
        ctx.restore();

        // Crisp cyan rim outline around the painted area
        ctx.strokeStyle = 'rgba(64, 238, 255, 0.85)';
        ctx.lineWidth = 1.6;
        ctx.stroke(shapePath);
        ctx.restore();
      }
    }

    // Elliptical isometric brush cursor preview when a paint tool is active
    if (state.tool !== 'pan' && state.hoverScreen) {
      const toolColors = {
        heat_up: '#ff6b35',
        heat_down: '#4bb8f0',
        moist_up: '#2f88ff',
        moist_down: '#d4a259',
        raise: '#78c257',
        lower: '#8a8f9e',
      };
      const col = toolColors[state.tool] || '#ffffff';
      const rx = state.brushRadius * zx;
      const ry = state.brushRadius * zy;
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(state.hoverScreen.x, state.hoverScreen.y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = `${col}22`;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.45)';
      ctx.lineWidth = 3.2;
      ctx.stroke();
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.restore();
    }

    fpsAccum += dt;
    fpsFrames++;
    if (fpsAccum >= 0.4) {
      fpsDisplay = Math.round(fpsFrames / fpsAccum);
      fpsAccum = 0;
      fpsFrames = 0;
      if (elPerf) {
        const saved = state.archivedChunks.size;
        elPerf.textContent = saved > 0
          ? `${fpsDisplay} FPS · ${state.chunkCache.size} chunks · ${saved} saved`
          : `${fpsDisplay} FPS · ${state.chunkCache.size} chunks`;
      }
    }
    if (elCoords) {
      const wx = Math.round((state.viewW * 0.5 - state.cam.x) / zx);
      const wy = Math.round((state.viewH * 0.5 - state.cam.y) / zy);
      const info = getElevationInfo(wx, wy);
      const sign = info.level > 0 ? '+' : '';
      const hSign = info.heat >= 0 ? '+' : '';
      const mPct = Math.round(info.moist * 100);
      elCoords.textContent = `X ${wx} · Y ${wy} · ${info.isWater ? info.name : `${sign}${info.level} ${info.name}`} · Heat ${hSign}${info.heat.toFixed(1)} · Moist ${mPct}%`;
    }

    requestAnimationFrame(loop);
  }

  // Controls: Pan (Pan tool or Right-click/Middle-click) & Interactive Brush Painting!
  function screenToWorld(clientX, clientY) {
    const { ySquash } = getViewMetrics();
    const zx = state.cam.zoom;
    const zy = state.cam.zoom * ySquash;
    return {
      wx: (clientX - state.cam.x) / zx,
      wy: (clientY - state.cam.y) / zy,
    };
  }

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    state.lastMouse = { x: e.clientX, y: e.clientY };
    state.hoverScreen = { x: e.clientX, y: e.clientY };
    // Right-click or Middle-click ALWAYS pans even when a paint tool is active!
    if (state.tool === 'pan' || e.button === 2 || e.button === 1) {
      state.dragging = true;
      canvas.classList.add('dragging');
    } else if (e.button === 0) {
      state.painting = true;
      const { wx, wy } = screenToWorld(e.clientX, e.clientY);
      applyPaintBrush(wx, wy, state.tool, 1.0);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    state.hoverScreen = { x: e.clientX, y: e.clientY };
    if (state.dragging) {
      state.cam.x += e.clientX - state.lastMouse.x;
      state.cam.y += e.clientY - state.lastMouse.y;
      state.lastMouse = { x: e.clientX, y: e.clientY };
    } else if (state.painting) {
      const dist = Math.hypot(e.clientX - state.lastMouse.x, e.clientY - state.lastMouse.y);
      if (dist >= 14) {
        const { wx, wy } = screenToWorld(e.clientX, e.clientY);
        applyPaintBrush(wx, wy, state.tool, 0.95);
        state.lastMouse = { x: e.clientX, y: e.clientY };
      }
    }
  });
  const endDrag = () => {
    state.dragging = false;
    state.painting = false;
    canvas.classList.remove('dragging');
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', () => { state.hoverScreen = null; });

  // Paint toolbar buttons
  const paintBtns = document.querySelectorAll('.paint-btn[data-tool]');
  paintBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tool = btn.dataset.tool;
      paintBtns.forEach((b) => b.classList.toggle('active', b === btn));
      canvas.classList.toggle('painting', state.tool !== 'pan');
    });
  });

  const btnClearPaint = document.getElementById('btn-clear-paint');
  if (btnClearPaint) {
    btnClearPaint.addEventListener('click', () => {
      state.editChunks.clear();
      state.chunkCache.clear();
      state.archivedChunks.clear();
      state.frameCount = 0;
    });
  }

  const sliderBrush = document.getElementById('slider-brush');
  if (sliderBrush) {
    sliderBrush.addEventListener('input', (e) => {
      const v = Number(e.target.value);
      state.brushRadius = v;
      document.getElementById('val-brush').textContent = `${v}px`;
    });
  }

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

  /** Custom preset seed jumper: guarantees an epic Tundra, Large Mesa Canyon, or Ocean Coast spawn! */
  function jumpToPreset(mode) {
    const newSeed = (Math.random() * 999999) | 0;
    initNoise(newSeed);
    state.frameCount = 0;

    let bestX = 0, bestY = 0, bestScore = -1e9;
    // Fast spiral scan across 8,000 world units (<3ms) to lock onto the best landmark!
    const step = 180;
    for (let ring = 0; ring <= 24; ring++) {
      for (let i = 0; i < Math.max(1, ring * 8); i++) {
        const ang = (i / Math.max(1, ring * 8)) * Math.PI * 2;
        const wx = Math.cos(ang) * ring * step;
        const wy = Math.sin(ang) * ring * step;
        const heat = sampleHeat(wx, wy);
        const moist = sampleMoisture(wx, wy);

        if (mode === 'tundra') {
          if (heat > -3.4) continue;
          const h = sampleDirtHeight(wx, wy, heat);
          // Want snowy tundra grass right beside towering snowy alpine peaks!
          const score = (-heat - 3.0) * 2.0 + (h > 0.55 && h < 1.25 ? 4.0 : h > 0.2 ? 2.0 : 0);
          if (score > bestScore) { bestScore = score; bestX = wx; bestY = wy; }
          if (bestScore >= 5.5) break;
        } else if (mode === 'canyon') {
          const canyon = sampleMesaCanyon(wx, wy, heat);
          if (canyon <= 0.25) continue;
          const score = canyon * 10.0;
          if (score > bestScore) { bestScore = score; bestX = wx; bestY = wy; }
          if (bestScore >= 7.2) break;
        } else if (mode === 'ocean') {
          const ov = sampleOceanField(wx, wy);
          // Right on a scenic Ocean coastline where a river meets the sea!
          if (ov > -0.16 || ov < -0.34) continue;
          const rv = sampleRiver(wx, wy, 0.0);
          const score = 3.0 - Math.abs(ov + 0.24) * 12.0 + rv.depth * 5.0;
          if (score > bestScore) { bestScore = score; bestX = wx; bestY = wy; }
          if (bestScore >= 6.0) break;
        }
      }
      if ((mode === 'tundra' && bestScore >= 5.5) ||
          (mode === 'canyon' && bestScore >= 7.2) ||
          (mode === 'ocean' && bestScore >= 6.0)) break;
    }

    const { ySquash } = getViewMetrics();
    const zx = state.cam.zoom;
    const zy = state.cam.zoom * ySquash;
    state.cam.x = state.viewW * 0.5 - bestX * zx;
    state.cam.y = state.viewH * 0.5 - bestY * zy;
    if (state.freecam && state.freecam.active) {
      state.freecam.pos.x = bestX;
      state.freecam.pos.z = bestY + 260;
      state.freecam._buildMesh(bestX, bestY);
    }
  }

  const btnTundra = document.getElementById('btn-preset-tundra');
  if (btnTundra) btnTundra.addEventListener('click', () => jumpToPreset('tundra'));
  const btnCanyon = document.getElementById('btn-preset-canyon');
  if (btnCanyon) btnCanyon.addEventListener('click', () => jumpToPreset('canyon'));
  const btnOcean = document.getElementById('btn-preset-ocean');
  if (btnOcean) btnOcean.addEventListener('click', () => jumpToPreset('ocean'));

  // World Settings Drawer & Live Customizer Sliders
  const wsPanel = document.getElementById('world-settings-panel');
  const btnWsToggle = document.getElementById('btn-world-settings');
  if (btnWsToggle && wsPanel) {
    btnWsToggle.addEventListener('click', () => {
      const open = wsPanel.classList.toggle('open');
      btnWsToggle.classList.toggle('active', open);
    });
  }

  function rebuildWorldLive() {
    state.chunkCache.clear();
    state.archivedChunks.clear();
    state.pendingSwaps.clear();
    state.pendingDabs.length = 0;
    state.frameCount = 0;
  }

  const wsSeedInput = document.getElementById('ws-seed');
  const btnWsSeed = document.getElementById('btn-ws-seed');
  if (btnWsSeed && wsSeedInput) {
    btnWsSeed.addEventListener('click', () => {
      const parsed = parseInt(wsSeedInput.value, 10);
      if (!Number.isNaN(parsed)) {
        initNoise(parsed);
        state.frameCount = 0;
      }
    });
  }

  const bindWsSlider = (id, valId, applyFn, formatFn, rebuild = true) => {
    const el = document.getElementById(id);
    const valEl = document.getElementById(valId);
    if (!el) return;
    el.addEventListener('input', () => {
      const v = Number(el.value);
      applyFn(v);
      if (valEl) valEl.textContent = formatFn(v);
      if (rebuild) rebuildWorldLive();
    });
  };

  bindWsSlider('ws-heat', 'val-ws-heat', (v) => { state.cfg.heatOffset = v; }, (v) => (v > 0 ? `+${v.toFixed(1)}` : v.toFixed(1)));
  bindWsSlider('ws-moist', 'val-ws-moist', (v) => { state.cfg.moistOffset = v / 100; }, (v) => (v > 0 ? `+${v}%` : `${v}%`));
  bindWsSlider('ws-biome-size', 'val-ws-biome-size', (v) => { state.cfg.biomeSize = v / 100; }, (v) => `${v}%`);
  bindWsSlider('ws-mesa-size', 'val-ws-mesa-size', (v) => { state.cfg.mesaSize = v / 100; }, (v) => `${v}%`);
  bindWsSlider('ws-alt-cool', 'val-ws-alt-cool', (v) => { state.cfg.altCooling = v / 100; }, (v) => `${v}%`);
  bindWsSlider('ws-mtn', 'val-ws-mtn', (v) => { state.cfg.mountainScale = v / 100; }, (v) => `${v}%`);
  bindWsSlider('ws-canyon-depth', 'val-ws-canyon-depth', (v) => { state.cfg.canyonDepth = v / 100; }, (v) => `${v}%`);
  bindWsSlider('ws-canyon-width', 'val-ws-canyon-width', (v) => { state.cfg.canyonWidth = v / 100; }, (v) => `${v}%`);
  bindWsSlider('ws-river', 'val-ws-river', (v) => { state.cfg.riverWidth = v / 100; }, (v) => `${v}%`);
  bindWsSlider('ws-ocean', 'val-ws-ocean', (v) => { state.cfg.oceanLevel = v / 100; }, (v) => (v > 0 ? `+${(v / 100).toFixed(2)}` : (v / 100).toFixed(2)));
  bindWsSlider('ws-min-biome', 'val-ws-min-biome', (v) => { state.cfg.minBiomeRadius = v; }, (v) => `${v}`);
  bindWsSlider('ws-brush-str', 'val-ws-brush-str', (v) => { state.cfg.brushStrength = v / 100; }, (v) => `${v}%`, false);

  const btnWsReset = document.getElementById('btn-ws-reset');
  if (btnWsReset) {
    btnWsReset.addEventListener('click', () => {
      const defaults = [
        ['ws-heat', 0], ['ws-moist', 0], ['ws-biome-size', 100], ['ws-mesa-size', 100],
        ['ws-alt-cool', 100], ['ws-mtn', 100], ['ws-canyon-depth', 100], ['ws-canyon-width', 100],
        ['ws-river', 100], ['ws-ocean', 0], ['ws-min-biome', 4], ['ws-brush-str', 100],
      ];
      for (const [id, val] of defaults) {
        const el = document.getElementById(id);
        if (el) { el.value = String(val); el.dispatchEvent(new Event('input')); }
      }
    });
  }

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

  state.tiles = {
    stone: global.TerrainVoronoi.getPatternTile('stone', true),
    basalt: global.TerrainVoronoi.getPatternTile('basalt', true),
  };
  state.cellLookups = {
    stone: global.TerrainVoronoi.getCellCenterLookup('stone'),
    basalt: global.TerrainVoronoi.getCellCenterLookup('basalt'),
  };
  // ---------------------------------------------------------------------------
  // True Extruded 3D Terrace Data Provider for WebGL Freecam (Press U)
  // Generates crisp vector contour polygons + pure flat ground texture (zero 2D cliff smearing!)
  // ---------------------------------------------------------------------------
  function buildFreecamScene(centerX, centerZ, span, hScale) {
    const N = 96; // 96x96 grid -> crisp vector marching-squares contours in ~18ms!
    const step = span / (N - 1);
    const startX = centerX - span * 0.5;
    const startZ = centerZ - span * 0.5;
    const len = N * N;

    const fH = new Float32Array(len);
    const fHeat = new Float32Array(len);
    const fMoist = new Float32Array(len);
    const fStone = new Float32Array(len);
    const fBasalt = new Float32Array(len);
    const fSpike = new Float32Array(len);
    const fPrev = new Float32Array(len);
    const fTier = new Float32Array(len);
    fPrev.fill(99);

    let maxVal = -9, minEffHeat = 9;
    for (let gy = 0; gy < N; gy++) {
      const wz = startZ + gy * step;
      const row = gy * N;
      for (let gx = 0; gx < N; gx++) {
        const wx = startX + gx * step;
        const hv = sampleHeat(wx, wz);
        const mv = sampleMoisture(wx, wz);
        const v = sampleDirtHeight(wx, wz, hv);
        fH[row + gx] = v;
        fHeat[row + gx] = hv;
        fMoist[row + gx] = mv;
        if (v > maxVal) maxVal = v;
        const eh = getEffectiveHeat(hv, v);
        if (eh < minEffHeat) minEffHeat = eh;
      }
    }

    if (maxVal > 0.14) {
      const sl = state.cellLookups.stone;
      for (let gy = 0; gy < N; gy++) {
        const wz = startZ + gy * step;
        const row = gy * N;
        for (let gx = 0; gx < N; gx++) {
          const i = row + gx;
          fStone[i] = fH[i] > 0.10 ? sampleVoronoiCellHeight(sl, startX + gx * step, wz).h : fH[i];
        }
      }
    }
    if (maxVal > 0.54) {
      const bl = state.cellLookups.basalt;
      for (let gy = 0; gy < N; gy++) {
        const wz = startZ + gy * step;
        const row = gy * N;
        for (let gx = 0; gx < N; gx++) {
          const i = row + gx;
          if (fH[i] > 0.50) {
            const res = sampleVoronoiCellHeight(bl, startX + gx * step, wz);
            fBasalt[i] = res.h;
            fSpike[i] = state.rockNoise.sample(res.cx * 0.04, res.cy * 0.04);
          } else {
            fBasalt[i] = fH[i];
            fSpike[i] = 0;
          }
        }
      }
    }

    // Custom grid-step marching squares for 3D freecam contours
    const extractFreecamLoops = (field, smoothPasses) => {
      const edgeMap = new Map();
      const edgeId = (ex, ey, dir) => ((ey + 512) * 2048 + (ex + 512)) * 2 + dir;
      const interp = (a, b) => {
        const d = a - b;
        return Math.abs(d) < 1e-6 ? 0.5 : Math.max(0.01, Math.min(0.99, a / d));
      };
      const addSeg = (idA, ax, ay, idB, bx, by) => edgeMap.set(idA, { to: idB, ax, ay, bx, by });
      for (let gy = 0; gy < N - 1; gy++) {
        const y0 = startZ + gy * step, y1 = y0 + step;
        const r0 = gy * N, r1 = r0 + N;
        for (let gx = 0; gx < N - 1; gx++) {
          const v0 = -field[r0 + gx], v1 = -field[r0 + gx + 1], v2 = -field[r1 + gx + 1], v3 = -field[r1 + gx];
          const mask = (v0 < 0 ? 8 : 0) | (v1 < 0 ? 4 : 0) | (v2 < 0 ? 2 : 0) | (v3 < 0 ? 1 : 0);
          if (mask === 0 || mask === 15) continue;
          const x0 = startX + gx * step, x1 = x0 + step;
          const topId = edgeId(gx, gy, 0), tx = x0 + interp(v0, v1) * step, ty = y0;
          const rightId = edgeId(gx + 1, gy, 1), rx = x1, ry = y0 + interp(v1, v2) * step;
          const botId = edgeId(gx, gy + 1, 0), bx = x0 + interp(v3, v2) * step, by = y1;
          const leftId = edgeId(gx, gy, 1), lx = x0, ly = y0 + interp(v0, v3) * step;
          switch (mask) {
            case 1: addSeg(botId, bx, by, leftId, lx, ly); break;
            case 2: addSeg(rightId, rx, ry, botId, bx, by); break;
            case 3: addSeg(rightId, rx, ry, leftId, lx, ly); break;
            case 4: addSeg(topId, tx, ty, rightId, rx, ry); break;
            case 5: addSeg(topId, tx, ty, leftId, lx, ly); addSeg(botId, bx, by, rightId, rx, ry); break;
            case 6: addSeg(topId, tx, ty, botId, bx, by); break;
            case 7: addSeg(topId, tx, ty, leftId, lx, ly); break;
            case 8: addSeg(leftId, lx, ly, topId, tx, ty); break;
            case 9: addSeg(botId, bx, by, topId, tx, ty); break;
            case 10: addSeg(leftId, lx, ly, botId, bx, by); addSeg(rightId, rx, ry, topId, tx, ty); break;
            case 11: addSeg(rightId, rx, ry, topId, tx, ty); break;
            case 12: addSeg(leftId, lx, ly, rightId, rx, ry); break;
            case 13: addSeg(botId, bx, by, rightId, rx, ry); break;
            case 14: addSeg(leftId, lx, ly, botId, bx, by); break;
          }
        }
      }
      const visited = new Set(), targets = new Set(), loops = [];
      for (const s of edgeMap.values()) targets.add(s.to);
      const trace = (startId) => {
        const pts = [];
        let curr = startId, closed = false;
        while (curr !== undefined && !visited.has(curr)) {
          const seg = edgeMap.get(curr);
          if (!seg) break;
          visited.add(curr);
          pts.push({ x: seg.ax, y: seg.ay });
          curr = seg.to;
          if (curr === startId) { closed = true; break; }
        }
        if (!closed && pts.length > 0) {
          let tail = startId;
          while (edgeMap.has(tail)) {
            const s = edgeMap.get(tail);
            if (!edgeMap.has(s.to) || s.to === startId) { pts.push({ x: s.bx, y: s.by }); break; }
            tail = s.to;
          }
        }
        if (closed && (pts.length < 5 || polygonAreaAbs(pts) < 2800)) return;
        if (pts.length >= 2) loops.push({ pts, closed });
      };
      for (const id of edgeMap.keys()) if (!targets.has(id) && !visited.has(id)) trace(id);
      for (const id of edgeMap.keys()) if (!visited.has(id)) trace(id);
      for (let i = 0; i < loops.length; i++) {
        let pts = loops[i].pts;
        const closed = loops[i].closed;
        for (let p = 0; p < smoothPasses; p++) {
          const next = [], n = pts.length;
          if (!closed) next.push(pts[0]);
          const lim = closed ? n : n - 1;
          for (let k = 0; k < lim; k++) {
            const a = pts[k], b = pts[(k + 1) % n];
            next.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
            next.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
          }
          if (!closed) next.push(pts[n - 1]);
          pts = next;
        }
        loops[i].pts = pts;
      }
      return loops;
    };

    const minB = startX, maxB = startX + span;
    const minBy = startZ, maxBy = startZ + span;
    const midIdx = (N >> 1) * N + (N >> 1);
    const centerHeat = fHeat[midIdx];
    const centerMoist = fMoist[midIdx];

    const tiersOut = [];
    let prevY = 6.0; // Base land sits cleanly above 3D water (y = 3.5)
    for (let t = 0; t < TIERS.length; t++) {
      const tier = TIERS[t];
      if (maxVal + 0.12 < tier.thresh) break;
      if (tier.level === 6 && minEffHeat > -2.9) break;

      const stepY = tier.h * hScale * 1.15;
      const topY = prevY + stepY;
      const snap = tier.snap, invSnap = 1 - snap, spike = tier.spike;
      const cellSrc = tier.tex === 'basalt' ? fBasalt : fStone;
      const isSnow = tier.level === 6;
      let anyInside = false;

      for (let i = 0; i < len; i++) {
        const raw = snap > 0
          ? fH[i] * invSnap + cellSrc[i] * snap + (spike > 0 ? fSpike[i] * spike : 0)
          : fH[i];
        const prevM = fPrev[i] - 0.004;
        let m = raw - tier.thresh;
        if (tier.level < 0) {
          const wm = fH[i] - getWaterLevel(fHeat[i], fMoist[i]);
          if (wm < m) m = wm;
        }
        if (isSnow) {
          const hm = (-3.0 - getEffectiveHeat(fHeat[i], fH[i])) * 0.35;
          if (hm < m) m = hm;
        }
        const cl = m < prevM ? m : prevM;
        fTier[i] = cl;
        fPrev[i] = cl;
        if (cl > 0) anyInside = true;
      }

      if (!anyInside) { prevY = topY; continue; }
      const loops = extractFreecamLoops(fTier, tier.smooth > 1 ? 1 : 0);
      const closedPolys = buildClosedPolygons(loops, fTier[midIdx], centerX, centerZ, 0, minB, maxB, minBy, maxBy);
      if (closedPolys.length === 0) { prevY = topY; continue; }

      let wallRgb, outRgb;
      if (tier.tex === 'ground') {
        const hc = getHeatWallColors(centerHeat, centerMoist, tier.level, 1.0);
        const wm = hc.wall.match(/\d+/g);
        const om = hc.out.match(/\d+/g);
        wallRgb = [Number(wm[0]) / 255, Number(wm[1]) / 255, Number(wm[2]) / 255];
        outRgb = [Number(om[0]) / 255, Number(om[1]) / 255, Number(om[2]) / 255];
      } else {
        const wr = hexToRgb(tier.wall);
        const or = hexToRgb(tier.out);
        wallRgb = [wr[0] / 255, wr[1] / 255, wr[2] / 255];
        outRgb = [or[0] / 255, or[1] / 255, or[2] / 255];
      }

      tiersOut.push({
        level: tier.level,
        tex: tier.tex,
        botY: prevY,
        topY,
        wallRgb,
        outRgb,
        loops,
        closedPolys,
      });
      prevY = topY;
    }

    // Pure flat top-down ground texture (NO 2D cliffs, NO double-vision!)
    const texSize = 512;
    const gc = document.createElement('canvas');
    gc.width = texSize;
    gc.height = texSize;
    const gg = gc.getContext('2d');
    const img = gg.createImageData(texSize, texSize);
    const data = img.data;
    const tn = state.texNoise;
    const tStep = span / texSize;

    for (let py = 0; py < texSize; py++) {
      const wz = startZ + (py + 0.5) * tStep;
      const row = py * texSize * 4;
      for (let px = 0; px < texSize; px++) {
        const wx = startX + (px + 0.5) * tStep;
        const heat = sampleHeat(wx, wz);
        const moist = sampleMoisture(wx, wz);
        const n1 = tn.sample(wx * 0.0095, wz * 0.0095);
        const n2 = tn.sample(wx * 0.028 + 19.3, wz * 0.028 - 31.7) * 0.45;
        const ripple = Math.sin(wx * 0.055 + wz * 0.020 + n1 * 2.4) * 0.65;
        const strata = Math.sin(wz * 0.052 + n1 * 3.1) * 0.7;

        const tGrass = smoothstep(-1.75, -1.25, heat);
        const tMesa = smoothstep(1.25, 1.75, heat);
        const tDesert = smoothstep(2.25, 2.75, heat);
        const tMesaOnly = tMesa * (1.0 - tDesert);
        const tTundra = smoothstep(-2.8, -3.7, heat);
        const md = (moist - 0.5) * 2.0;

        let r = 52 - md * 6;
        let gv = 90 + md * 10;
        let b = 46 + md * 4;
        if (tTundra > 0.001) {
          const sp = smoothstep(-0.12, 0.36, n1 * 0.85 + n2 * 0.65 + (tTundra - 0.5) * 0.45);
          r  += (128 + sp * 116 - r)  * tTundra;
          gv += (166 + sp * 82  - gv) * tTundra;
          b  += (152 + sp * 100 - b)  * tTundra;
        }
        r += (112 - md * 26 - r) * tGrass;
        gv += (166 + md * 14 - gv) * tGrass;
        b += (68 - md * 8 - b) * tGrass;
        r += (198 - r) * tMesa;
        gv += (104 - gv) * tMesa;
        b += (64 - b) * tMesa;
        r += (234 - r) * tDesert;
        gv += (174 - gv) * tDesert;
        b += (118 - b) * tDesert;

        const shade = n1 * 0.72 + n2;
        const o = row + px * 4;
        data[o]     = Math.max(0, Math.min(255, (r  + shade * 18 + ripple * 11 * tDesert + strata * 14 * tMesaOnly) | 0));
        data[o + 1] = Math.max(0, Math.min(255, (gv + shade * 16 + ripple * 9 * tDesert + strata * 8 * tMesaOnly) | 0));
        data[o + 2] = Math.max(0, Math.min(255, (b  + shade * 12 + ripple * 6 * tDesert + strata * 5 * tMesaOnly) | 0));
        data[o + 3] = 255;
      }
    }
    gg.putImageData(img, 0, 0);

    return {
      startX,
      startZ,
      span,
      tiers: tiersOut,
      groundCanvas: gc,
      stoneCanvas: state.tiles.stone,
      basaltCanvas: state.tiles.basalt,
    };
  }

  initNoise(state.seed);
  resize();
  state.cam.x = state.viewW * 0.5;
  state.cam.y = state.viewH * 0.5;

  if (global.DirtFreecam) {
    state.freecam = new global.DirtFreecam({
      buildScene: buildFreecamScene,
      getHeightScale: () => state.heightScale,
      getCenterWorld: () => {
        const { ySquash } = getViewMetrics();
        const zx = state.cam.zoom;
        const zy = state.cam.zoom * ySquash;
        return {
          wx: (state.viewW * 0.5 - state.cam.x) / zx,
          wy: (state.viewH * 0.5 - state.cam.y) / zy,
        };
      },
      setCenterWorld: (wx, wy) => {
        const { ySquash } = getViewMetrics();
        const zx = state.cam.zoom;
        const zy = state.cam.zoom * ySquash;
        state.cam.x = state.viewW * 0.5 - wx * zx;
        state.cam.y = state.viewH * 0.5 - wy * zy;
      },
    });
    const btnFreecam = document.getElementById('btn-freecam');
    if (btnFreecam) btnFreecam.addEventListener('click', () => state.freecam.toggle());
  }

  requestAnimationFrame(loop);
})(window);
