// NDI sender host: runs in its OWN process (Electron utilityProcess), so a failure inside the
// native NDI library can never take the Scripture Studio app down. The app restarts this
// process by itself if it ever stops.
'use strict';
const path = require('path');
const { Worker } = require('worker_threads');
const { C, createShared, publish } = require('./frames');

const port = process.parentPort;
let worker = null, shared = null;
const send = m => { try { port.postMessage(m); } catch { /* parent gone */ } };

function stopWorker() {
  if (shared) { Atomics.store(shared.ctrl, C.RUN, 0); Atomics.add(shared.ctrl, C.WAKE, 1); Atomics.notify(shared.ctrl, C.WAKE); }
  const wk = worker; worker = null; shared = null;
  if (wk) { const t = setTimeout(() => wk.terminate().catch(() => {}), 1500); wk.once('exit', () => clearTimeout(t)); }
}

port.on('message', e => {
  const m = e.data || {};
  if (m.type === 'start') {
    stopWorker();
    shared = createShared(m.w, m.h);
    const { ctrl } = shared;
    ctrl[C.RUN] = 1; ctrl[C.FPS_N] = m.fpsN; ctrl[C.FPS_D] = m.fpsD; ctrl[C.OPAQUE] = m.opaque ? 1 : 0;
    worker = new Worker(path.join(__dirname, 'sender-worker.js'), { workerData: { ctrl, frames: shared.frames, name: m.name, groups: m.groups || '', libModule: m.libModule, libOptions: m.libOptions } });
    worker.on('message', x => send(x));
    worker.on('error', err => send({ type: 'error', code: 'WORKER', message: err.message }));
    worker.on('exit', () => send({ type: 'worker-exit' }));
  } else if (m.type === 'frame') {
    if (shared && m.bmp) publish(shared.ctrl, shared.frames, m.bmp instanceof Uint8Array ? m.bmp : new Uint8Array(m.bmp));
    send({ type: 'ack' });
  } else if (m.type === 'stop') {
    stopWorker();
    send({ type: 'stopped' });
  }
});
process.on('uncaughtException', err => send({ type: 'error', code: 'HOST', message: err.message }));
send({ type: 'host-ready' });
