// One NDI output = an offscreen browser rendering the display page + a sender worker.
'use strict';
const path = require('path');
const { Worker } = require('worker_threads');
const { EventEmitter } = require('events');
const { C, createShared, publish } = require('./frames');

const RES = { '720p': [1280, 720], '1080p': [1920, 1080], '1440p': [2560, 1440], '4k': [3840, 2160] };
const FPS = { '25': [25, 1], '29.97': [30000, 1001], '30': [30, 1], '50': [50, 1], '59.94': [60000, 1001], '60': [60, 1] };

function unpacked(p) { return p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'); }

class NdiOutput extends EventEmitter {
  /**
   * @param {object} o
   * @param {object} o.settings  {id, name, res, fps, bg, mode}
   * @param {string} o.groups    NDI groups (comma separated) or ''
   * @param {Function} o.displayUrl  (settings) => url of the page to render
   * @param {Function} [o.createWindow] (w, h, fps, url, onPaint) => {close(), setSize(w,h), getSize()}   (Electron offscreen)
   * @param {string} [o.libModule]  NDI binding module (tests)
   * @param {Function} [o.forkHost] () => Electron UtilityProcess running sender-host.js (keeps NDI in its own process)
   */
  constructor(o) {
    super();
    this.o = o;
    this.s = Object.assign({}, o.settings);
    this.status = { id: this.s.id, running: false, sourceName: '', connections: 0, tally: { program: false, preview: false }, fps: 0, error: '' };
    this.worker = null; this.win = null; this.shared = null; this._fixTries = 0;
    this.host = null; this._inflight = false; this._pending = null; this._last = null; this._restarts = []; this._stopping = false;
  }

  get size() { return RES[this.s.res] || RES['1080p']; }
  get opaque() { return this.s.bg && this.s.bg !== 'transparent'; }

  start() {
    if (this.worker || this.host) return;
    this._stopping = false;
    const [w, h] = this.size;
    const [n, d] = FPS[this.s.fps] || FPS['30'];
    if (this.o.forkHost) return this._startIsolated(w, h, n, d);
    this.shared = createShared(w, h);
    const { ctrl } = this.shared;
    ctrl[C.RUN] = 1; ctrl[C.FPS_N] = n; ctrl[C.FPS_D] = d; ctrl[C.OPAQUE] = this.opaque ? 1 : 0;

    this.worker = new Worker(unpacked(path.join(__dirname, 'sender-worker.js')), {
      workerData: { ctrl, frames: this.shared.frames, name: this.s.name, groups: this.o.groups || '', libModule: this.o.libModule ? unpacked(this.o.libModule) : undefined, libOptions: this.o.libOptions },
    });
    this.worker.on('message', m => this._onMessage(m));
    this.worker.on('error', e => { this.status.error = e.message; this.status.running = false; this.emit('status', this.status); });
    this.worker.on('exit', () => { this.worker = null; this.status.running = false; this.emit('status', this.status); });

    if (this.o.createWindow) {
      const fpsRound = Math.min(60, Math.round(n / d));
      this.win = this.o.createWindow(w, h, fpsRound, this.o.displayUrl(this.s), img => this.onPaint(img));
    }
    this.status = Object.assign(this.status, { running: true, error: '', resolution: `${w}×${h}`, fpsTarget: this.s.fps });
  }

  // ── NDI in its own process ──────────────────────────────────────────────────────────
  _startIsolated(w, h, n, d) {
    this._spawnHost(w, h, n, d);
    if (this.o.createWindow && !this.win) {
      const fpsRound = Math.min(60, Math.round(n / d));
      this.win = this.o.createWindow(w, h, fpsRound, this.o.displayUrl(this.s), img => this.onPaint(img));
    }
    this.status = Object.assign(this.status, { running: true, error: '', resolution: `${w}×${h}`, fpsTarget: this.s.fps });
  }

  _spawnHost(w, h, n, d) {
    let host;
    try { host = this.o.forkHost(); } catch (e) { this.status.error = 'NDI could not start: ' + e.message; this.status.running = false; this.emit('status', this.status); return; }
    this.host = host; this._inflight = false;
    host.on('message', m => {
      if (m && m.type === 'ack') { this._inflight = false; if (this._pending) { const b = this._pending; this._pending = null; this._post(b); } return; }
      if (m && m.type === 'host-ready') return;
      if (m && m.type === 'worker-exit') return;
      this._onMessage(m || {});
    });
    host.on('exit', code => {
      if (this.host !== host) return;
      this.host = null;
      if (this._stopping) return;
      // Unexpected stop: restart by itself (at most 5 times a minute), keep the window and the last picture.
      const now = Date.now();
      this._restarts = this._restarts.filter(t => now - t < 60000); this._restarts.push(now);
      if (this._restarts.length > 5) {
        this.status.running = false; this.status.connections = 0;
        this.status.error = 'NDI stopped several times. Turn this output off and on again, or restart the app.';
        this.emit('status', this.status); return;
      }
      this.status.error = 'NDI restarted after a problem (' + code + ')'; this.status.connections = 0; this.emit('status', this.status);
      setTimeout(() => { if (!this._stopping && !this.host) { this._spawnHost(w, h, n, d); if (this._last) this._post(this._last); } }, 1500);
    });
    host.postMessage({ type: 'start', w, h, fpsN: n, fpsD: d, opaque: this.opaque, name: this.s.name, groups: this.o.groups || '',
      libModule: this.o.libModule ? unpacked(this.o.libModule) : undefined, libOptions: this.o.libOptions });
  }

  _post(bmp) {
    if (!this.host) return;
    if (this._inflight) { this._pending = bmp; return; }   // never queue up frames: only the newest one waits
    this._inflight = true;
    try { this.host.postMessage({ type: 'frame', bmp }); } catch { this._inflight = false; }
  }

  /** img: Electron NativeImage (or test object with getSize() + getBitmap()/toBitmap()) */
  onPaint(img) {
    if (!this.shared && !this.host && !this.o.forkHost) return;
    if (this._stopping) return;
    const [w, h] = this.size;
    const sz = img.getSize();
    if (sz.width !== w || sz.height !== h) {
      // HiDPI screens render offscreen pages at 2×: shrink the window once so pixels match exactly.
      if (this.win && this._fixTries < 3 && sz.width > 0) {
        this._fixTries++;
        const cur = this.win.getSize();
        this.win.setSize(Math.round(cur[0] * w / sz.width), Math.round(cur[1] * h / sz.height));
        return;
      }
      img = img.resize({ width: w, height: h, quality: 'good' });
    }
    const bmp = typeof img.getBitmap === 'function' ? img.getBitmap() : img.toBitmap();
    if (this.host || this.o.forkHost) { const copy = new Uint8Array(bmp.buffer ? bmp.buffer.slice(bmp.byteOffset, bmp.byteOffset + w * h * 4) : bmp); this._last = copy; this._post(copy); return; }
    publish(this.shared.ctrl, this.shared.frames, bmp);
  }

  _onMessage(m) {
    if (m.type === 'ready') { this.status.sourceName = m.sourceName; this.status.libPath = m.libPath; this.status.ndiVersion = m.version; }
    else if (m.type === 'stats') { this.status.connections = m.connections; this.status.tally = m.tally; this.status.fps = m.fps; }
    else if (m.type === 'error') { this.status.error = m.message; this.status.errorCode = m.code; this.status.running = false; }
    this.emit('status', this.status);
  }

  async stop() {
    this._stopping = true;
    if (this.host) {
      const host = this.host; this.host = null;
      await new Promise(r => { const t = setTimeout(() => { try { host.kill(); } catch { /* gone */ } r(); }, 1500); host.once('exit', () => { clearTimeout(t); r(); }); try { host.postMessage({ type: 'stop' }); setTimeout(() => { try { host.kill(); } catch { /* gone */ } }, 400); } catch { r(); } });
      this._pending = null; this._last = null; this._inflight = false;
    }
    if (this.win) { try { this.win.close(); } catch { /* gone */ } this.win = null; }
    if (this.shared) { Atomics.store(this.shared.ctrl, C.RUN, 0); Atomics.add(this.shared.ctrl, C.WAKE, 1); Atomics.notify(this.shared.ctrl, C.WAKE); }
    const wk = this.worker;
    if (wk) await new Promise(r => { const t = setTimeout(() => { wk.terminate().finally(r); }, 1500); wk.once('exit', () => { clearTimeout(t); r(); }); });
    this.worker = null; this.shared = null; this._fixTries = 0;
    this.status.running = false; this.status.connections = 0; this.status.fps = 0;
  }

  async update(settings, groups) {
    this.s = Object.assign({}, this.s, settings);
    if (groups !== undefined) this.o.groups = groups;
    await this.stop();
    this.status.sourceName = '';
    if (this.s.enabled !== false) this.start();
  }
}

module.exports = { NdiOutput, RES, FPS };
