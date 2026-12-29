// Shared-memory frame exchange between the renderer side (main thread) and the NDI sender worker.
// Three slots; a slot is claimed with compare-and-swap so the two sides never touch the same pixels.
'use strict';

const C = {
  RUN: 0,      // 1 while the worker should keep running
  LATEST: 1,   // index of the newest complete slot (-1 = none yet)
  SEQ: 2,      // bumps every time a new frame is published
  WAKE: 3,     // futex word to wake the worker early
  OWNER: 4,    // OWNER+0..2: 0 free · 1 main writing · 2 worker reading
  W: 8, H: 9, FPS_N: 10, FPS_D: 11, OPAQUE: 12,
  SIZE: 16,
};
const SLOTS = 3;

function createShared(w, h) {
  const ctrl = new Int32Array(new SharedArrayBuffer(C.SIZE * 4));
  const frames = new SharedArrayBuffer(SLOTS * w * h * 4);
  ctrl[C.LATEST] = -1;
  ctrl[C.W] = w; ctrl[C.H] = h;
  return { ctrl, frames };
}

/** Main side: copy a BGRA bitmap into a free slot and publish it. Returns false if busy. */
function publish(ctrl, frames, bitmap) {
  const w = ctrl[C.W], h = ctrl[C.H], bytes = w * h * 4;
  if (bitmap.length < bytes) return false;
  const latest = Atomics.load(ctrl, C.LATEST);
  for (let s = 0; s < SLOTS; s++) {
    if (s === latest) continue;
    if (Atomics.compareExchange(ctrl, C.OWNER + s, 0, 1) !== 0) continue;
    new Uint8Array(frames, s * bytes, bytes).set(bitmap.subarray ? bitmap.subarray(0, bytes) : bitmap);
    Atomics.store(ctrl, C.OWNER + s, 0);
    Atomics.store(ctrl, C.LATEST, s);
    Atomics.add(ctrl, C.SEQ, 1);
    Atomics.add(ctrl, C.WAKE, 1);
    Atomics.notify(ctrl, C.WAKE);
    return true;
  }
  return false;
}

/** Worker side: copy the newest slot into dst. Returns the seq copied, or -1 if nothing new/available. */
function take(ctrl, frames, dst, lastSeq) {
  const seq = Atomics.load(ctrl, C.SEQ);
  if (seq === lastSeq) return -1;
  const s = Atomics.load(ctrl, C.LATEST);
  if (s < 0) return -1;
  if (Atomics.compareExchange(ctrl, C.OWNER + s, 0, 2) !== 0) return -1;
  const bytes = ctrl[C.W] * ctrl[C.H] * 4;
  dst.set(new Uint8Array(frames, s * bytes, bytes));
  Atomics.store(ctrl, C.OWNER + s, 0);
  return seq;
}

/** Chromium gives premultiplied BGRA; NDI wants straight (not premultiplied) alpha. */
function unpremultiply(px) {
  const n = px.length;
  for (let i = 0; i < n; i += 4) {
    const a = px[i + 3];
    if (a === 255 || a === 0) continue;
    const k = 255 / a;
    let v;
    v = px[i] * k + 0.5; px[i] = v > 255 ? 255 : v;
    v = px[i + 1] * k + 0.5; px[i + 1] = v > 255 ? 255 : v;
    v = px[i + 2] * k + 0.5; px[i + 2] = v > 255 ? 255 : v;
  }
}

module.exports = { C, SLOTS, createShared, publish, take, unpremultiply };
