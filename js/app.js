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
  const sfx = new global.SoundFX();
  const freecam = new global.WebGLFreecam(
    document.getElementById('webgl-canvas'),
    document.getElementById('freecam-hud')
  );

  function toggleFreecam() {
    sfx.unlock();
    if (freecam.active) {
      freecam.exit();
      sfx.tick();
      requestRender();
    } else {
      brushCursor.classList.remove('visible');
      engine.updateHoverPreview(null, null, 0);
      if (freecam.enter(engine, state.camera, state.viewW, state.viewH)) {
        sfx.whoosh();
      }
    }
  }

  // Keys 1-8 ordered from flat ground Ice up to tallest Basalt
  const STYLE_KEYS_SHORTCUT = ['ice', 'mesa', 'moss', 'cookie', 'matte', 'stone', 'glacier', 'basalt'];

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
    const { ySquash } = engine.getViewMetrics();
    return {
      x: (clientX - state.camera.x) / state.camera.zoom,
      y: (clientY - state.camera.y) / (state.camera.zoom * ySquash),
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
    const nextZoom = Math.max(0.04, Math.min(12.0, prevZoom * factor));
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

  function requestRender() {
    state.needsRender = true;
    if (!rafScheduled) {
      rafScheduled = true;
      requestAnimationFrame(renderFrame);
    }
  }

  function renderFrame() {
    rafScheduled = false;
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
    });

    updateHistoryButtons();
    // Keep animating smoothly at 60-165fps while animated Water ground is active!
    if (engine.isGroundWater() && !freecam.active) {
      requestRender();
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

    if (debugInputs.has('slider-rockiness')) debugInputs.get('slider-rockiness').value = rockPct;
    document.getElementById('lbl-smooth').textContent = `${style.name} Smooth`;
    document.getElementById('slider-smooth').value = layer.smoothIterations;
    document.getElementById('val-smooth').textContent = String(layer.smoothIterations);
    if (debugInputs.has('slider-smooth')) debugInputs.get('slider-smooth').value = layer.smoothIterations;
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
        state.tool === 'grow' ||
        state.tool === 'shrink' ||
        state.tool === 'pillar' ||
        state.tool === 'wall');

    if (!showRing) {
      brushCursor.classList.remove('visible');
      return;
    }

    const { ySquash } = engine.getViewMetrics();
    const diam = Math.max(6, state.brushSize * 2 * state.camera.zoom);
    brushCursor.style.width = `${diam}px`;
    brushCursor.style.height = `${Math.max(4, diam * ySquash)}px`;
    brushCursor.style.left = `${state.pointerClient.x}px`;
    brushCursor.style.top = `${state.pointerClient.y}px`;
    brushCursor.classList.add('visible');
    brushCursor.classList.toggle('carve', state.tool === 'eraser' || state.activeButton === 2);
    brushCursor.classList.toggle('smooth', state.tool === 'smooth');
  }

  function setBrushSize(val, uncapped = false) {
    const num = Number(val);
    if (!Number.isFinite(num)) return;
    const clamped = uncapped ? Math.max(1, num) : Math.max(8, Math.min(180, Math.round(num)));
    state.brushSize = clamped;
    const slider = document.getElementById('slider-size');
    if (clamped > Number(slider.max)) slider.max = String(clamped);
    slider.value = clamped;
    document.getElementById('val-size').textContent = `${clamped}px`;
    if (debugInputs.has('slider-size')) debugInputs.get('slider-size').value = clamped;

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
    sfx.unlock();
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
        sfx.pickup();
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
      sfx.place(engine.params.activeStyle, state.brushSize / 70);
      requestRender();
      return;
    }

    if (effectiveTool === 'eraser') {
      engine.beginStroke('carve', engine.params.activeStyle);
      engine.stampStrokeSegment(world.x, world.y, world.x, world.y, state.brushSize);
      sfx.carve(true);
      updateBrushCursor();
      requestRender();
      return;
    }

    if (effectiveTool === 'smooth') {
      engine.pushHistory();
      engine.applySmoothBrush(world.x, world.y, state.brushSize * 1.35, 0.45);
      sfx.smooth();
      requestRender();
      return;
    }

    if (effectiveTool === 'grow' || effectiveTool === 'shrink') {
      engine.pushHistory();
      const dir = effectiveTool === 'grow' ? 1 : -1;
      engine.applyClumpBrush(world.x, world.y, state.brushSize * 1.55, dir, 0.72);
      if (effectiveTool === 'grow') sfx.place(engine.params.activeStyle, 0.6);
      else sfx.carve(true);
      requestRender();
      // Keep growing or shrinking continuously while holding the mouse button down!
      if (state.clumpTimer) clearInterval(state.clumpTimer);
      state.clumpTimer = setInterval(() => {
        if (!state.isDown || (state.tool !== 'grow' && state.tool !== 'shrink')) {
          clearInterval(state.clumpTimer);
          state.clumpTimer = null;
          return;
        }
        const curW = screenToWorld(state.pointerClient.x, state.pointerClient.y);
        engine.applyClumpBrush(curW.x, curW.y, state.brushSize * 1.55, state.tool === 'grow' ? 1 : -1, 0.42);
        requestRender();
      }, 65);
      return;
    }

    if (effectiveTool === 'pillar') {
      // Shift ground footprint Y by +H so the blob's top face lands right under your cursor!
      const h = engine.getLayerHeight(engine.params.activeStyle);
      const obj = engine.addBlob(world.x, world.y + h, state.brushSize, engine.params.activeStyle, true);
      sfx.place(engine.params.activeStyle, state.brushSize / 60);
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
      sfx.pickup();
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

    const effectiveTool = state.activeButton === 2 ? 'eraser' : state.tool;

    if (effectiveTool === 'brush' || effectiveTool === 'eraser') {
      if (state.lastWorld) {
        const stepDist = Math.hypot(world.x - state.lastWorld.x, world.y - state.lastWorld.y);
        // Skip tiny sub-2.5px micro-jitter on high-polling-rate mice
        if (stepDist < 2.5) return;
        engine.stampStrokeSegment(state.lastWorld.x, state.lastWorld.y, world.x, world.y, state.brushSize);
        if (effectiveTool === 'brush') sfx.scrape(engine.params.activeStyle);
        else sfx.carve(false);
      }
      state.lastWorld = world;
      requestRender();
      return;
    }

    if (effectiveTool === 'smooth') {
      if (state.lastWorld && Math.hypot(world.x - state.lastWorld.x, world.y - state.lastWorld.y) < 4) return;
      engine.applySmoothBrush(world.x, world.y, state.brushSize * 1.35, 0.36);
      sfx.smooth();
      state.lastWorld = world;
      requestRender();
    } else if (effectiveTool === 'grow' || effectiveTool === 'shrink') {
      if (state.lastWorld && Math.hypot(world.x - state.lastWorld.x, world.y - state.lastWorld.y) < 5) return;
      engine.applyClumpBrush(world.x, world.y, state.brushSize * 1.55, effectiveTool === 'grow' ? 1 : -1, 0.48);
      state.lastWorld = world;
      requestRender();
    }
  });

  function finishPointer(e) {
    if (state.clumpTimer) {
      clearInterval(state.clumpTimer);
      state.clumpTimer = null;
    }
    if (state.panStart) {
      state.panStart = null;
      canvas.classList.remove('panning');
      if (!state.spaceHeld && state.tool !== 'pan') canvas.classList.remove('pan-mode');
    }

    if (engine.strokeActive) {
      const wasAdd = engine.strokeMode === 'add';
      const strokeStyle = engine.strokeStyle;
      engine.endStroke();
      // Soft "settle" thud when you lift the brush after painting
      if (wasAdd) sfx.place(strokeStyle, 0.4);
    }

    if (state.dragTarget) {
      if (state.tool === 'move') {
        sfx.place(state.dragTarget.obj.styleKey, 0.5); // drop piece into place
        canvas.style.cursor = 'grab';
      } else {
        state.selectedObjId = null;
      }
      state.dragTarget = null;
    }

    if (state.wallDraft) {
      sfx.place(state.wallDraft.obj.styleKey, 0.85);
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
    sfx.unlock();

    const key = e.key.toLowerCase();

    if (key === 'u') {
      e.preventDefault();
      toggleFreecam();
      return;
    }

    if (freecam.active) return;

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

    if (key >= '1' && key <= '8') {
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
      case 'g': setTool('grow'); break;
      case 'k': setTool('shrink'); break;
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
    const infBtn = document.getElementById('btn-infinite-dirt');
    if (infBtn) infBtn.classList.toggle('active', engine.isInfiniteDirtMode());
  }

  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });

  const dockContainer = document.getElementById('style-swatches');
  let draggedDockBtn = null;

  function applyDockOrderToHeights() {
    const btns = Array.from(dockContainer.querySelectorAll('.dock-btn'));
    const newOrder = btns.map((b) => b.dataset.style);
    // Reorder TerrainVoronoi.LAYER_ORDER in-place (Low on left -> High on right!)
    const lo = global.TerrainVoronoi.LAYER_ORDER;
    const hiddenKeys = lo.filter((k) => !newOrder.includes(k));
    lo.length = 0;
    for (const k of newOrder) lo.push(k);
    for (const k of hiddenKeys) lo.push(k);

    // Assign smoothly ascending 3D heights from Low (left) to High (right) + update 3D dock chip heights!
    const n = newOrder.length;
    for (let i = 0; i < n; i++) {
      const key = newOrder[i];
      const st = global.TerrainVoronoi.STYLES[key];
      if (!st) continue;
      if (i === 0 && key === 'ice') {
        st.height = 0.01;
      } else {
        const frac = n > 1 ? i / (n - 1) : 0;
        st.height = Math.round(5 + frac * 39); // 5px (leftmost) -> 44px (rightmost)!
      }
      const chip = btns[i].querySelector('.dock-chip');
      if (chip) {
        const chipH = st.height <= 0.1 ? 0 : (1.8 + (i / Math.max(1, n - 1)) * 7.5);
        chip.style.setProperty('--h', `${chipH.toFixed(1)}px`);
        chip.classList.toggle('flat', st.height <= 0.1);
      }
    }
    engine.markAllDirty(true);
    requestRender();
  }

  document.querySelectorAll('.dock-btn').forEach((btn) => {
    btn.addEventListener('click', () => setActiveElement(btn.dataset.style, true));
    btn.addEventListener('dragstart', (e) => {
      draggedDockBtn = btn;
      btn.classList.add('dragging-dock');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', btn.dataset.style);
    });
    btn.addEventListener('dragend', () => {
      btn.classList.remove('dragging-dock');
      dockContainer.querySelectorAll('.dock-btn').forEach((b) => {
        b.classList.remove('drag-over-left', 'drag-over-right');
      });
      draggedDockBtn = null;
    });
    btn.addEventListener('dragover', (e) => {
      if (!draggedDockBtn || draggedDockBtn === btn) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const rect = btn.getBoundingClientRect();
      const isRight = e.clientX > rect.left + rect.width * 0.5;
      btn.classList.toggle('drag-over-right', isRight);
      btn.classList.toggle('drag-over-left', !isRight);
    });
    btn.addEventListener('dragleave', () => {
      btn.classList.remove('drag-over-left', 'drag-over-right');
    });
    btn.addEventListener('drop', (e) => {
      e.preventDefault();
      if (!draggedDockBtn || draggedDockBtn === btn) return;
      const rect = btn.getBoundingClientRect();
      const isRight = e.clientX > rect.left + rect.width * 0.5;
      btn.classList.remove('drag-over-left', 'drag-over-right');
      if (isRight) btn.after(draggedDockBtn);
      else btn.before(draggedDockBtn);
      sfx.tick();
      applyDockOrderToHeights();
    });
  });

  document.getElementById('btn-undo').addEventListener('click', () => {
    sfx.unlock();
    if (engine.undo()) { sfx.tick(); requestRender(); }
  });
  document.getElementById('btn-redo').addEventListener('click', () => {
    sfx.unlock();
    if (engine.redo()) { sfx.tick(); requestRender(); }
  });
  document.getElementById('btn-freecam').addEventListener('click', toggleFreecam);
  document.getElementById('btn-exit-freecam').addEventListener('click', () => {
    if (freecam.active) toggleFreecam();
  });
  const btnGroundMesa = document.getElementById('btn-ground-mesa');
  const btnGroundWater = document.getElementById('btn-ground-water');
  btnGroundMesa.addEventListener('click', () => {
    const on = engine.toggleGroundMesa(true);
    btnGroundMesa.classList.toggle('active', on);
    if (btnGroundWater) btnGroundWater.classList.remove('active');
    requestRender();
  });
  if (btnGroundWater) {
    btnGroundWater.addEventListener('click', () => {
      const on = engine.toggleGroundWater(true);
      btnGroundWater.classList.toggle('active', on);
      btnGroundMesa.classList.remove('active');
      requestRender();
    });
  }
  document.getElementById('btn-reset').addEventListener('click', () => {
    sfx.unlock();
    sfx.whoosh();
    state.selectedObjId = null;
    state.hoveredObjId = null;
    if (engine.isInfiniteDirtMode()) {
      engine.setInfiniteDirtMode(true, true); // Fresh random infinite dirt seed!
      syncElementUI('dirt');
    } else {
      engine.clearAll(true);
      engine.params.mesaGround = false;
    }
    resetCamera();
    requestRender();
  });
  document.getElementById('btn-random').addEventListener('click', () => {
    state.selectedObjId = null;
    engine.loadScene('random');
    requestRender();
  });
  document.getElementById('btn-clear').addEventListener('click', () => {
    sfx.unlock();
    sfx.whoosh();
    state.selectedObjId = null;
    state.hoveredObjId = null;
    engine.clearAll(true);
    requestRender();
  });

  document.getElementById('btn-export-png').addEventListener('click', () => {
    const dataUrl = engine.exportPNG(state.viewW, state.viewH, state.camera);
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

  // Hidden Settings Drawer Sliders & Uncapped Debug Mode Inputs
  const debugInputs = new Map();

  function applySliderValue(id, rawVal, fromDebug = false) {
    const v = Number(rawVal);
    if (!Number.isFinite(v)) return;
    const slider = document.getElementById(id);
    if (slider && !fromDebug && debugInputs.has(id)) {
      debugInputs.get(id).value = v;
    } else if (slider && fromDebug) {
      if (v > Number(slider.max)) slider.max = String(v);
      if (v < Number(slider.min)) slider.min = String(v);
      slider.value = v;
    }

    switch (id) {
      case 'slider-pull':
        engine.params.pullRadius = v;
        document.getElementById('val-pull').textContent = `${v}px`;
        engine.markAllDirty(true);
        requestRender();
        break;
      case 'slider-size':
        setBrushSize(v, fromDebug);
        break;
      case 'slider-rockiness':
        engine.setLayerRockiness(engine.params.activeStyle, v / 100);
        document.getElementById('val-rockiness').textContent = `${v}%`;
        requestRender();
        break;
      case 'slider-smooth': {
        // Guard against >10 Chaikin passes which would exponentially explode vertex count
        const safeSmooth = Math.max(0, Math.min(10, Math.round(v)));
        engine.setLayerSmooth(engine.params.activeStyle, safeSmooth);
        document.getElementById('val-smooth').textContent = String(safeSmooth);
        requestRender();
        break;
      }
      case 'slider-depth':
        engine.params.depthScale = v / 100;
        document.getElementById('val-depth').textContent = `${v}%`;
        requestRender();
        break;
      case 'slider-angle':
        engine.params.viewAngle = v;
        document.getElementById('val-angle').textContent = `${v}°`;
        updateBrushCursor();
        requestRender();
        break;
      case 'slider-hills':
        engine.params.hillAnomalies = v / 100;
        document.getElementById('val-hills').textContent = `${v}%`;
        engine.markAllDirty(false);
        requestRender();
        break;
      case 'slider-outline':
        engine.params.outlineWidth = Math.abs(v);
        document.getElementById('val-outline').textContent = `${v.toFixed(1)}px`;
        requestRender();
        break;
      case 'slider-shadow':
        engine.params.shadowOpacity = Math.max(0, Math.min(1, v / 100));
        document.getElementById('val-shadow').textContent = `${v}%`;
        requestRender();
        break;
      case 'slider-volume':
        sfx.unlock();
        sfx.setVolume(Math.max(0, v / 100));
        document.getElementById('val-volume').textContent = `${Math.round(v)}%`;
        break;
    }
  }

  // Inject an uncapped number input into every slider row for Debug Mode
  const DEBUG_UNITS = {
    'slider-pull': 'px',
    'slider-size': 'px',
    'slider-rockiness': '%',
    'slider-smooth': 'x',
    'slider-depth': '%',
    'slider-angle': '°',
    'slider-hills': '%',
    'slider-outline': 'px',
    'slider-shadow': '%',
    'slider-volume': '%',
  };

  panel.querySelectorAll('.control-row input[type="range"]').forEach((slider) => {
    const id = slider.id;
    const wrap = document.createElement('div');
    wrap.className = 'debug-input-wrap';
    const num = document.createElement('input');
    num.type = 'number';
    num.step = 'any';
    num.className = 'debug-num-input';
    num.value = slider.value;
    num.setAttribute('aria-label', `${id} value`);
    const unit = document.createElement('span');
    unit.className = 'debug-unit';
    unit.textContent = DEBUG_UNITS[id] || '%';
    wrap.appendChild(num);
    wrap.appendChild(unit);
    slider.insertAdjacentElement('afterend', wrap);
    debugInputs.set(id, num);

    slider.addEventListener('input', (e) => applySliderValue(id, e.target.value, false));
    num.addEventListener('input', (e) => {
      if (e.target.value === '' || e.target.value === '-') return;
      applySliderValue(id, e.target.value, true);
    });
  });

  const chkDebug = document.getElementById('chk-debug-mode');
  if (chkDebug) {
    chkDebug.addEventListener('change', (e) => {
      const on = e.target.checked;
      panel.classList.toggle('debug-mode', on);
      if (on) {
        // Sync all debug inputs to current slider values on open
        debugInputs.forEach((num, id) => {
          const sl = document.getElementById(id);
          if (sl) num.value = sl.value;
        });
      }
    });
  }

  document.getElementById('chk-smooth-hills').addEventListener('change', (e) => {
    engine.params.smoothHills = e.target.checked;
    engine.markAllDirty(false);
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

  // Sound controls (mute toggle in top bar + volume slider in Settings)
  const btnSound = document.getElementById('btn-sound');
  const sliderVolume = document.getElementById('slider-volume');
  const ICON_ON =
    '<path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a9 9 0 0 1 0 14"/>';
  const ICON_OFF =
    '<path d="M11 5 6 9H2v6h4l5 4V5z"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/>';

  function updateSoundUI() {
    btnSound.querySelector('svg').innerHTML = sfx.enabled ? ICON_ON : ICON_OFF;
    btnSound.classList.toggle('active', sfx.enabled);
    btnSound.title = sfx.enabled ? 'Sound effects on (click to mute)' : 'Sound effects muted (click to unmute)';
    sliderVolume.value = Math.round(sfx.volume * 100);
    document.getElementById('val-volume').textContent = `${Math.round(sfx.volume * 100)}%`;
  }

  btnSound.addEventListener('click', () => {
    sfx.unlock();
    sfx.setEnabled(!sfx.enabled);
    updateSoundUI();
    if (sfx.enabled) sfx.place(engine.params.activeStyle, 0.8); // preview current material
  });
  sliderVolume.addEventListener('change', () => sfx.place(engine.params.activeStyle, 0.8));
  updateSoundUI();

  window.addEventListener('resize', resizeCanvas);
  window.addEventListener('terrain-textures-updated', () => {
    engine.patternCache.clear();
    freecam.invalidateTextures();
    requestRender();
  });

  // Initialize on a clean blank infinite canvas
  resizeCanvas();
  engine.clearAll(false);
  engine.undoStack.length = 0;
  syncElementUI('stone');
  resetCamera();
  setTool('brush');
})(window);
