/**
 * Per-Element Procedural Surface Tiles, Heights & Style Definitions
 * Height order (lowest -> tallest):
 *   1. Mesa    (6px)  — NOT random at all, clean smooth sandstone terrace
 *   2. Grass   (10px) — Soft, zero randomness + grass tufts, clovers, tiny wildflowers & pebbles
 *   3. Matte   (13px) — Kinda random like reference, smooth matte finish
 *   4. Stone   (16px) — Bit random subtle faceted stone edges + soft Voronoi cobble (matches reference!)
 *   5. Glacier (23px) — Tall icy cliffs, some crystalline randomness + sheen streaks
 *   6. Basalt  (31px) — Tallest towering volcanic crags, way more jagged randomness
 */
(function (global) {
  'use strict';

  // Strict ascending height order (flat ground Ice -> lowest Mesa -> tallest Snow)
  const LAYER_ORDER = ['ice', 'mesa', 'desert', 'dirt', 'moss', 'darkforest', 'cookie', 'tundra', 'matte', 'stone', 'glacier', 'basalt', 'snow'];

  const STYLES = {
    ice: {
      key: 'ice',
      name: 'Ice',
      height: 0.01,
      bg: '#ffffff',
      gridColor: 'rgba(20, 24, 32, 0.065)',
      baseColor: '#cdeeff',
      palette: ['#c5e9fc', '#d1f0ff', '#dbf4ff', '#c9ecfe'],
      groutColor: 'rgba(130, 192, 224, 0.35)',
      groutWidth: 1.0,
      wallColor: '#98cde8',
      wallBottomColor: '#7ebad9',
      outlineColor: '#5c9ec2',
      highlightColor: 'rgba(255, 255, 255, 0.65)',
      textureType: 'ice',
      defaultRockiness: 0.14,
      defaultSmooth: 4,
      noiseProfile: 'stone',
      edgeDescription: 'Flat ground · Smooth ice',
    },
    mesa: {
      key: 'mesa',
      name: 'Mesa',
      height: 6,
      bg: '#ffffff',
      gridColor: 'rgba(20, 24, 32, 0.065)',
      baseColor: '#cda97e',
      palette: ['#c8a378', '#cda97e', '#d2af85'],
      groutColor: 'rgba(138, 94, 52, 0.15)',
      groutWidth: 1.0,
      wallColor: '#986b47',
      wallBottomColor: '#7a5132',
      wallStripeColor: '#b3835a',
      outlineColor: '#3a291b',
      highlightColor: 'rgba(255, 248, 232, 0.22)',
      textureType: 'mesa',
      defaultRockiness: 0.0,
      defaultSmooth: 4,
      noiseProfile: 'none',
      edgeDescription: 'Lowest · Not random',
    },
    desert: {
      key: 'desert',
      name: 'Desert',
      height: 8,
      bg: '#ffffff',
      gridColor: 'rgba(20, 24, 32, 0.065)',
      baseColor: '#e6ae76',
      palette: ['#dfa36c', '#e6ae76', '#edb882'],
      groutColor: 'transparent',
      groutWidth: 0,
      wallColor: '#c28656',
      wallBottomColor: '#9e683e',
      wallLipColor: '#e4a872',
      outlineColor: '#684226',
      highlightColor: 'rgba(255, 246, 226, 0.28)',
      textureType: 'desert',
      defaultRockiness: 0.0,
      defaultSmooth: 5,
      noiseProfile: 'none',
      edgeDescription: 'Warm reddish sand · Wind ripples',
    },
    dirt: {
      key: 'dirt',
      name: 'Dirt',
      height: 11,
      bg: '#ffffff',
      gridColor: 'rgba(20, 24, 32, 0.065)',
      baseColor: '#8d6642',
      palette: ['#7f5a38', '#8d6642', '#99714b', '#765232'],
      groutColor: 'transparent',
      groutWidth: 0,
      wallColor: '#66462b',
      wallBottomColor: '#4c321d',
      wallLipColor: '#7c5737',
      outlineColor: '#3a2414',
      highlightColor: 'rgba(245, 222, 192, 0.22)',
      textureType: 'dirt',
      defaultRockiness: 0.0,
      defaultSmooth: 5,
      noiseProfile: 'none',
      edgeDescription: 'Soft earthy dirt + pebbles',
    },
    moss: {
      key: 'moss',
      name: 'Grass',
      height: 11,
      bg: '#ffffff',
      gridColor: 'rgba(20, 24, 32, 0.065)',
      baseColor: '#78a363',
      palette: ['#6d9759', '#75a061', '#7ea969', '#88b372', '#689154'],
      groutColor: 'transparent',
      groutWidth: 0,
      wallColor: '#5c4f40',
      wallBottomColor: '#473c30',
      wallLipColor: '#527842',
      outlineColor: '#36482f',
      highlightColor: 'rgba(236, 255, 214, 0.24)',
      textureType: 'moss',
      defaultRockiness: 0.0,
      defaultSmooth: 5,
      noiseProfile: 'none',
      edgeDescription: '2nd low · Soft + details',
    },
    darkforest: {
      key: 'darkforest',
      name: 'Dark Forest',
      height: 12,
      bg: '#ffffff',
      gridColor: 'rgba(20, 24, 32, 0.065)',
      baseColor: '#385e32',
      palette: ['#2e5029', '#385e32', '#426b3b', '#294624'],
      groutColor: 'transparent',
      groutWidth: 0,
      wallColor: '#263a20',
      wallBottomColor: '#1b2b16',
      wallLipColor: '#3c5830',
      outlineColor: '#121c0f',
      highlightColor: 'rgba(182, 224, 162, 0.18)',
      textureType: 'darkforest',
      defaultRockiness: 0.0,
      defaultSmooth: 5,
      noiseProfile: 'none',
      edgeDescription: 'Deep rich pine forest floor',
    },
    cookie: {
      key: 'cookie',
      name: 'Cookie',
      height: 13,
      bg: '#ffffff',
      gridColor: 'rgba(20, 24, 32, 0.065)',
      baseColor: '#d9a76a',
      palette: ['#d9a76a', '#cfa064', '#e0b379'],
      groutColor: 'transparent',
      groutWidth: 0,
      wallColor: '#b87639',
      wallBottomColor: '#874f1f',
      wallLipColor: '#d89b58',
      outlineColor: '#5c3314',
      highlightColor: 'rgba(255, 238, 205, 0.28)',
      textureType: 'cookie',
      defaultRockiness: 0.26,
      defaultSmooth: 2,
      noiseProfile: 'stone',
      edgeDescription: 'Baked cookie · Chunks + crust',
    },
    tundra: {
      key: 'tundra',
      name: 'Tundra',
      height: 14,
      bg: '#ffffff',
      gridColor: 'rgba(20, 24, 32, 0.065)',
      baseColor: '#a6c8c0',
      palette: ['#8eb4aa', '#a6c8c0', '#d8ecf2', '#eaf5fb'],
      groutColor: 'transparent',
      groutWidth: 0,
      wallColor: '#5c767e',
      wallBottomColor: '#445a62',
      wallLipColor: '#cee4ee',
      outlineColor: '#2a3c48',
      highlightColor: 'rgba(244, 252, 255, 0.45)',
      textureType: 'tundra',
      defaultRockiness: 0.08,
      defaultSmooth: 4,
      noiseProfile: 'stone',
      edgeDescription: 'Frosty snowy tundra grass',
    },
    matte: {
      key: 'matte',
      name: 'Matte',
      height: 15,
      bg: '#ffffff',
      gridColor: 'rgba(20, 24, 32, 0.065)',
      baseColor: '#888684',
      palette: ['#888684'],
      groutColor: 'transparent',
      groutWidth: 0,
      wallColor: '#565452',
      wallBottomColor: '#454341',
      outlineColor: '#2c2b2a',
      highlightColor: 'rgba(255, 255, 255, 0.14)',
      textureType: 'matte',
      defaultRockiness: 0.30,
      defaultSmooth: 2,
      noiseProfile: 'stone',
      edgeDescription: 'Mid · Kinda random',
    },
    stone: {
      key: 'stone',
      name: 'Stone',
      height: 20,
      bg: '#ffffff',
      gridColor: 'rgba(20, 24, 32, 0.065)',
      baseColor: '#7f7d7b',
      palette: ['#767472', '#7a7876', '#7e7c7a', '#83817f', '#878583', '#8a8886', '#7c7a78'],
      groutColor: 'rgba(56, 54, 52, 0.24)',
      groutWidth: 1.0,
      wallColor: '#4f4e4d',
      wallBottomColor: '#424140',
      outlineColor: '#2c2b2a',
      highlightColor: 'rgba(255, 255, 255, 0.11)',
      textureType: 'voronoi',
      defaultRockiness: 0.36,
      defaultSmooth: 1,
      noiseProfile: 'stone',
      edgeDescription: '3rd · Bit random rock',
    },
    glacier: {
      key: 'glacier',
      name: 'Glacier',
      height: 28,
      bg: '#ffffff',
      gridColor: 'rgba(20, 24, 32, 0.065)',
      baseColor: '#9ecbe0',
      palette: ['#91c0d6', '#9bc9de', '#a6d3e7', '#b2ddf0', '#bee6f6', '#97c5db'],
      groutColor: 'rgba(255, 255, 255, 0.44)',
      groutWidth: 1.15,
      wallColor: '#5287a6',
      wallBottomColor: '#3a6986',
      outlineColor: '#1f3b4d',
      highlightColor: 'rgba(255, 255, 255, 0.42)',
      textureType: 'glacier',
      defaultRockiness: 0.48,
      defaultSmooth: 1,
      noiseProfile: 'glacier',
      edgeDescription: '4th tall · Some randomness',
    },
    basalt: {
      key: 'basalt',
      name: 'Basalt',
      height: 38,
      bg: '#ffffff',
      gridColor: 'rgba(20, 24, 32, 0.065)',
      baseColor: '#43464f',
      palette: ['#353840', '#3b3e47', '#41444d', '#474a54', '#4e515c', '#383b43'],
      groutColor: 'rgba(12, 13, 18, 0.56)',
      groutWidth: 1.35,
      wallColor: '#25272e',
      wallBottomColor: '#16171c',
      outlineColor: '#0f1014',
      highlightColor: 'rgba(255, 255, 255, 0.08)',
      textureType: 'basalt',
      defaultRockiness: 0.92,
      defaultSmooth: 0,
      noiseProfile: 'basalt',
      edgeDescription: 'Tall · Jagged volcanic basalt',
    },
    snow: {
      key: 'snow',
      name: 'Snow',
      height: 44,
      bg: '#ffffff',
      gridColor: 'rgba(20, 24, 32, 0.065)',
      baseColor: '#f2f8fd',
      palette: ['#e8f3fb', '#f2f8fd', '#ffffff'],
      groutColor: 'transparent',
      groutWidth: 0,
      wallColor: '#9ab8d2',
      wallBottomColor: '#7a9db8',
      wallLipColor: '#dfeffb',
      outlineColor: '#4f718b',
      highlightColor: 'rgba(255, 255, 255, 0.78)',
      textureType: 'snow',
      defaultRockiness: 0.0,
      defaultSmooth: 5,
      noiseProfile: 'none',
      edgeDescription: 'Highest · Silky alpine snow',
    },
  };

  function clipHalfPlane(poly, mx, my, dx, dy) {
    const out = [];
    const n = poly.length;
    if (n === 0) return out;

    let prev = poly[n - 1];
    let prevDot = (prev.x - mx) * dx + (prev.y - my) * dy;

    for (let i = 0; i < n; i++) {
      const curr = poly[i];
      const currDot = (curr.x - mx) * dx + (curr.y - my) * dy;

      if (currDot >= 0) {
        if (prevDot < 0) {
          const t = prevDot / (prevDot - currDot);
          out.push({
            x: prev.x + (curr.x - prev.x) * t,
            y: prev.y + (curr.y - prev.y) * t,
          });
        }
        out.push(curr);
      } else if (prevDot >= 0) {
        const t = prevDot / (prevDot - currDot);
        out.push({
          x: prev.x + (curr.x - prev.x) * t,
          y: prev.y + (curr.y - prev.y) * t,
        });
      }

      prev = curr;
      prevDot = currDot;
    }

    return out;
  }

  function buildVoronoiCells(tileSize = 512, gridCount = 22, seed = 9021, relaxFactor = 0.55) {
    const rand = global.TerrainNoise.mulberry32(seed);
    const cellW = tileSize / gridCount;
    const seeds = [];

    for (let gy = 0; gy < gridCount; gy++) {
      for (let gx = 0; gx < gridCount; gx++) {
        seeds.push({
          x: (gx + 0.16 + rand() * 0.68) * cellW,
          y: (gy + 0.16 + rand() * 0.68) * cellW,
          shade: Math.floor(rand() * 997),
        });
      }
    }

    function computePolygons(pts) {
      const polys = [];
      for (let gy = 0; gy < gridCount; gy++) {
        for (let gx = 0; gx < gridCount; gx++) {
          const idx = gy * gridCount + gx;
          const s = pts[idx];
          const pad = cellW * 1.85;
          let poly = [
            { x: s.x - pad, y: s.y - pad },
            { x: s.x + pad, y: s.y - pad },
            { x: s.x + pad, y: s.y + pad },
            { x: s.x - pad, y: s.y + pad },
          ];

          for (let oy = -2; oy <= 2; oy++) {
            for (let ox = -2; ox <= 2; ox++) {
              if (ox === 0 && oy === 0) continue;
              const ngx = ((gx + ox) % gridCount + gridCount) % gridCount;
              const ngy = ((gy + oy) % gridCount + gridCount) % gridCount;
              const ns = pts[ngy * gridCount + ngx];

              let nx = ns.x;
              let ny = ns.y;
              if (gx + ox < 0) nx -= tileSize;
              else if (gx + ox >= gridCount) nx += tileSize;
              if (gy + oy < 0) ny -= tileSize;
              else if (gy + oy >= gridCount) ny += tileSize;

              const mx = (s.x + nx) * 0.5;
              const my = (s.y + ny) * 0.5;
              poly = clipHalfPlane(poly, mx, my, s.x - nx, s.y - ny);
              if (poly.length < 3) break;
            }
            if (poly.length < 3) break;
          }

          polys.push({ poly, shade: s.shade });
        }
      }
      return polys;
    }

    if (relaxFactor > 0) {
      const firstPass = computePolygons(seeds);
      for (let i = 0; i < seeds.length; i++) {
        const p = firstPass[i].poly;
        if (p.length >= 3) {
          let cx = 0, cy = 0;
          for (let j = 0; j < p.length; j++) {
            cx += p[j].x;
            cy += p[j].y;
          }
          cx /= p.length;
          cy /= p.length;
          seeds[i].x = ((seeds[i].x * (1 - relaxFactor) + cx * relaxFactor) % tileSize + tileSize) % tileSize;
          seeds[i].y = ((seeds[i].y * (1 - relaxFactor) + cy * relaxFactor) % tileSize + tileSize) % tileSize;
        }
      }
    }

    return { tileSize, cells: computePolygons(seeds) };
  }

  const voronoiGeomCache = {};
  const voronoiCenterMapCache = {};
  const tileCache = new Map();

  /**
   * Build a 512x512 O(1) lookup table mapping every pixel (x, y) in the Voronoi tile
   * to the (dx, dy) offset to its owning polygonal cell's centroid.
   * Lets terrain edges snap cleanly along exact Stone / Basalt texture blocks!
   */
  function getCellCenterLookup(variant = 'stone') {
    if (voronoiCenterMapCache[variant]) return voronoiCenterMapCache[variant];
    const geom = getVoronoiGeometry(variant);
    const size = geom.tileSize;
    const cells = geom.cells;

    // Precompute centroid of each Voronoi cell
    const cxArr = new Float32Array(cells.length);
    const cyArr = new Float32Array(cells.length);
    for (let i = 0; i < cells.length; i++) {
      const poly = cells[i].poly;
      let sx = 0, sy = 0;
      for (let j = 0; j < poly.length; j++) { sx += poly[j].x; sy += poly[j].y; }
      cxArr[i] = sx / Math.max(1, poly.length);
      cyArr[i] = sy / Math.max(1, poly.length);
    }

    // Rasterize cell IDs (1-indexed encoded in RGB) onto a 512x512 offscreen canvas (runs once, ~3ms)
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.fillStyle = '#000000';
    g.fillRect(0, 0, size, size);

    for (let i = 0; i < cells.length; i++) {
      const poly = cells[i].poly;
      if (poly.length < 3) continue;
      const id = i + 1;
      const r = (id >> 8) & 255;
      const gr = id & 255;
      g.fillStyle = `rgb(${r},${gr},0)`;

      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let j = 0; j < poly.length; j++) {
        if (poly[j].x < minX) minX = poly[j].x;
        if (poly[j].x > maxX) maxX = poly[j].x;
        if (poly[j].y < minY) minY = poly[j].y;
        if (poly[j].y > maxY) maxY = poly[j].y;
      }
      const oxList = [0];
      if (minX < 0) oxList.push(size);
      if (maxX > size) oxList.push(-size);
      const oyList = [0];
      if (minY < 0) oyList.push(size);
      if (maxY > size) oyList.push(-size);

      for (let a = 0; a < oxList.length; a++) {
        for (let b = 0; b < oyList.length; b++) {
          const ox = oxList[a], oy = oyList[b];
          g.beginPath();
          g.moveTo(poly[0].x + ox, poly[0].y + oy);
          for (let j = 1; j < poly.length; j++) g.lineTo(poly[j].x + ox, poly[j].y + oy);
          g.closePath();
          g.fill();
        }
      }
    }

    const img = g.getImageData(0, 0, size, size).data;
    const offsets = new Int16Array(size * size * 2);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const p = (y * size + x) * 4;
        const id = (img[p] << 8) | img[p + 1];
        if (id > 0 && id <= cells.length) {
          let dx = cxArr[id - 1] - x;
          let dy = cyArr[id - 1] - y;
          // Shortest wrapped toroidal delta
          if (dx > size * 0.5) dx -= size;
          else if (dx < -size * 0.5) dx += size;
          if (dy > size * 0.5) dy -= size;
          else if (dy < -size * 0.5) dy += size;
          const outIdx = (y * size + x) * 2;
          offsets[outIdx] = Math.round(dx);
          offsets[outIdx + 1] = Math.round(dy);
        }
      }
    }

    const result = { size, offsets };
    voronoiCenterMapCache[variant] = result;
    return result;
  }

  function getVoronoiGeometry(variant = 'stone') {
    if (!voronoiGeomCache[variant]) {
      if (variant === 'basalt') {
        voronoiGeomCache[variant] = buildVoronoiCells(512, 20, 4417, 0.2);
      } else if (variant === 'glacier') {
        voronoiGeomCache[variant] = buildVoronoiCells(512, 16, 6193, 0.35);
      } else {
        // 22x22 on 512px (~23px polygonal stones) closely matches the stone reference image
        voronoiGeomCache[variant] = buildVoronoiCells(512, 22, 9021, 0.52);
      }
    }
    return voronoiGeomCache[variant];
  }

  function drawVoronoiLayer(ctx, style, variant) {
    const geom = getVoronoiGeometry(variant);
    const size = geom.tileSize;
    const palette = style.palette;

    ctx.lineJoin = 'round';
    ctx.lineWidth = style.groutWidth;
    ctx.strokeStyle = style.groutColor;

    const drawCell = (poly, ox, oy, fill) => {
      ctx.beginPath();
      ctx.moveTo(poly[0].x + ox, poly[0].y + oy);
      for (let i = 1; i < poly.length; i++) {
        ctx.lineTo(poly[i].x + ox, poly[i].y + oy);
      }
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();

      // Subtle 3D bevel highlight inside each facet so cobbles/crystals look carved
      ctx.save();
      ctx.clip();
      ctx.translate(1.2, 1.2);
      ctx.strokeStyle = variant === 'glacier' ? 'rgba(255,255,255,0.34)' : variant === 'basalt' ? 'rgba(255,255,255,0.09)' : 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.translate(-2.4, -2.4);
      ctx.strokeStyle = variant === 'glacier' ? 'rgba(40,95,130,0.16)' : 'rgba(0,0,0,0.16)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();

      if (style.groutWidth > 0) {
        ctx.strokeStyle = style.groutColor;
        ctx.lineWidth = style.groutWidth;
        ctx.stroke();
      }
    };

    for (let i = 0; i < geom.cells.length; i++) {
      const { poly, shade } = geom.cells[i];
      if (poly.length < 3) continue;
      const fill = palette[shade % palette.length];

      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let j = 0; j < poly.length; j++) {
        if (poly[j].x < minX) minX = poly[j].x;
        if (poly[j].y < minY) minY = poly[j].y;
        if (poly[j].x > maxX) maxX = poly[j].x;
        if (poly[j].y > maxY) maxY = poly[j].y;
      }

      const oxList = [0];
      if (minX < 0) oxList.push(size);
      if (maxX > size) oxList.push(-size);
      const oyList = [0];
      if (minY < 0) oyList.push(size);
      if (maxY > size) oyList.push(-size);

      for (let a = 0; a < oxList.length; a++) {
        for (let b = 0; b < oyList.length; b++) {
          drawCell(poly, oxList[a], oyList[b], fill);
        }
      }
    }

    // Fine mineral speckle & hairline crack detail for crisp close-up texture
    if (variant === 'stone') {
      const rand = global.TerrainNoise.mulberry32(7711);
      for (let i = 0; i < 420; i++) {
        const x = rand() * size, y = rand() * size, r = 0.6 + rand() * 1.1;
        ctx.fillStyle = rand() > 0.45 ? 'rgba(255,255,255,0.09)' : 'rgba(24,22,20,0.14)';
        ctx.fillRect(x, y, r, r);
      }
      ctx.strokeStyle = 'rgba(36, 34, 32, 0.24)';
      ctx.lineWidth = 0.85;
      for (let i = 0; i < 32; i++) {
        const x = rand() * size, y = rand() * size, a = rand() * Math.PI * 2, l = 7 + rand() * 12;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
        ctx.stroke();
      }
    }
  }

  function drawMossTile(ctx, size) {
    const rand = global.TerrainNoise.mulberry32(8821);

    const drawTiled = (drawFn, x, y, pad) => {
      const oxs = [0];
      const oys = [0];
      if (x < pad) oxs.push(size);
      if (x > size - pad) oxs.push(-size);
      if (y < pad) oys.push(size);
      if (y > size - pad) oys.push(-size);
      for (const ox of oxs) {
        for (const oy of oys) {
          drawFn(x + ox, y + oy);
        }
      }
    };

    const patchColors = [
      'rgba(142, 186, 114, 0.42)',
      'rgba(101, 145, 81, 0.36)',
      'rgba(154, 198, 122, 0.30)',
      'rgba(86, 128, 69, 0.28)',
    ];
    for (let i = 0; i < 85; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const rx = 14 + rand() * 28;
      const ry = 10 + rand() * 22;
      const rot = rand() * Math.PI;
      const col = patchColors[Math.floor(rand() * patchColors.length)];
      drawTiled((px, py) => {
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(rot);
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }, x, y, Math.max(rx, ry) + 4);
    }

    for (let i = 0; i < 24; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 2.0 + rand() * 2.4;
      drawTiled((px, py) => {
        ctx.fillStyle = 'rgba(72, 96, 62, 0.32)';
        ctx.beginPath();
        ctx.ellipse(px, py + 0.8, r * 1.15, r * 0.85, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(136, 148, 130, 0.58)';
        ctx.beginPath();
        ctx.ellipse(px, py, r, r * 0.78, 0.2, 0, Math.PI * 2);
        ctx.fill();
      }, x, y, 8);
    }

    ctx.lineCap = 'round';
    for (let i = 0; i < 130; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const h = 4.2 + rand() * 5.2;
      const tone = rand();
      const stroke = tone > 0.62 ? 'rgba(176, 222, 138, 0.82)' : tone > 0.28 ? 'rgba(66, 102, 52, 0.68)' : 'rgba(118, 166, 86, 0.72)';
      drawTiled((px, py) => {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.quadraticCurveTo(px - 2.5, py - h * 0.6, px - 4.2, py - h * 0.85);
        ctx.moveTo(px, py);
        ctx.quadraticCurveTo(px + 0.4, py - h * 0.7, px + 0.2, py - h);
        ctx.moveTo(px, py);
        ctx.quadraticCurveTo(px + 2.6, py - h * 0.6, px + 4.0, py - h * 0.82);
        ctx.stroke();
      }, x, y, 12);
    }

    // Subtle organic lawn grain dots
    for (let i = 0; i < 340; i++) {
      const x = rand() * size, y = rand() * size;
      ctx.fillStyle = rand() > 0.5 ? 'rgba(210, 240, 170, 0.14)' : 'rgba(42, 72, 32, 0.14)';
      ctx.fillRect(x, y, 1.4, 1.4);
    }

    for (let i = 0; i < 36; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 1.8 + rand() * 1.1;
      const angle = rand() * Math.PI * 2;
      drawTiled((px, py) => {
        ctx.fillStyle = 'rgba(78, 122, 60, 0.55)';
        for (let k = 0; k < 3; k++) {
          const a = angle + (k * Math.PI * 2) / 3;
          ctx.beginPath();
          ctx.arc(px + Math.cos(a) * r, py + Math.sin(a) * r, r * 0.88, 0, Math.PI * 2);
          ctx.fill();
        }
      }, x, y, 8);
    }

    const flowerPalettes = [
      { petal: '#fffdf2', center: '#f2c95b' },
      { petal: '#fff9e6', center: '#eab348' },
      { petal: '#fbe38c', center: '#d48d2a' },
      { petal: '#f7d4e0', center: '#f5dc78' },
    ];
    for (let i = 0; i < 28; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const f = flowerPalettes[Math.floor(rand() * flowerPalettes.length)];
      const pr = 1.55 + rand() * 0.75;
      const petals = 4 + (i % 2);
      const rot = rand() * Math.PI;
      drawTiled((px, py) => {
        ctx.fillStyle = f.petal;
        for (let k = 0; k < petals; k++) {
          const a = rot + (k * Math.PI * 2) / petals;
          ctx.beginPath();
          ctx.arc(px + Math.cos(a) * pr * 1.05, py + Math.sin(a) * pr * 1.05, pr * 0.78, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = f.center;
        ctx.beginPath();
        ctx.arc(px, py, pr * 0.58, 0, Math.PI * 2);
        ctx.fill();
      }, x, y, 8);
    }
  }

  function drawDirtTile(ctx, size) {
    const rand = global.TerrainNoise.mulberry32(6421);

    const drawTiled = (drawFn, x, y, pad) => {
      const oxs = [0];
      const oys = [0];
      if (x < pad) oxs.push(size);
      if (x > size - pad) oxs.push(-size);
      if (y < pad) oys.push(size);
      if (y > size - pad) oys.push(-size);
      for (const ox of oxs) {
        for (const oy of oys) {
          drawFn(x + ox, y + oy);
        }
      }
    };

    // Soft organic loam/soil patches (same cozy style as Grass, in rich earthy tones!)
    const patchColors = [
      'rgba(162, 120, 80, 0.36)',
      'rgba(112, 76, 46, 0.34)',
      'rgba(176, 134, 92, 0.26)',
      'rgba(96, 64, 38, 0.28)',
    ];
    for (let i = 0; i < 95; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const rx = 14 + rand() * 30;
      const ry = 10 + rand() * 22;
      const rot = rand() * Math.PI;
      const col = patchColors[Math.floor(rand() * patchColors.length)];
      drawTiled((px, py) => {
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(rot);
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }, x, y, Math.max(rx, ry) + 4);
    }

    // Fine soil grain speckles
    for (let i = 0; i < 620; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const s = 0.8 + rand() * 1.4;
      ctx.fillStyle = rand() > 0.48 ? 'rgba(222, 184, 142, 0.16)' : 'rgba(62, 38, 20, 0.20)';
      ctx.fillRect(x, y, s, s);
    }

    // Little earthy pebbles & soil clods
    for (let i = 0; i < 42; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 1.8 + rand() * 2.8;
      const rot = rand() * Math.PI;
      drawTiled((px, py) => {
        ctx.fillStyle = 'rgba(56, 36, 18, 0.34)';
        ctx.beginPath();
        ctx.ellipse(px + 0.6, py + 0.9, r * 1.15, r * 0.82, rot, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = rand() > 0.45 ? '#a6825c' : '#735337';
        ctx.beginPath();
        ctx.ellipse(px, py, r, r * 0.76, rot, 0, Math.PI * 2);
        ctx.fill();
      }, x, y, 8);
    }

    // Tiny dry twigs / root marks
    ctx.strokeStyle = 'rgba(72, 46, 26, 0.38)';
    ctx.lineWidth = 1.1;
    ctx.lineCap = 'round';
    for (let i = 0; i < 30; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const a = rand() * Math.PI * 2;
      const l = 5 + rand() * 9;
      drawTiled((px, py) => {
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + Math.cos(a) * l, py + Math.sin(a) * l);
        ctx.stroke();
      }, x, y, 12);
    }
  }

  function drawMesaTile(ctx, size) {
    const rand = global.TerrainNoise.mulberry32(5103);
    const bandH = 32;
    for (let y = 0; y < size; y += bandH) {
      ctx.fillStyle = (y / bandH) % 2 === 0 ? 'rgba(255, 244, 222, 0.16)' : 'rgba(146, 94, 48, 0.10)';
      ctx.fillRect(0, y, size, bandH * 0.52);
      ctx.fillStyle = 'rgba(126, 78, 38, 0.15)';
      ctx.fillRect(0, y, size, 1.2);
    }
    // Fine desert sandstone mineral grain
    for (let i = 0; i < 650; i++) {
      const x = rand() * size, y = rand() * size, s = 0.8 + rand() * 1.4;
      ctx.fillStyle = rand() > 0.48 ? 'rgba(255, 240, 212, 0.18)' : 'rgba(116, 68, 30, 0.18)';
      ctx.fillRect(x, y, s, s);
    }
    // Small terracotta sandstone pebbles & dry desert cracks
    for (let i = 0; i < 34; i++) {
      const x = rand() * size, y = rand() * size, r = 1.6 + rand() * 2.5;
      ctx.fillStyle = 'rgba(110, 66, 32, 0.28)';
      ctx.beginPath();
      ctx.ellipse(x + 0.7, y + 0.9, r * 1.1, r * 0.8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = rand() > 0.5 ? '#b98657' : '#d8b489';
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * 0.74, rand() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(104, 62, 28, 0.24)';
    ctx.lineWidth = 0.9;
    for (let i = 0; i < 24; i++) {
      const x = rand() * size, y = rand() * size, a = (rand() - 0.5) * 0.7, l = 10 + rand() * 18;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      ctx.stroke();
    }
  }

  function drawGlacierTile(ctx, style, size) {
    drawVoronoiLayer(ctx, style, 'glacier');
    const rand = global.TerrainNoise.mulberry32(6812);
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
    ctx.lineWidth = 14;
    for (let d = -size; d <= size * 2; d += 128) {
      ctx.beginPath();
      ctx.moveTo(d, 0);
      ctx.lineTo(d + size, size);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.44)';
    ctx.lineWidth = 3;
    for (let d = -size + 14; d <= size * 2; d += 128) {
      ctx.beginPath();
      ctx.moveTo(d, 0);
      ctx.lineTo(d + size, size);
      ctx.stroke();
    }
    // Crisp crystalline frost glints & micro ice bubbles
    for (let i = 0; i < 260; i++) {
      const x = rand() * size, y = rand() * size, r = 0.6 + rand() * 1.4;
      ctx.fillStyle = rand() > 0.35 ? 'rgba(255, 255, 255, 0.36)' : 'rgba(62, 124, 162, 0.22)';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawBasaltTile(ctx, style, size) {
    drawVoronoiLayer(ctx, style, 'basalt');
    const rand = global.TerrainNoise.mulberry32(3191);
    for (let i = 0; i < 420; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 0.7 + rand() * 1.5;
      ctx.fillStyle = rand() > 0.55 ? 'rgba(255, 255, 255, 0.09)' : 'rgba(0, 0, 0, 0.32)';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    // Fine volcanic micro-fissures
    ctx.strokeStyle = 'rgba(8, 9, 14, 0.45)';
    ctx.lineWidth = 0.9;
    for (let i = 0; i < 36; i++) {
      const x = rand() * size, y = rand() * size, a = rand() * Math.PI * 2, l = 8 + rand() * 14;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      ctx.stroke();
    }
  }

  /**
   * Flat Ground Ice sheet: smooth frosted pale ice, glossy diagonal sheen, delicate frost cracks & glints
   */
  function drawIceSheetTile(ctx, size) {
    const rand = global.TerrainNoise.mulberry32(5519);

    // Subtle soft icy patches
    const patchColors = [
      'rgba(255, 255, 255, 0.34)',
      'rgba(164, 218, 245, 0.24)',
      'rgba(224, 247, 255, 0.32)',
    ];
    for (let i = 0; i < 48; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const rx = 20 + rand() * 38;
      const ry = 14 + rand() * 26;
      const rot = rand() * Math.PI;
      const col = patchColors[Math.floor(rand() * patchColors.length)];
      const oxs = [0], oys = [0];
      const pad = Math.max(rx, ry) + 4;
      if (x < pad) oxs.push(size);
      if (x > size - pad) oxs.push(-size);
      if (y < pad) oys.push(size);
      if (y > size - pad) oys.push(-size);
      for (const ox of oxs) {
        for (const oy of oys) {
          ctx.save();
          ctx.translate(x + ox, y + oy);
          ctx.rotate(rot);
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    }

    // Glossy diagonal skating-ice sheen streaks (100% seamless)
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.44)';
    ctx.lineWidth = 18;
    for (let d = -size; d <= size * 2; d += 128) {
      ctx.beginPath();
      ctx.moveTo(d, 0);
      ctx.lineTo(d + size, size);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.62)';
    ctx.lineWidth = 3.5;
    for (let d = -size + 18; d <= size * 2; d += 128) {
      ctx.beginPath();
      ctx.moveTo(d, 0);
      ctx.lineTo(d + size, size);
      ctx.stroke();
    }

    // Delicate faint frost fracture lines
    ctx.strokeStyle = 'rgba(116, 178, 212, 0.32)';
    ctx.lineWidth = 1.05;
    ctx.lineCap = 'round';
    for (let i = 0; i < 24; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const a = rand() * Math.PI * 2;
      const len = 12 + rand() * 24;
      const x2 = x + Math.cos(a) * len;
      const y2 = y + Math.sin(a) * len;
      const a2 = a + (rand() - 0.5) * 1.1;
      const x3 = x2 + Math.cos(a2) * (len * 0.65);
      const y3 = y2 + Math.sin(a2) * (len * 0.65);
      const pad = 44;
      const oxs = [0], oys = [0];
      if (x < pad) oxs.push(size);
      if (x > size - pad) oxs.push(-size);
      if (y < pad) oys.push(size);
      if (y > size - pad) oys.push(-size);
      for (const ox of oxs) {
        for (const oy of oys) {
          ctx.beginPath();
          ctx.moveTo(x + ox, y + oy);
          ctx.lineTo(x2 + ox, y2 + oy);
          ctx.lineTo(x3 + ox, y3 + oy);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  function getPatternTile(styleKey, enableDetails = true) {
    const cacheKey = `${styleKey}_${enableDetails ? 'd1' : 'd0'}`;
    if (tileCache.has(cacheKey)) return tileCache.get(cacheKey);

    const style = STYLES[styleKey] || STYLES.stone;
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = style.baseColor;
    ctx.fillRect(0, 0, size, size);

    if (enableDetails) {
      if (style.textureType === 'ice') drawIceSheetTile(ctx, size);
      else if (style.textureType === 'voronoi') drawVoronoiLayer(ctx, style, 'stone');
      else if (style.textureType === 'moss') drawMossTile(ctx, size);
      else if (style.textureType === 'dirt') drawDirtTile(ctx, size);
      else if (style.textureType === 'cookie') drawCookieMiddleTile(ctx, size);
      else if (style.textureType === 'mesa') drawMesaTile(ctx, size);
      else if (style.textureType === 'glacier') drawGlacierTile(ctx, style, size);
      else if (style.textureType === 'basalt') drawBasaltTile(ctx, style, size);
      else if (style.textureType === 'desert') drawDesertTile(ctx, size);
      else if (style.textureType === 'darkforest') drawDarkForestTile(ctx, size);
      else if (style.textureType === 'tundra') drawTundraTile(ctx, size);
      else if (style.textureType === 'snow') drawSnowTile(ctx, size);
    }

    tileCache.set(cacheKey, canvas);
    return canvas;
  }

  function drawDesertTile(ctx, size) {
    const n = new global.TerrainNoise.Noise2D(4102);
    const img = ctx.createImageData(size, size);
    const d = img.data;
    const p2 = Math.PI * 2;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = (x / size) * p2;
        const v = (y / size) * p2;
        const w = Math.sin(u * 4 + v * 1.5 + Math.sin(u * 2 + v * 2) * 0.9) * 11
                + Math.sin(u * 9 + v * 3) * 4;
        const gr = n.sample((x % 64) * 0.25, (y % 64) * 0.25) * 8;
        const o = (y * size + x) * 4;
        d[o]     = Math.max(0, Math.min(255, (232 + w + gr) | 0));
        d[o + 1] = Math.max(0, Math.min(255, (172 + w * 0.84 + gr * 0.85) | 0));
        d[o + 2] = Math.max(0, Math.min(255, (118 + w * 0.62 + gr * 0.7) | 0));
        d[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function drawDarkForestTile(ctx, size) {
    const rand = global.TerrainNoise.mulberry32(7219);
    ctx.fillStyle = '#34582e';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 160; i++) {
      const x = rand() * size, y = rand() * size, r = 14 + rand() * 34;
      ctx.fillStyle = rand() > 0.5 ? 'rgba(24, 48, 22, 0.26)' : 'rgba(72, 118, 58, 0.18)';
      for (const ox of [-size, 0, size]) for (const oy of [-size, 0, size]) {
        if (x + ox + r < 0 || x + ox - r > size || y + oy + r < 0 || y + oy - r > size) continue;
        ctx.beginPath(); ctx.arc(x + ox, y + oy, r, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  function drawTundraTile(ctx, size) {
    const rand = global.TerrainNoise.mulberry32(8321);
    ctx.fillStyle = '#88b2a6';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 120; i++) {
      const x = rand() * size, y = rand() * size, r = 18 + rand() * 44;
      ctx.fillStyle = rand() > 0.42 ? 'rgba(238, 248, 254, 0.52)' : 'rgba(98, 144, 134, 0.28)';
      for (const ox of [-size, 0, size]) for (const oy of [-size, 0, size]) {
        if (x + ox + r < 0 || x + ox - r > size || y + oy + r < 0 || y + oy - r > size) continue;
        ctx.beginPath(); ctx.arc(x + ox, y + oy, r, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  function drawSnowTile(ctx, size) {
    const rand = global.TerrainNoise.mulberry32(9413);
    ctx.fillStyle = '#f2f8fd';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 95; i++) {
      const x = rand() * size, y = rand() * size, r = 20 + rand() * 52;
      ctx.fillStyle = rand() > 0.45 ? 'rgba(255, 255, 255, 0.55)' : 'rgba(196, 224, 246, 0.22)';
      for (const ox of [-size, 0, size]) for (const oy of [-size, 0, size]) {
        if (x + ox + r < 0 || x + ox - r > size || y + oy + r < 0 || y + oy - r > size) continue;
        ctx.beginPath(); ctx.arc(x + ox, y + oy, r, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Cookie Photo-Synthesized Seamless Middle Tile + Baked Crust Edge Tile
  // ---------------------------------------------------------------------------
  let cookieImg = null;
  let cookieImgReady = false;
  let cookieEdgeTileCanvas = null;

  function loadCookieSourceImage() {
    if (cookieImg || typeof Image === 'undefined') return;
    cookieImg = new Image();
    cookieImg.onload = () => {
      cookieImgReady = true;
      // Invalidate cached fallback cookie tiles so the real photo-synthesized texture takes over!
      for (const k of Array.from(tileCache.keys())) {
        if (k.startsWith('cookie_')) tileCache.delete(k);
      }
      cookieEdgeTileCanvas = null;
      if (typeof window !== 'undefined' && window.dispatchEvent) {
        window.dispatchEvent(new CustomEvent('terrain-textures-updated', { detail: { styleKey: 'cookie' } }));
      }
    };
    cookieImg.src = 'assets/cookie.png';
  }
  loadCookieSourceImage();

  /** Build a feathered circular patch cropped from cookieImg at (sx, sy, radius) */
  function makeFeatheredPatch(img, sx, sy, srcR, outSize) {
    const c = document.createElement('canvas');
    c.width = outSize;
    c.height = outSize;
    const pctx = c.getContext('2d');
    pctx.drawImage(img, sx - srcR, sy - srcR, srcR * 2, srcR * 2, 0, 0, outSize, outSize);
    pctx.globalCompositeOperation = 'destination-in';
    const g = pctx.createRadialGradient(outSize * 0.5, outSize * 0.5, outSize * 0.16, outSize * 0.5, outSize * 0.5, outSize * 0.5);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(0.62, 'rgba(0,0,0,0.92)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    pctx.fillStyle = g;
    pctx.fillRect(0, 0, outSize, outSize);
    return c;
  }

  function stampWrappedPatch(ctx, patch, cx, cy, drawSize, rot, flipX, tileSize) {
    for (let oy = -tileSize; oy <= tileSize; oy += tileSize) {
      for (let ox = -tileSize; ox <= tileSize; ox += tileSize) {
        const px = cx + ox;
        const py = cy + oy;
        if (px + drawSize < 0 || px - drawSize > tileSize || py + drawSize < 0 || py - drawSize > tileSize) continue;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(rot);
        if (flipX) ctx.scale(-1, 1);
        ctx.drawImage(patch, -drawSize * 0.5, -drawSize * 0.5, drawSize, drawSize);
        ctx.restore();
      }
    }
  }

  /** Seamless 512x512 randomized middle-of-cookie tile (chocolate chunks + cracked dough) */
  function drawCookieMiddleTile(ctx, size = 512) {
    const rand = global.TerrainNoise.mulberry32(4242);

    // Base warm baked dough fill
    ctx.fillStyle = '#dcb078';
    ctx.fillRect(0, 0, size, size);

    if (cookieImgReady && cookieImg && cookieImg.naturalWidth > 0) {
      const iw = cookieImg.naturalWidth;
      const ih = cookieImg.naturalHeight;
      const midX = iw * 0.5;
      const midY = ih * 0.5;
      const minDim = Math.min(iw, ih);

      // Base cover from center of cookie so zero gaps exist
      const baseR = minDim * 0.28;
      const basePatch = makeFeatheredPatch(cookieImg, midX, midY, baseR, 256);
      for (let gy = 0; gy < 3; gy++) {
        for (let gx = 0; gx < 3; gx++) {
          const cx = ((gx + 0.5) / 3) * size + (rand() - 0.5) * 44;
          const cy = ((gy + 0.5) / 3) * size + (rand() - 0.5) * 44;
          stampWrappedPatch(ctx, basePatch, cx, cy, 290, rand() * Math.PI * 2, rand() > 0.5, size);
        }
      }

      // Layer 36 randomized middle patches (dough + chocolate chunks + cookie cracks)
      const patchPool = [];
      for (let p = 0; p < 12; p++) {
        const ang = (p / 12) * Math.PI * 2 + rand() * 0.4;
        const dist = minDim * (0.04 + rand() * 0.16); // stays strictly in the middle of the cookie!
        const srcR = minDim * (0.14 + rand() * 0.08);
        patchPool.push(makeFeatheredPatch(cookieImg, midX + Math.cos(ang) * dist, midY + Math.sin(ang) * dist, srcR, 192));
      }

      for (let i = 0; i < 38; i++) {
        const patch = patchPool[i % patchPool.length];
        const cx = rand() * size;
        const cy = rand() * size;
        const drawSize = 115 + rand() * 95;
        const rot = rand() * Math.PI * 2;
        stampWrappedPatch(ctx, patch, cx, cy, drawSize, rot, rand() > 0.5, size);
      }
      return;
    }

    // Immediate procedural fallback while cookie.png loads
    for (let i = 0; i < 90; i++) {
      const x = rand() * size, y = rand() * size, r = 10 + rand() * 24;
      ctx.fillStyle = rand() > 0.5 ? 'rgba(205, 148, 86, 0.22)' : 'rgba(244, 212, 162, 0.22)';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < 24; i++) {
      const x = rand() * size, y = rand() * size, s = 12 + rand() * 14;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rand() * Math.PI);
      ctx.fillStyle = '#4e2d1b';
      ctx.fillRect(-s * 0.5, -s * 0.5, s, s * 0.85);
      ctx.restore();
    }
  }

  /** Seamless 256x256 baked golden-brown crust edge tile sampled from the outer rim of cookie.png */
  function getCookieEdgeTile() {
    if (cookieEdgeTileCanvas) return cookieEdgeTileCanvas;
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const rand = global.TerrainNoise.mulberry32(9911);

    ctx.fillStyle = '#c88747';
    ctx.fillRect(0, 0, size, size);

    if (cookieImgReady && cookieImg && cookieImg.naturalWidth > 0) {
      const iw = cookieImg.naturalWidth;
      const ih = cookieImg.naturalHeight;
      const midX = iw * 0.5;
      const midY = ih * 0.5;
      const minDim = Math.min(iw, ih);

      // Sample patches strictly from the golden-brown baked outer crust ring (r = 0.34..0.38 of image width)
      const edgePatches = [];
      for (let p = 0; p < 10; p++) {
        const ang = (p / 10) * Math.PI * 2 + 0.15;
        const dist = minDim * 0.365;
        const srcR = minDim * 0.055;
        edgePatches.push(makeFeatheredPatch(cookieImg, midX + Math.cos(ang) * dist, midY + Math.sin(ang) * dist, srcR, 96));
      }

      for (let i = 0; i < 48; i++) {
        const patch = edgePatches[i % edgePatches.length];
        stampWrappedPatch(ctx, patch, rand() * size, rand() * size, 64 + rand() * 44, rand() * Math.PI * 2, rand() > 0.5, size);
      }
      // Slight warm toasted tint so the crust reads clearly around every outer edge
      ctx.fillStyle = 'rgba(176, 104, 38, 0.22)';
      ctx.fillRect(0, 0, size, size);
      cookieEdgeTileCanvas = canvas;
    }
    return canvas;
  }

  function buildSvgPattern(styleKey, enableDetails) {
    const style = STYLES[styleKey] || STYLES.stone;
    const patId = `terrain-pat-${styleKey}`;

    if (!enableDetails || style.textureType === 'matte') {
      return { defs: '', fillAttr: style.baseColor };
    }

    if (style.textureType === 'voronoi' || style.textureType === 'basalt' || style.textureType === 'glacier') {
      const variant = style.textureType === 'basalt' ? 'basalt' : style.textureType === 'glacier' ? 'glacier' : 'stone';
      const geom = getVoronoiGeometry(variant);
      const size = geom.tileSize;
      const palette = style.palette;
      const parts = [
        `<pattern id="${patId}" patternUnits="userSpaceOnUse" width="${size}" height="${size}">`,
        `<rect width="${size}" height="${size}" fill="${style.baseColor}"/>`,
      ];

      for (let i = 0; i < geom.cells.length; i++) {
        const { poly, shade } = geom.cells[i];
        if (poly.length < 3) continue;
        const fill = palette[shade % palette.length];

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (let j = 0; j < poly.length; j++) {
          if (poly[j].x < minX) minX = poly[j].x;
          if (poly[j].y < minY) minY = poly[j].y;
          if (poly[j].x > maxX) maxX = poly[j].x;
          if (poly[j].y > maxY) maxY = poly[j].y;
        }

        const oxList = [0];
        if (minX < 0) oxList.push(size);
        if (maxX > size) oxList.push(-size);
        const oyList = [0];
        if (minY < 0) oyList.push(size);
        if (maxY > size) oyList.push(-size);

        for (let a = 0; a < oxList.length; a++) {
          for (let b = 0; b < oyList.length; b++) {
            const ox = oxList[a], oy = oyList[b];
            const ptsStr = poly.map((p) => `${(p.x + ox).toFixed(1)},${(p.y + oy).toFixed(1)}`).join(' ');
            parts.push(
              `<polygon points="${ptsStr}" fill="${fill}" stroke="${style.groutColor}" stroke-width="${style.groutWidth}" stroke-linejoin="round"/>`
            );
          }
        }
      }
      parts.push('</pattern>');
      return { defs: parts.join('\n'), fillAttr: `url(#${patId})` };
    }

    const tile = getPatternTile(styleKey, true);
    const dataUrl = tile.toDataURL('image/png');
    return {
      defs: `<pattern id="${patId}" patternUnits="userSpaceOnUse" width="512" height="512"><image href="${dataUrl}" width="512" height="512"/></pattern>`,
      fillAttr: `url(#${patId})`,
    };
  }

  global.TerrainVoronoi = {
    LAYER_ORDER,
    STYLES,
    getPatternTile,
    getCookieEdgeTile,
    getCellCenterLookup,
    buildSvgPattern,
  };
})(window);
