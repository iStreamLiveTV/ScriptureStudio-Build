// NDI sender thread. One worker per NDI source.
// Runs a paced loop (NDI clock_video) so receivers get a steady frame rate even when the
// page is still, and does the pixel conversion + compression off the main thread.
'use strict';
const { parentPort, workerData } = require('worker_threads');
const { C, take, unpremultiply } = require('./frames');

const { ctrl, frames, name, groups, libModule, libOptions } = workerData;
const post = m => { try { parentPort.postMessage(m); } catch { /* closing */ } };

let ndi, sender, frame;
try {
  ndi = require(libModule || './lib').load(libOptions || {});
  sender = ndi.createSender(name, groups);
  frame = ndi.allocFrame(ctrl[C.W] * ctrl[C.H] * 4);
  post({ type: 'ready', sourceName: ndi.sourceName(sender) || name, libPath: ndi.path, version: ndi.version });
} catch (e) {
  post({ type: 'error', code: e.code || 'ERR', message: e.message });
  process.exit(0);
}

const w = ctrl[C.W], h = ctrl[C.H];
let lastSeq = -1, have = false, conns = 0, sent = 0, lastStat = 0, lastFpsAt = Date.now();
let tally = { program: false, preview: false };

while (Atomics.load(ctrl, C.RUN) === 1) {
  const now = Date.now();
  if (now - lastStat >= 500) {
    lastStat = now;
    conns = ndi.connections(sender);
    tally = ndi.tally(sender);
    const dt = (now - lastFpsAt) / 1000;
    post({ type: 'stats', connections: conns, tally, fps: dt > 0 ? Math.round(sent / dt) : 0 });
    sent = 0; lastFpsAt = now;
  }

  // Newest picture from the renderer (if any).
  const s = take(ctrl, frames, frame.view, lastSeq);
  if (s >= 0) {
    lastSeq = s; have = true;
    if (Atomics.load(ctrl, C.OPAQUE) !== 1) unpremultiply(frame.view);
  }

  if (!have || conns === 0) {
    // Nobody watching (the source is still listed on the network): sleep, wake on new frame.
    Atomics.wait(ctrl, C.WAKE, Atomics.load(ctrl, C.WAKE), conns === 0 ? 250 : 20);
    continue;
  }

  // clock_video=true: this call waits as needed to keep the exact frame rate.
  ndi.sendVideo(sender, frame, w, h, Atomics.load(ctrl, C.FPS_N), Atomics.load(ctrl, C.FPS_D), Atomics.load(ctrl, C.OPAQUE) === 1);
  sent++;
}

try { ndi.destroySender(sender); ndi.freeFrame(frame); } catch { /* ignore */ }
post({ type: 'stopped' });
