/**
 * Procedural Sound Effects (Web Audio API) — zero audio files, works offline & on GitHub Pages.
 * Each terrain material has its own placement "voice":
 *   ice      -> bright crystalline tinkle + glassy crack
 *   mesa     -> soft dry clay/sand thud
 *   moss     -> gentle leafy rustle + muffled pat
 *   matte    -> dull rubbery thump
 *   stone    -> hard clack + knock
 *   glacier  -> deep icy crack with ringing shards
 *   basalt   -> heavy low boom + gravel rumble
 * Plus carve crumble, smooth swish, pick-up/drop ticks, undo/redo ticks, clear whoosh.
 */
(function (global) {
  'use strict';

  class SoundFX {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.noiseBuf = null;
      this.enabled = true;
      this.volume = 0.6;
      try {
        const saved = JSON.parse(localStorage.getItem('terrain-sound') || 'null');
        if (saved) {
          this.enabled = saved.enabled !== false;
          if (typeof saved.volume === 'number') this.volume = saved.volume;
        }
      } catch (e) { /* ignore */ }
      this.lastTime = {};
    }

    _save() {
      try {
        localStorage.setItem('terrain-sound', JSON.stringify({ enabled: this.enabled, volume: this.volume }));
      } catch (e) { /* ignore */ }
    }

    setEnabled(v) { this.enabled = !!v; this._save(); }
    setVolume(v) {
      this.volume = Math.max(0, Math.min(10, v));
      if (this.master) this.master.gain.value = this.volume;
      this._save();
    }

    /** Must be called from a user gesture (pointerdown/keydown) to unlock audio */
    unlock() {
      if (!this.ctx) {
        const AC = global.AudioContext || global.webkitAudioContext;
        if (!AC) return false;
        this.ctx = new AC();
        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.ratio.value = 6;
        this.master = this.ctx.createGain();
        this.master.gain.value = this.volume;
        this.master.connect(comp);
        comp.connect(this.ctx.destination);

        // 1.5s of shared white noise
        const len = Math.floor(this.ctx.sampleRate * 1.5);
        this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const d = this.noiseBuf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return true;
    }

    _ready() {
      return this.enabled && this.ctx && this.ctx.state === 'running';
    }

    /** Throttle helper so continuous strokes don't spam sounds */
    _throttle(key, ms) {
      const now = performance.now();
      if (now - (this.lastTime[key] || 0) < ms) return false;
      this.lastTime[key] = now;
      return true;
    }

    // --- primitive builders -------------------------------------------------
    _noise(t, dur, { type = 'bandpass', freq = 1000, q = 1, gain = 0.5, attack = 0.002, freqEnd = null, pitch = 1 } = {}) {
      const c = this.ctx;
      const src = c.createBufferSource();
      src.buffer = this.noiseBuf;
      src.playbackRate.value = pitch;
      const f = c.createBiquadFilter();
      f.type = type;
      f.frequency.setValueAtTime(freq * pitch, t);
      if (freqEnd) f.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd * pitch), t + dur);
      f.Q.value = q;
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f); f.connect(g); g.connect(this.master);
      src.start(t, Math.random() * 0.8, dur + 0.05);
    }

    _tone(t, dur, { type = 'sine', freq = 440, freqEnd = null, gain = 0.4, attack = 0.002, pitch = 1 } = {}) {
      const c = this.ctx;
      const o = c.createOscillator();
      o.type = type;
      o.frequency.setValueAtTime(freq * pitch, t);
      if (freqEnd) o.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd * pitch), t + dur);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(this.master);
      o.start(t);
      o.stop(t + dur + 0.05);
    }

    // --- material placement voices ------------------------------------------
    /** strength 0..1 scales loudness (bigger brush / final settle) */
    place(style, strength = 1) {
      if (!this._ready()) return;
      const t = this.ctx.currentTime + 0.005;
      const s = 0.45 + 0.55 * Math.max(0, Math.min(1, strength));
      const p = 0.92 + Math.random() * 0.16; // pitch jitter so repeats never sound identical

      switch (style) {
        case 'ice':
          // crystalline tinkle: three inharmonic sine pings + tiny glassy crack
          this._tone(t, 0.32, { freq: 2350, gain: 0.16 * s, pitch: p });
          this._tone(t + 0.012, 0.26, { freq: 3520, gain: 0.12 * s, pitch: p });
          this._tone(t + 0.026, 0.2, { freq: 4720, gain: 0.08 * s, pitch: p });
          this._noise(t, 0.06, { type: 'highpass', freq: 5200, gain: 0.22 * s, pitch: p });
          break;
        case 'mesa':
          // dry clay/sand thud
          this._tone(t, 0.16, { freq: 150, freqEnd: 72, gain: 0.5 * s, pitch: p });
          this._noise(t, 0.12, { type: 'lowpass', freq: 900, freqEnd: 300, gain: 0.42 * s, pitch: p });
          break;
        case 'moss':
          // leafy rustle + muffled pat
          this._noise(t, 0.2, { type: 'bandpass', freq: 3200, freqEnd: 1800, q: 0.9, gain: 0.3 * s, attack: 0.03, pitch: p });
          this._tone(t, 0.1, { freq: 130, freqEnd: 82, gain: 0.26 * s, pitch: p });
          break;
        case 'dirt':
          // earthy soft soil thud + gritty crumble
          this._tone(t, 0.14, { freq: 135, freqEnd: 65, gain: 0.42 * s, pitch: p });
          this._noise(t, 0.14, { type: 'bandpass', freq: 1100, freqEnd: 420, q: 0.9, gain: 0.36 * s, pitch: p });
          break;
        case 'cookie':
          // crisp baked cookie crunch + warm snap
          this._noise(t, 0.075, { type: 'bandpass', freq: 2600, freqEnd: 1400, q: 1.4, gain: 0.48 * s, pitch: p });
          this._noise(t + 0.025, 0.06, { type: 'highpass', freq: 3400, gain: 0.26 * s, pitch: p * 1.08 });
          this._tone(t, 0.09, { freq: 240, freqEnd: 115, gain: 0.24 * s, pitch: p });
          break;
        case 'matte':
          // dull rubbery thump
          this._tone(t, 0.14, { freq: 190, freqEnd: 82, gain: 0.52 * s, pitch: p });
          this._noise(t, 0.05, { type: 'lowpass', freq: 700, gain: 0.2 * s, pitch: p });
          break;
        case 'stone':
          // hard clack + hollow knock
          this._noise(t, 0.045, { type: 'bandpass', freq: 2100, q: 1.6, gain: 0.55 * s, pitch: p });
          this._tone(t, 0.13, { freq: 260, freqEnd: 120, gain: 0.46 * s, pitch: p });
          this._tone(t + 0.004, 0.07, { type: 'triangle', freq: 920, freqEnd: 520, gain: 0.14 * s, pitch: p });
          break;
        case 'glacier':
          // deep icy crack with ringing shards
          this._noise(t, 0.12, { type: 'highpass', freq: 3200, freqEnd: 1500, gain: 0.36 * s, pitch: p });
          this._tone(t + 0.01, 0.36, { freq: 1480, gain: 0.12 * s, pitch: p });
          this._tone(t + 0.02, 0.3, { freq: 2210, gain: 0.09 * s, pitch: p });
          this._tone(t, 0.18, { freq: 210, freqEnd: 100, gain: 0.3 * s, pitch: p });
          break;
        case 'basalt':
          // heavy boom + gravel rumble
          this._tone(t, 0.42, { freq: 96, freqEnd: 34, gain: 0.78 * s, pitch: p });
          this._noise(t, 0.34, { type: 'lowpass', freq: 520, freqEnd: 140, gain: 0.55 * s, pitch: p });
          this._noise(t + 0.02, 0.16, { type: 'bandpass', freq: 1500, q: 1.1, gain: 0.2 * s, pitch: p });
          break;
        default:
          this._tone(t, 0.12, { freq: 220, freqEnd: 110, gain: 0.4 * s, pitch: p });
      }
    }

    /** Soft scraping while dragging a brush stroke (throttled & quieter) */
    scrape(style) {
      if (!this._ready() || !this._throttle('scrape', 95)) return;
      const t = this.ctx.currentTime + 0.003;
      const p = 0.9 + Math.random() * 0.25;
      const cfg = {
        ice:     { type: 'highpass', freq: 5000, gain: 0.07 },
        mesa:    { type: 'lowpass',  freq: 1200, gain: 0.14 },
        moss:    { type: 'bandpass', freq: 3000, gain: 0.1, q: 0.8 },
        dirt:    { type: 'lowpass',  freq: 1050, gain: 0.14 },
        cookie:  { type: 'bandpass', freq: 2400, gain: 0.13, q: 1.3 },
        matte:   { type: 'lowpass',  freq: 800,  gain: 0.12 },
        stone:   { type: 'bandpass', freq: 1700, gain: 0.12, q: 1.2 },
        glacier: { type: 'highpass', freq: 3600, gain: 0.08 },
        basalt:  { type: 'lowpass',  freq: 650,  gain: 0.2 },
      }[style] || { type: 'bandpass', freq: 1500, gain: 0.1 };
      this._noise(t, 0.09, { ...cfg, attack: 0.012, pitch: p });
    }

    carve(first = false) {
      if (!this._ready()) return;
      if (!first && !this._throttle('carve', 85)) return;
      const t = this.ctx.currentTime + 0.003;
      const p = 0.9 + Math.random() * 0.2;
      this._noise(t, first ? 0.2 : 0.1, { type: 'bandpass', freq: 900, freqEnd: 400, q: 0.8, gain: first ? 0.34 : 0.2, pitch: p });
      this._noise(t, 0.06, { type: 'highpass', freq: 3800, gain: 0.1, pitch: p });
    }

    smooth() {
      if (!this._ready() || !this._throttle('smooth', 110)) return;
      const t = this.ctx.currentTime + 0.003;
      this._noise(t, 0.14, { type: 'bandpass', freq: 900, freqEnd: 2400, q: 0.7, gain: 0.1, attack: 0.05, pitch: 0.95 + Math.random() * 0.15 });
    }

    /** Crisp bronze clink + soft hop when spawning a Gladiator Bean */
    spawn() {
      if (!this._ready() || !this._throttle('spawn', 55)) return;
      const t = this.ctx.currentTime + 0.003;
      const p = 0.92 + Math.random() * 0.18;
      this._tone(t, 0.11, { type: 'sine', freq: 320, freqEnd: 560, gain: 0.24, pitch: p });
      this._tone(t + 0.015, 0.18, { type: 'triangle', freq: 1180, freqEnd: 880, gain: 0.14, pitch: p });
    }

    pickup() {
      if (!this._ready()) return;
      const t = this.ctx.currentTime + 0.003;
      this._tone(t, 0.07, { type: 'triangle', freq: 420, freqEnd: 640, gain: 0.16 });
    }

    tick() {
      if (!this._ready() || !this._throttle('tick', 40)) return;
      const t = this.ctx.currentTime + 0.003;
      this._tone(t, 0.05, { type: 'triangle', freq: 760, freqEnd: 500, gain: 0.14 });
    }

    whoosh() {
      if (!this._ready()) return;
      const t = this.ctx.currentTime + 0.003;
      this._noise(t, 0.36, { type: 'bandpass', freq: 500, freqEnd: 2800, q: 0.6, gain: 0.3, attack: 0.1 });
    }
  }

  global.SoundFX = SoundFX;
})(window);
