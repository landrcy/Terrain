/**
 * Smooth Terrain Studio — Infinite Multi-Element 3D-Tiered Controller
 * - Infinite sparse-chunk canvas (pan & sculpt anywhere without walls)
 * - Scroll = Zoom canvas, Shift + Scroll = Increase/decrease cursor size
 * - True 3D elevation cursor alignment (top face lands right under your pointer!)
 */
(function (global) {
  'use strict';

  const canvas = document.getElementById('terrain-canvas');
  const ctx = canvas.getContext('2d');
  const brushCursor = document.getElementById('brush-cursor');
  const activeElementDot = document.getElementById('active-element-dot');
  const brandElementLabel = document.getElementById('brand-element-label');

  const engine = new global.TerrainEngine();
  const waterSim = new global.WaterSim(engine);

  // Keys 1-6 ordered from lowest to tallest
  const STYLE_KEYS_SHORTCUT = ['mesa', 'moss', 'matte', 'stone', 'glacier', 'basalt'];

  const state = {
    tool: 'brush',
    brushSize: 22,
    camera: { x: 0, y: 0, zoom: 1 },
    viewW: window.innerWidth,
    viewH: window.innerHeight,
    dpr: Math.min(2, window.devicePixelRatio || 1),

    isDown: false,
    activeButton: 0,
    spaceHeld: false,
    panStart: null,
    lastWorld: null,
    pointerClient: { x: -999, y: -999, inside: false },

    selectedObjId: null,
    hoveredObjId: null,
    dragTarget: null,
    wallDraft: null,
    hoverDirty: false,
    needsRender: true,
  };

  function screenToWorld(clientX, clientY) {
    return {
      x: (clientX - state.camera.x) / state.camera.zoom,
      y: (clientY - state.camera.y) / state.camera.zoom,
    };
  }

  function resetCamera() {
    const fitZoom = Math.min(state.viewW / 1060, (state.viewH - 130) / 700);
    state.camera.zoom = Math.max(0.55, Math.min(1.22, fitZoom));
    // Center world origin (0, 0) cleanly in viewport
    state.camera.x = state.viewW * 0.5;
    state.camera.y = state.viewH * 0.5;
    updateZoomReadout();
    updateBrushCursor();
    requestRender();
  }

  function zoomAt(factor, cx, cy) {
    const prevZoom = state.camera.zoom;
    const nextZoom = Math.max(0.08, Math.min(4.0, prevZoom * factor));
    const ratio = nextZoom / prevZoom;
    state.camera.x = cx - (cx - state.camera.x) * ratio;
    state.camera.y = cy - (cy - state.camera.y) * ratio;
    state.camera.zoom = nextZoom;
    updateZoomReadout();
    updateBrushCursor();
    requestRender();
  }

  function resizeCanvas() {
    state.viewW = window.innerWidth;
    state.viewH = window.innerHeight;
    state.dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(state.viewW * state.dpr);
    canvas.height = Math.round(state.viewH * state.dpr);
    canvas.style.width = `${state.viewW}px`;
    canvas.style.height = `${state.viewH}px`;
    requestRender();
  }

  let rafScheduled = false;
  let lastFrameTime = performance.now();

  function requestRender() {
    state.needsRender = true;
    if (!rafScheduled) {
      rafScheduled = true;
      lastFrameTime = performance.now();
      requestAnimationFrame(renderFrame);
    }
  }

  function renderFrame(now) {
    rafScheduled = false;
    const dt = Math.min(0.04, Math.max(0.004, ((now || performance.now()) - lastFrameTime) / 1000));
    lastFrameTime = now || performance.now();

    // Continuous water pouring while holding left-click in Water tool!
    if (state.isDown && state.tool === 'water' && !state.spaceHeld && !state.panStart) {
      const world = screenToWorld(state.pointerClient.x, state.pointerClient.y);
      if (state.activeButton === 2) {
        waterSim.drainAt(world.x, world.y, state.brushSize * 1.25);
      } else {
        const rate = Math.max(1, Math.min(4, Math.round(state.brushSize / 14)));
        waterSim.pourAt(world.x, world.y, state.brushSize, rate);
      }
      state.needsRender = true;
    }

    // Step physical liquid water simulation when particles exist
    const waterActive = waterSim.hasWater();
    if (waterActive) {
      waterSim.step(dt);
      state.needsRender = true;
    }

    if (!state.needsRender) return;
    state.needsRender = false;

    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

    const showHoverPreview =
      !state.isDown &&
      !state.spaceHeld &&
      state.pointerClient.inside &&
      (state.tool === 'brush' || state.tool === 'pillar') &&
      engine.params.livePreview;

    if (state.hoverDirty) {
      state.hoverDirty = false;
      if (showHoverPreview) {
        const world = screenToWorld(state.pointerClient.x, state.pointerClient.y);
        engine.updateHoverPreview(world.x, world.y, state.brushSize);
      } else {
        engine.updateHoverPreview(null, null, 0);
      }
    }

    engine.render(ctx, state.viewW, state.viewH, state.camera, {
      tool: state.tool,
      selectedObjId: state.selectedObjId,
      hoveredObjId: state.hoveredObjId,
      wallDraft: state.wallDraft,
      showHoverPreview,
      waterSim,
    });

    updateHistoryButtons();

    // Keep animating smoothly at 60fps while liquid water is present (0% idle CPU when empty!)
    if (waterSim.hasWater() || (state.isDown && state.tool === 'water')) {
      rafScheduled = true;
      requestAnimationFrame(renderFrame);
    }
  }

  // ---------------------------------------------------------------------------
  // Active Element & Tool Management
  // ---------------------------------------------------------------------------
  function syncElementUI(styleKey) {
    const style = global.TerrainVoronoi.STYLES[styleKey] || global.TerrainVoronoi.STYLES.stone;
    const layer = engine.getLayer(styleKey);

    document.querySelectorAll('.dock-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.style === styleKey);
    });

    activeElementDot.style.background = style.baseColor;
    activeElementDot.style.boxShadow = `0 0 0 3px ${style.baseColor}33`;
    brandElementLabel.textContent = style.name;

    const rockPct = Math.round(layer.rockiness * 100);
    document.getElementById('lbl-rockiness').textContent = `${style.name} Randomness`;
    document.getElementById('slider-rockiness').value = rockPct;
    document.getElementById('val-rockiness').textContent = `${rockPct}%`;

    document.getElementById('lbl-smooth').textContent = `${style.name} Smooth`;
    document.getElementById('slider-smooth').value = layer.smoothIterations;
    document.getElementById('val-smooth').textContent = String(layer.smoothIterations);
  }

  function setActiveElement(styleKey, convertSelected = true) {
    if (!global.TerrainVoronoi.STYLES[styleKey]) return;
    engine.setActiveStyle(styleKey);

    if (convertSelected && state.tool === 'move' && state.selectedObjId) {
      engine.setObjectStyle(state.selectedObjId, styleKey, true);
    }

    syncElementUI(styleKey);

    if (state.pointerClient.inside && !state.isDown && (state.tool === 'brush' || state.tool === 'pillar')) {
      state.hoverDirty = true;
    }

    requestRender();
  }

  function setTool(tool) {
    state.tool = tool;
    document.querySelectorAll('.tool-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tool === tool);
    });

    if (tool !== 'move') {
      state.selectedObjId = null;
      state.hoveredObjId = null;
    }
    if (tool !== 'brush' && tool !== 'pillar') {
      engine.updateHoverPreview(null, null, 0);
    }

    canvas.classList.toggle('pan-mode', tool === 'pan' || state.spaceHeld);
    canvas.style.cursor = tool === 'move' ? 'default' : tool === 'pan' ? 'grab' : 'crosshair';
    updateBrushCursor();
    requestRender();
  }

  function updateBrushCursor() {
    const showRing =
      state.pointerClient.inside &&
      !state.spaceHeld &&
      (state.tool === 'brush' ||
        state.tool === 'eraser' ||
        state.tool === 'smooth' ||
        state.tool === 'water' ||
        state.tool === 'pillar' ||
        state.tool === 'wall');

    if (!showRing) {
      brushCursor.classList.remove('visible');
      return;
    }

    const diam = Math.max(6, state.brushSize * 2 * state.camera.zoom);
    brushCursor.style.width = `${diam}px`;
    brushCursor.style.height = `${diam}px`;
    brushCursor.style.left = `${state.pointerClient.x}px`;
    brushCursor.style.top = `${state.pointerClient.y}px`;
    brushCursor.classList.add('visible');
    brushCursor.classList.toggle('carve', state.tool === 'eraser' || state.activeButton === 2);
    brushCursor.classList.toggle('smooth', state.tool === 'smooth');
    brushCursor.classList.toggle('water', state.tool === 'water' && state.activeButton !== 2);
  }

  function setBrushSize(val) {
    const clamped = Math.max(8, Math.min(180, Math.round(val)));
    state.brushSize = clamped;
    const slider = document.getElementById('slider-size');
    if (clamped > Number(slider.max)) slider.max = String(clamped);
    slider.value = clamped;
    document.getElementById('val-size').textContent = `${clamped}px`;

    if (state.tool === 'move' && state.selectedObjId) {
      const obj = engine.objects.find((o) => o.id === state.selectedObjId);
      if (obj) {
        engine.markObjectDirty(obj);
        obj.r = clamped;
        engine.markObjectDirty(obj);
        requestRender();
      }
    }
    updateBrushCursor();
  }

  // ---------------------------------------------------------------------------
  // Pointer Interactions (Infinite World, Zero Boundary Clamping!)
  // ---------------------------------------------------------------------------
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    state.isDown = true;
    state.activeButton = e.button;
    state.pointerClient = { x: e.clientX, y: e.clientY, inside: true };

    const world = screenToWorld(e.clientX, e.clientY);
    state.lastWorld = world;

    if (e.button === 1 || state.spaceHeld || state.tool === 'pan') {
      state.panStart = {
        clientX: e.clientX,
        clientY: e.clientY,
        camX: state.camera.x,
        camY: state.camera.y,
      };
      canvas.classList.add('pan-mode', 'panning');
      engine.updateHoverPreview(null, null, 0);
      updateBrushCursor();
      return;
    }

    // In Water tool, left-click pours liquid particles and right-click drains water (without carving walls!)
    if (state.tool === 'water') {
      engine.updateHoverPreview(null, null, 0);
      if (e.button === 2) {
        waterSim.drainAt(world.x, world.y, state.brushSize * 1.25);
      } else {
        const rate = Math.max(1, Math.min(4, Math.round(state.brushSize / 12)));
        waterSim.pourAt(world.x, world.y, state.brushSize, rate);
      }
      updateBrushCursor();
      requestRender();
      return;
    }

    const effectiveTool = e.button === 2 ? 'eraser' : state.tool;
    engine.updateHoverPreview(null, null, 0);

    if (effectiveTool === 'move') {
      const hit = engine.hitTestObject(world.x, world.y, 12 / state.camera.zoom);
      if (hit) {
        engine.pushHistory();
        state.selectedObjId = hit.obj.id;
        state.dragTarget = {
          obj: hit.obj,
          part: hit.part,
          startWx: world.x,
          startWy: world.y,
          orig: { ...hit.obj },
        };
        state.brushSize = Math.round(hit.obj.r);
        document.getElementById('slider-size').value = state.brushSize;
        document.getElementById('val-size').textContent = `${state.brushSize}px`;
        engine.setActiveStyle(hit.obj.styleKey);
        syncElementUI(hit.obj.styleKey);
        canvas.style.cursor = 'grabbing';
      } else {
        state.selectedObjId = null;
      }
      requestRender();
      return;
    }

    if (effectiveTool === 'brush') {
      engine.beginStroke('add', engine.params.activeStyle);
      engine.stampStrokeSegment(world.x, world.y, world.x, world.y, state.brushSize);
      requestRender();
      return;
    }

    if (effectiveTool === 'eraser') {
      engine.beginStroke('carve', engine.params.activeStyle);
      engine.stampStrokeSegment(world.x, world.y, world.x, world.y, state.brushSize);
      waterSim.drainAt(world.x, world.y, state.brushSize);
      updateBrushCursor();
      requestRender();
      return;
    }

    if (effectiveTool === 'smooth') {
      engine.pushHistory();
      engine.applySmoothBrush(world.x, world.y, state.brushSize * 1.35, 0.45);
      requestRender();
      return;
    }

    if (effectiveTool === 'pillar') {
      // Shift ground footprint Y by +H so the blob's top face lands right under your cursor!
      const h = engine.getLayerHeight(engine.params.activeStyle);
      const obj = engine.addBlob(world.x, world.y + h, state.brushSize, engine.params.activeStyle, true);
      state.selectedObjId = obj.id;
      state.dragTarget = {
        obj,
        part: 'body',
        startWx: world.x,
        startWy: world.y,
        orig: { ...obj },
      };
      requestRender();
      return;
    }

    if (effectiveTool === 'wall') {
      const h = engine.getLayerHeight(engine.params.activeStyle);
      const obj = engine.addWall(
        world.x,
        world.y + h,
        world.x + 1,
        world.y + h,
        Math.max(10, state.brushSize * 0.8),
        engine.params.activeStyle,
        true
      );
      state.selectedObjId = obj.id;
      state.wallDraft = { x1: world.x, y1: world.y, x2: world.x, y2: world.y, h, obj };
      requestRender();
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    state.pointerClient = { x: e.clientX, y: e.clientY, inside: true };
    const world = screenToWorld(e.clientX, e.clientY);

    if (state.panStart) {
      state.camera.x = state.panStart.camX + (e.clientX - state.panStart.clientX);
      state.camera.y = state.panStart.camY + (e.clientY - state.panStart.clientY);
      requestRender();
      return;
    }

    updateBrushCursor();

    if (!state.isDown) {
      if (state.tool === 'move') {
        const hit = engine.hitTestObject(world.x, world.y, 12 / state.camera.zoom);
        const nextHover = hit ? hit.obj.id : null;
        canvas.style.cursor = hit ? 'grab' : 'default';
        if (nextHover !== state.hoveredObjId) {
          state.hoveredObjId = nextHover;
          requestRender();
        }
      } else if ((state.tool === 'brush' || state.tool === 'pillar') && engine.params.livePreview && !state.spaceHeld) {
        state.hoverDirty = true;
        requestRender();
      }
      return;
    }

    if (state.dragTarget) {
      const { obj, part, startWx, startWy, orig } = state.dragTarget;
      const dx = world.x - startWx;
      const dy = world.y - startWy;

      // Mark ONLY the chunks at old position + new position dirty (O(1) drag!)
      engine.markObjectDirty(obj);

      if (obj.type === 'blob') {
        obj.x = orig.x + dx;
        obj.y = orig.y + dy;
      } else if (part === 'p1') {
        obj.x1 = orig.x1 + dx;
        obj.y1 = orig.y1 + dy;
      } else if (part === 'p2') {
        obj.x2 = orig.x2 + dx;
        obj.y2 = orig.y2 + dy;
      } else {
        obj.x1 = orig.x1 + dx;
        obj.y1 = orig.y1 + dy;
        obj.x2 = orig.x2 + dx;
        obj.y2 = orig.y2 + dy;
      }

      engine.markObjectDirty(obj);
      requestRender();
      return;
    }

    if (state.wallDraft) {
      let tx = world.x;
      let ty = world.y;
      if (e.shiftKey) {
        const dx = tx - state.wallDraft.x1;
        const dy = ty - state.wallDraft.y1;
        const dist = Math.hypot(dx, dy);
        const snapped = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12);
        tx = state.wallDraft.x1 + Math.cos(snapped) * dist;
        ty = state.wallDraft.y1 + Math.sin(snapped) * dist;
      }
      engine.markObjectDirty(state.wallDraft.obj);
      state.wallDraft.x2 = tx;
      state.wallDraft.y2 = ty;
      state.wallDraft.obj.x2 = tx;
      state.wallDraft.obj.y2 = ty + state.wallDraft.h;
      engine.markObjectDirty(state.wallDraft.obj);
      requestRender();
      return;
    }

    if (state.tool === 'water') {
      if (state.activeButton === 2) {
        waterSim.drainAt(world.x, world.y, state.brushSize * 1.25);
      }
      state.lastWorld = world;
      requestRender();
      return;
    }

    const effectiveTool = state.activeButton === 2 ? 'eraser' : state.tool;

    if (effectiveTool === 'brush' || effectiveTool === 'eraser') {
      if (state.lastWorld) {
        const stepDist = Math.hypot(world.x - state.lastWorld.x, world.y - state.lastWorld.y);
        // Skip tiny sub-2.5px micro-jitter on high-polling-rate mice
        if (stepDist < 2.5) return;
        engine.stampStrokeSegment(state.lastWorld.x, state.lastWorld.y, world.x, world.y, state.brushSize);
      }
      if (effectiveTool === 'eraser') waterSim.drainAt(world.x, world.y, state.brushSize);
      state.lastWorld = world;
      requestRender();
      return;
    }

    if (effectiveTool === 'smooth') {
      if (state.lastWorld && Math.hypot(world.x - state.lastWorld.x, world.y - state.lastWorld.y) < 4) return;
      engine.applySmoothBrush(world.x, world.y, state.brushSize * 1.35, 0.36);
      state.lastWorld = world;
      requestRender();
    }
  });

  function finishPointer(e) {
    if (state.panStart) {
      state.panStart = null;
      canvas.classList.remove('panning');
      if (!state.spaceHeld && state.tool !== 'pan') canvas.classList.remove('pan-mode');
    }

    if (engine.strokeActive) engine.endStroke();

    if (state.dragTarget) {
      state.dragTarget = null;
      if (state.tool === 'move') canvas.style.cursor = 'grab';
      else state.selectedObjId = null;
    }

    if (state.wallDraft) {
      state.wallDraft = null;
      if (state.tool !== 'move') state.selectedObjId = null;
    }

    state.isDown = false;
    state.activeButton = 0;
    state.lastWorld = null;
    updateBrushCursor();
    requestRender();

    if (e && canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }
  }

  canvas.addEventListener('pointerup', finishPointer);
  canvas.addEventListener('pointercancel', finishPointer);

  canvas.addEventListener('pointerleave', () => {
    state.pointerClient.inside = false;
    brushCursor.classList.remove('visible');
    if (engine.hoverPreview) {
      engine.updateHoverPreview(null, null, 0);
      requestRender();
    }
  });

  // Scroll = Zoom canvas; Shift + Scroll = Increase/decrease brush size!
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      // On Windows/macOS, Shift+Wheel often shifts vertical delta into deltaX
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (delta === 0) return;

      if (e.shiftKey) {
        // Shift + Scroll -> Increase/decrease brush size
        const step = state.brushSize >= 40 ? 4 : 2;
        setBrushSize(state.brushSize + (delta < 0 ? step : -step));

        if (
          state.pointerClient.inside &&
          !state.isDown &&
          (state.tool === 'brush' || state.tool === 'pillar') &&
          engine.params.livePreview
        ) {
          state.hoverDirty = true;
          requestRender();
        }
      } else {
        // Scroll -> Zoom canvas in/out at cursor
        zoomAt(delta < 0 ? 1.12 : 1 / 1.12, e.clientX, e.clientY);
      }
    },
    { passive: false }
  );

  // ---------------------------------------------------------------------------
  // Keyboard Shortcuts
  // ---------------------------------------------------------------------------
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    const key = e.key.toLowerCase();

    if (e.code === 'Space' && !state.spaceHeld) {
      e.preventDefault();
      state.spaceHeld = true;
      canvas.classList.add('pan-mode');
      brushCursor.classList.remove('visible');
      engine.updateHoverPreview(null, null, 0);
      requestRender();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && key === 'z') {
      e.preventDefault();
      if (e.shiftKey ? engine.redo() : engine.undo()) requestRender();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && key === 'y') {
      e.preventDefault();
      if (engine.redo()) requestRender();
      return;
    }

    if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedObjId) {
      e.preventDefault();
      engine.removeObject(state.selectedObjId, true);
      state.selectedObjId = null;
      requestRender();
      return;
    }

    if (key >= '1' && key <= '6') {
      setActiveElement(STYLE_KEYS_SHORTCUT[Number(key) - 1], true);
      return;
    }

    switch (key) {
      case 'v': setTool('move'); break;
      case 'b': setTool('brush'); break;
      case 'l': setTool('wall'); break;
      case 'p': setTool('pillar'); break;
      case 'e': setTool('eraser'); break;
      case 's': setTool('smooth'); break;
      case 'w': setTool('water'); break;
      case 'h': setTool('pan'); break;
      case '[': setBrushSize(state.brushSize - 4); break;
      case ']': setBrushSize(state.brushSize + 4); break;
      case '0': resetCamera(); break;
      case '=':
      case '+': zoomAt(1.18, state.viewW * 0.5, state.viewH * 0.5); break;
      case '-': zoomAt(1 / 1.18, state.viewW * 0.5, state.viewH * 0.5); break;
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      state.spaceHeld = false;
      if (state.tool !== 'pan') canvas.classList.remove('pan-mode', 'panning');
      updateBrushCursor();
    }
  });

  // ---------------------------------------------------------------------------
  // UI Controls Binding
  // ---------------------------------------------------------------------------
  function updateZoomReadout() {
    document.getElementById('btn-zoom-reset').textContent = `${Math.round(state.camera.zoom * 100)}%`;
  }

  function updateHistoryButtons() {
    document.getElementById('btn-undo').disabled = !engine.canUndo();
    document.getElementById('btn-redo').disabled = !engine.canRedo();
    const mesaBtn = document.getElementById('btn-ground-mesa');
    if (mesaBtn) mesaBtn.classList.toggle('active', engine.isGroundMesa());
  }

  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });

  document.querySelectorAll('.dock-btn').forEach((btn) => {
    btn.addEventListener('click', () => setActiveElement(btn.dataset.style, true));
  });

  document.getElementById('btn-undo').addEventListener('click', () => {
    if (engine.undo()) requestRender();
  });
  document.getElementById('btn-redo').addEventListener('click', () => {
    if (engine.redo()) requestRender();
  });
  document.getElementById('btn-ground-mesa').addEventListener('click', () => {
    engine.toggleGroundMesa(true);
    requestRender();
  });
  document.getElementById('btn-reset').addEventListener('click', () => {
    state.selectedObjId = null;
    state.hoveredObjId = null;
    engine.clearAll(true);
    waterSim.clear();
    engine.params.mesaGround = false;
    resetCamera();
    requestRender();
  });
  document.getElementById('btn-drain-water').addEventListener('click', () => {
    waterSim.clear();
    requestRender();
  });
  document.getElementById('btn-random').addEventListener('click', () => {
    state.selectedObjId = null;
    waterSim.clear();
    engine.loadScene('random');
    requestRender();
  });
  document.getElementById('btn-clear').addEventListener('click', () => {
    state.selectedObjId = null;
    state.hoveredObjId = null;
    engine.clearAll(true);
    waterSim.clear();
    requestRender();
  });

  document.getElementById('btn-export-png').addEventListener('click', () => {
    const dataUrl = engine.exportPNG(state.viewW, state.viewH, state.camera, waterSim);
    const link = document.createElement('a');
    link.download = `smooth-terrain-${Date.now()}.png`;
    link.href = dataUrl;
    link.click();
  });

  document.getElementById('btn-export-svg').addEventListener('click', () => {
    const svgText = engine.exportSVG(state.viewW, state.viewH, state.camera);
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = `smooth-terrain-${Date.now()}.svg`;
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  const panel = document.getElementById('inspector-panel');
  const btnTogglePanel = document.getElementById('btn-toggle-panel');
  btnTogglePanel.addEventListener('click', () => {
    const collapsed = panel.classList.toggle('collapsed');
    btnTogglePanel.classList.toggle('active', !collapsed);
  });

  // Hidden Settings Drawer Sliders
  document.getElementById('slider-pull').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    engine.params.pullRadius = v;
    document.getElementById('val-pull').textContent = `${v}px`;
    engine.markAllDirty(true);
    requestRender();
  });

  document.getElementById('slider-size').addEventListener('input', (e) => {
    setBrushSize(Number(e.target.value));
  });

  document.getElementById('slider-rockiness').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    engine.setLayerRockiness(engine.params.activeStyle, v / 100);
    document.getElementById('val-rockiness').textContent = `${v}%`;
    requestRender();
  });

  document.getElementById('slider-smooth').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    engine.setLayerSmooth(engine.params.activeStyle, v);
    document.getElementById('val-smooth').textContent = String(v);
    requestRender();
  });

  document.getElementById('slider-depth').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    engine.params.depthScale = v / 100;
    document.getElementById('val-depth').textContent = `${v}%`;
    requestRender();
  });

  document.getElementById('slider-outline').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    engine.params.outlineWidth = v;
    document.getElementById('val-outline').textContent = `${v.toFixed(1)}px`;
    requestRender();
  });

  document.getElementById('slider-shadow').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    engine.params.shadowOpacity = v / 100;
    document.getElementById('val-shadow').textContent = `${v}%`;
    requestRender();
  });

  document.getElementById('chk-preview').addEventListener('change', (e) => {
    engine.params.livePreview = e.target.checked;
    if (!e.target.checked) {
      engine.updateHoverPreview(null, null, 0);
      requestRender();
    }
  });

  document.getElementById('chk-handles').addEventListener('change', (e) => {
    engine.params.showHandles = e.target.checked;
    requestRender();
  });

  document.getElementById('chk-voronoi').addEventListener('change', (e) => {
    engine.params.useTextures = e.target.checked;
    requestRender();
  });

  document.getElementById('chk-grid').addEventListener('change', (e) => {
    engine.params.showGrid = e.target.checked;
    requestRender();
  });

  document.querySelectorAll('.scene-btn[data-scene]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedObjId = null;
      state.hoveredObjId = null;
      engine.loadScene(btn.dataset.scene);
      if (btn.dataset.scene === 'metaballs') setTool('move');
      resetCamera();
      requestRender();
    });
  });

  document.getElementById('btn-zoom-in').addEventListener('click', () => {
    zoomAt(1.2, state.viewW * 0.5, state.viewH * 0.5);
  });
  document.getElementById('btn-zoom-out').addEventListener('click', () => {
    zoomAt(1 / 1.2, state.viewW * 0.5, state.viewH * 0.5);
  });
  document.getElementById('btn-zoom-reset').addEventListener('click', resetCamera);

  window.addEventListener('resize', resizeCanvas);

  // Initialize on a clean blank infinite canvas
  resizeCanvas();
  engine.clearAll(false);
  engine.undoStack.length = 0;
  syncElementUI('stone');
  resetCamera();
  setTool('brush');
})(window);
