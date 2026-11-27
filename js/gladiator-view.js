/**
 * Gladiator viewer: drag to rotate/tilt, scroll to zoom, animation modes, PNG + 8-way sprite sheet export.
 */
(function (global) {
  'use strict';

  const canvas = document.getElementById('stage');
  const ctx = canvas.getContext('2d');
  const model = new global.GladiatorModel();

  const state = {
    yaw: 0.55,
    pitch: 0.5,
    zoom: 1,
    mode: 'idle',
    spin: true,
    time: 0,
    dragging: false,
    lastX: 0,
    lastY: 0,
    w: window.innerWidth,
    h: window.innerHeight,
    dpr: Math.min(2, window.devicePixelRatio || 1),
  };

  function resize() {
    state.w = window.innerWidth;
    state.h = window.innerHeight;
    state.dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(state.w * state.dpr);
    canvas.height = Math.round(state.h * state.dpr);
    canvas.style.width = state.w + 'px';
    canvas.style.height = state.h + 'px';
  }

  function drawFrame() {
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, state.w, state.h);

    const S = Math.min(state.h / 4.9, state.w / 3.8) * state.zoom;
    const cy = state.h * 0.5 + 1.55 * Math.cos(state.pitch) * S;
    model.render(ctx, state.w * 0.5, cy, S, {
      yaw: state.yaw, pitch: state.pitch, time: state.time, mode: state.mode,
    });
  }

  let last = performance.now();
  function loop(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    state.time += dt;
    if (state.spin && !state.dragging) state.yaw += dt * 0.55;
    drawFrame();
    requestAnimationFrame(loop);
  }

  // ---- interaction ----
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    state.dragging = true;
    state.lastX = e.clientX;
    state.lastY = e.clientY;
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!state.dragging) return;
    state.yaw += (e.clientX - state.lastX) * 0.01;
    state.pitch = Math.max(0.1, Math.min(1.15, state.pitch + (e.clientY - state.lastY) * 0.006));
    state.lastX = e.clientX;
    state.lastY = e.clientY;
  });
  const endDrag = () => { state.dragging = false; canvas.classList.remove('dragging'); };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    state.zoom = Math.max(0.4, Math.min(3, state.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)));
  }, { passive: false });

  function setMode(m) {
    state.mode = m;
    state.time = 0;
    document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
  }
  document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

  const btnSpin = document.getElementById('btn-spin');
  function setSpin(v) {
    state.spin = v;
    btnSpin.classList.toggle('active', v);
  }
  btnSpin.addEventListener('click', () => setSpin(!state.spin));

  window.addEventListener('keydown', (e) => {
    if (e.key === '1') setMode('idle');
    else if (e.key === '2') setMode('walk');
    else if (e.key === '3') setMode('thrust');
    else if (e.key.toLowerCase() === 'r') setSpin(!state.spin);
  });

  // ---- export ----
  function download(canvasEl, name) {
    const a = document.createElement('a');
    a.download = name;
    a.href = canvasEl.toDataURL('image/png');
    a.click();
  }

  function renderSprite(c, size, yaw) {
    const g = c.getContext('2d');
    const S = size / 4.6;
    const cy = size - size * 0.13;
    model.render(g, size / 2, cy, S, {
      yaw, pitch: state.pitch, time: state.time, mode: state.mode, shadow: false,
    });
  }

  document.getElementById('btn-png').addEventListener('click', () => {
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    renderSprite(c, 512, state.yaw);
    download(c, `gladiator-${state.mode}.png`);
  });

  document.getElementById('btn-sheet').addEventListener('click', () => {
    const size = 256;
    const sheet = document.createElement('canvas');
    sheet.width = size * 4;
    sheet.height = size * 2;
    const g = sheet.getContext('2d');
    for (let k = 0; k < 8; k++) {
      const tile = document.createElement('canvas');
      tile.width = tile.height = size;
      renderSprite(tile, size, (k / 8) * Math.PI * 2);
      g.drawImage(tile, (k % 4) * size, Math.floor(k / 4) * size);
    }
    download(sheet, `gladiator-${state.mode}-8way.png`);
  });

  window.addEventListener('resize', resize);
  resize();
  requestAnimationFrame(loop);
})(window);
