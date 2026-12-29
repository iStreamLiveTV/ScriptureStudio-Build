// Fake NDI runtime used by tests (records what would be sent).
'use strict';
exports.load = (o) => {
  const rec = new Int32Array(o.rec || new SharedArrayBuffer(64));
  if (o.conns) rec[9] = o.conns; // [0]=sends [1..4]=first BGRA of last frame [5]=w [6]=h [7]=fpsN [8]=opaque [9]=conns [10]=program
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  return {
    path: '/fake/libndi', version: 'fake 6.0',
    allocFrame: n => { const v = new Uint8Array(n); return { ptr: v, view: v }; },
    freeFrame() {},
    createSender: name => ({ name }),
    destroySender() {},
    sourceName: s => 'TESTHOST (' + s.name + ')',
    sendVideo(s, fr, w, h, n, d, opaque) {
      rec[1] = fr.view[0]; rec[2] = fr.view[1]; rec[3] = fr.view[2]; rec[4] = fr.view[3];
      rec[5] = w; rec[6] = h; rec[7] = n; rec[8] = opaque ? 1 : 0;
      Atomics.add(rec, 0, 1);
      Atomics.wait(sleep, 0, 0, Math.max(1, 1000 * d / n));
    },
    connections: () => Atomics.load(rec, 9),
    tally: () => ({ program: Atomics.load(rec, 10) === 1, preview: false }),
  };
};
