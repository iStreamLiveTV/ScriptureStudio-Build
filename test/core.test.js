'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const { Bridge } = require('../src/bridge');
const { License, normalizeKey, maskKey } = require('../src/license');
const { createShared, publish, take, unpremultiply, C } = require('../src/ndi/frames');
const { NdiOutput } = require('../src/ndi/output');
const netinfo = require('../src/netinfo');
const { Settings, cleanName } = require('../src/settings');
const lib = require('../src/ndi/lib');
const { createNotifier } = require('../src/notify');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sspro-'));
const req = (port, method, p, body, host = '127.0.0.1') => new Promise((res, rej) => {
  const r = http.request({ host, port, method, path: p, headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {} }, x => {
    let d = ''; x.on('data', c => d += c); x.on('end', () => res({ status: x.statusCode, headers: x.headers, body: d }));
  });
  r.on('error', rej); if (body) r.write(body); r.end();
});

test('bridge: state relay, status, static files, safety', async () => {
  const root = path.join(__dirname, '..', 'web');
  const b = new Bridge({ webRoot: root, firstPort: 39771, lastPort: 39790 });
  const port = await b.start();
  try {
    let r = await req(port, 'GET', '/api/state?since=0&who=ndi');
    assert.strictEqual(r.status, 204);
    r = await req(port, 'POST', '/api/state', '{"type":"STATE","seq":1,"visible":true}');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(JSON.parse(r.body).seq, 1);
    r = await req(port, 'GET', '/api/state?since=0&who=ndi');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.headers['x-seq'], '1'); assert.match(r.body, /STATE/);
    r = await req(port, 'GET', '/api/state?since=1&who=ndi');
    assert.strictEqual(r.status, 204);
    r = await req(port, 'GET', '/api/status');
    const st = JSON.parse(r.body); assert.ok(st.ok && st.pro && st.port === port && 'ndi' in st.seen);
    r = await req(port, 'GET', '/display');
    assert.strictEqual(r.status, 200); assert.match(r.headers['content-type'], /html/);
    r = await req(port, 'GET', '/');
    assert.strictEqual(r.status, 200);
    r = await req(port, 'GET', '/../src/license.js');
    assert.strictEqual(r.status, 404);
    r = await req(port, 'GET', '/%2e%2e/package.json');
    assert.strictEqual(r.status, 404);
    // localhost over IPv6 also works
    try { r = await req(port, 'GET', '/api/status', null, '::1'); assert.strictEqual(r.status, 200); } catch (e) { if (!['EADDRNOTAVAIL', 'ECONNREFUSED', 'EAFNOSUPPORT'].includes(e.code)) throw e; }
    // second bridge takes the next port
    const b2 = new Bridge({ webRoot: root, firstPort: port, lastPort: port + 5 });
    const p2 = await b2.start(); assert.ok(p2 > port); await b2.stop();
  } finally { await b.stop(); }
});

function mockFetch(responses) {
  const calls = [];
  const f = async (url, opt) => {
    calls.push(Object.fromEntries(new URLSearchParams(opt.body)));
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return { status: r.status || 200, ok: (r.status || 200) < 400, json: async () => r.body };
  };
  f.calls = calls; return f;
}
const cfg = { gumroad: { productId: 'PROD123', verifyUrl: 'https://x', buyUrl: 'https://b' }, license: { maxActivations: 5, recheckDays: 7, offlineGraceDays: 30 }, support: { phone: '000' } };
const ok = (uses = 1, extra = {}) => ({ body: { success: true, uses, purchase: Object.assign({ email: 'pastor@church.org', refunded: false, chargebacked: false, disputed: false }, extra) } });

test('license: activation, storage, recheck, grace, revoke', async () => {
  const dir = tmp(); let now = 1_000_000_000_000;
  const f = mockFetch([ok(1), ok(1), new Error('offline'), new Error('offline'), ok(2, { refunded: true })]);
  const L = new License({ dir, config: cfg, fetch: f, now: () => now, machine: 'M1' });
  assert.strictEqual((await L.check()).state, 'needs-activation');
  const a = await L.activate(' abcd1234-efgh5678 ');
  assert.ok(a.ok, a.reason); assert.strictEqual(a.license.email, 'pastor@church.org');
  assert.deepStrictEqual(f.calls[0], { product_id: 'PROD123', license_key: 'ABCD1234-EFGH5678', increment_uses_count: 'true' });
  assert.strictEqual((await L.check()).state, 'active'); assert.strictEqual(f.calls.length, 1); // no network within 7 days
  now += 8 * 864e5;
  assert.strictEqual((await L.check()).state, 'active'); assert.strictEqual(f.calls[1].increment_uses_count, 'false');
  now += 8 * 864e5; // offline but within grace
  const g = await L.check(); assert.strictEqual(g.state, 'active'); assert.ok(g.warning);
  now += 40 * 864e5; // offline beyond grace
  assert.strictEqual((await L.check()).state, 'offline-expired');
  const r = await L.check(); // refunded → locked and cleared
  assert.strictEqual(r.state, 'needs-activation'); assert.match(r.reason, /refunded/);
  assert.strictEqual(L.load(), null);
});

test('license: rejects bad keys, too many activations, tampering, other machine', async () => {
  const dir = tmp();
  let L = new License({ dir, config: cfg, fetch: mockFetch([{ status: 404, body: { success: false, message: 'That license does not exist for the provided product.' } }]), machine: 'M1' });
  let r = await L.activate('ZZZZZZZZ-ZZZZ'); assert.ok(!r.ok); assert.match(r.reason, /does not exist/);
  L = new License({ dir, config: cfg, fetch: mockFetch([ok(6)]), machine: 'M1' });
  r = await L.activate('ABCDEFGH-1234'); assert.ok(!r.ok && r.blocked); assert.match(r.reason, /already activated on 5 computers/);
  L = new License({ dir, config: cfg, fetch: mockFetch([ok(2)]), machine: 'M1' });
  r = await L.activate('ABCDEFGH-1234'); assert.ok(r.ok);
  assert.ok(L.load());
  const other = new License({ dir, config: cfg, fetch: mockFetch([]), machine: 'M2' });
  assert.strictEqual(other.load(), null, 'copied license must not work on another computer');
  const d = JSON.parse(fs.readFileSync(path.join(dir, 'license.json'))); d.lastOk += 1e12; fs.writeFileSync(path.join(dir, 'license.json'), JSON.stringify(d));
  assert.strictEqual(L.load(), null, 'edited license file must be rejected');
  r = await new License({ dir, config: cfg, fetch: mockFetch([new Error('x')]), machine: 'M1' }).activate('ABCDEFGH-1234');
  assert.ok(!r.ok && r.network);
  const noId = new License({ dir, config: { ...cfg, gumroad: { ...cfg.gumroad, productId: 'REPLACE_WITH_YOUR_GUMROAD_PRODUCT_ID' } }, fetch: mockFetch([]), machine: 'M1' });
  assert.match((await noId.activate('ABCDEFGH-1234')).reason, /product ID/);
  assert.strictEqual(normalizeKey(' ab cd '), 'ABCD'); assert.strictEqual(maskKey('ABCDEFGH-IJKLMNOP'), 'ABCD…MNOP');
});

test('frames: triple buffer + straight alpha', () => {
  const { ctrl, frames } = createShared(4, 2);
  const dst = new Uint8Array(4 * 2 * 4);
  assert.strictEqual(take(ctrl, frames, dst, -1), -1);
  const bmp = new Uint8Array(32).fill(7);
  assert.ok(publish(ctrl, frames, bmp));
  const s1 = take(ctrl, frames, dst, -1); assert.ok(s1 >= 0); assert.strictEqual(dst[5], 7);
  assert.strictEqual(take(ctrl, frames, dst, s1), -1, 'same frame not taken twice');
  // main never writes into the slot the worker is reading
  Atomics.store(ctrl, C.OWNER + 1, 2); Atomics.store(ctrl, C.OWNER + 2, 2);
  assert.ok(!publish(ctrl, frames, bmp.fill(9)) || ctrl[C.LATEST] === 0);
  Atomics.store(ctrl, C.OWNER + 1, 0); Atomics.store(ctrl, C.OWNER + 2, 0);
  const px = new Uint8Array([64, 32, 16, 128, 10, 20, 30, 255, 0, 0, 0, 0, 255, 255, 255, 1]);
  unpremultiply(px);
  assert.deepStrictEqual([...px], [128, 64, 32, 128, 10, 20, 30, 255, 0, 0, 0, 0, 255, 255, 255, 1]);
});

test('NDI output: renderer frames reach the sender, paced, with tally', async () => {
  const rec = new Int32Array(new SharedArrayBuffer(64));
  const out = new NdiOutput({ settings: { id: 'overlay', name: 'Church Bible', res: '720p', fps: '30', bg: 'transparent' }, groups: '', displayUrl: () => '', libModule: path.join(__dirname, 'fake-ndi.js'), libOptions: { rec: rec.buffer } });
  const seen = [];
  out.on('status', s => seen.push(JSON.parse(JSON.stringify(s))));
  out.start();
  await new Promise(r => setTimeout(r, 300));
  assert.strictEqual(out.status.sourceName, 'TESTHOST (Church Bible)');
  // a half-transparent white pixel, premultiplied → should arrive as straight alpha
  const bmp = Buffer.alloc(1280 * 720 * 4); bmp[0] = 128; bmp[1] = 128; bmp[2] = 128; bmp[3] = 128;
  const img = { getSize: () => ({ width: 1280, height: 720 }), toBitmap: () => bmp };
  out.onPaint(img);
  await new Promise(r => setTimeout(r, 300));
  assert.strictEqual(Atomics.load(rec, 0), 0, 'nothing sent while nobody is connected');
  Atomics.store(rec, 9, 1); Atomics.store(rec, 10, 1); // a receiver connects and puts us on program
  await new Promise(r => setTimeout(r, 1300));
  const sends = Atomics.load(rec, 0);
  assert.ok(sends >= 3 && sends <= 45, 'frames are sent (about 30 fps), got ' + sends);
  assert.deepStrictEqual([rec[1], rec[2], rec[3], rec[4]], [255, 255, 255, 128]);
  assert.deepStrictEqual([rec[5], rec[6], rec[7], rec[8]], [1280, 720, 30, 0]);
  const last = seen[seen.length - 1];
  assert.strictEqual(last.connections, 1); assert.strictEqual(last.tally.program, true); assert.ok(last.fps > 1);
  // settings change restarts with the new format
  await out.update({ res: '1080p', fps: '60', bg: 'green' });
  out.onPaint({ getSize: () => ({ width: 1920, height: 1080 }), toBitmap: () => Buffer.alloc(1920 * 1080 * 4, 200) });
  await new Promise(r => setTimeout(r, 600));
  assert.deepStrictEqual([rec[5], rec[6], rec[7], rec[8]], [1920, 1080, 60, 1]);
  assert.strictEqual(rec[1], 200, 'opaque output is not un-premultiplied');
  await out.stop();
  assert.strictEqual(out.worker, null);
});

test('NDI output: HiDPI frames trigger a resize, then fit', async () => {
  const rec = new Int32Array(new SharedArrayBuffer(64));
  let size = [1920, 1080];
  const win = { getSize: () => size, setSize: (w, h) => { size = [w, h]; }, close() {} };
  const out = new NdiOutput({ settings: { id: 'o', name: 'X', res: '1080p', fps: '30', bg: 'transparent' }, displayUrl: () => 'u', createWindow: () => win, libModule: path.join(__dirname, 'fake-ndi.js'), libOptions: { rec: rec.buffer } });
  out.start();
  out.onPaint({ getSize: () => ({ width: 3840, height: 2160 }), toBitmap: () => Buffer.alloc(8) });
  assert.deepStrictEqual(size, [960, 540]);
  await out.stop();
});

test('NDI config: keeps other settings, writes discovery + adapter', () => {
  const f = path.join(tmp(), 'ndi-config.v1.json');
  fs.writeFileSync(f, JSON.stringify({ ndi: { machinename: 'X', multicast: { send: { enable: false } } } }));
  assert.ok(netinfo.setNdiNetwork({ discovery: '192.168.1.50', adapters: ['192.168.1.20'] }, f).ok);
  const c = JSON.parse(fs.readFileSync(f));
  assert.strictEqual(c.ndi.machinename, 'X'); assert.deepStrictEqual(c.ndi.multicast, { send: { enable: false } });
  assert.strictEqual(c.ndi.networks.discovery, '192.168.1.50'); assert.deepStrictEqual(c.ndi.adapters.allowed, ['192.168.1.20']);
  assert.deepStrictEqual(netinfo.getNdiNetwork(f), { discovery: '192.168.1.50', adapters: ['192.168.1.20'] });
  assert.ok(Array.isArray(netinfo.listNetworks()));
  assert.strictEqual(netinfo.kindOf('Wi-Fi'), 'Wi-Fi'); assert.strictEqual(netinfo.kindOf('Ethernet 2'), 'Ethernet');
});

test('settings + NDI runtime search paths', () => {
  const s = new Settings(tmp());
  assert.strictEqual(s.output('overlay').bg, 'transparent');
  s.updateOutput('overlay', { name: '  Hope <of> Life/Bible!!  ', res: '4k' });
  assert.strictEqual(s.output('overlay').name, 'Hope of LifeBible'); assert.strictEqual(new Settings(path.dirname(s.file)).output('overlay').res, '4k');
  assert.strictEqual(cleanName(''), '');
  const win = lib.candidatePaths('win32', { NDI_RUNTIME_DIR_V6: 'C:\\NDI6' });
  assert.ok(win[0].endsWith('Processing.NDI.Lib.x64.dll') && win[0].startsWith('C:\\NDI6'));
  assert.ok(lib.candidatePaths('darwin', {}).includes('/usr/local/lib/libndi.dylib'));
  assert.throws(() => lib.load({ koffi: { load() { throw new Error('nope'); } }, paths: ['libndi.so'] }), /NDI engine could not be loaded/);
});

test('one computer per key: second computer blocked, seller alerted', async () => {
  const one = { ...cfg, license: { ...cfg.license, maxActivations: 1 }, support: { phone: '619-358-5862' } };
  const alerts = [];
  const notify = async (e, i) => { alerts.push([e, i]); return true; };
  const A = new License({ dir: tmp(), config: one, fetch: mockFetch([ok(1, { sale_id: 'S1' })]), machine: 'PC-A', computer: 'CHURCH-MAC', notify });
  const a = await A.activate('KEY12345-ABCD');
  assert.ok(a.ok);
  assert.strictEqual(alerts[0][0], 'activation');
  assert.deepStrictEqual(alerts[0][1], { email: 'pastor@church.org', key: 'KEY1…ABCD', uses: 1, saleId: 'S1', computer: 'CHURCH-MAC' });
  const B = new License({ dir: tmp(), config: one, fetch: mockFetch([ok(2)]), machine: 'PC-B', computer: 'FRIENDS-PC', notify });
  const b = await B.activate('KEY12345-ABCD');
  assert.ok(!b.ok && b.blocked); assert.match(b.reason, /already activated on another computer/); assert.match(b.reason, /619-358-5862/);
  assert.strictEqual(alerts[1][0], 'blocked'); assert.strictEqual(alerts[1][1].computer, 'FRIENDS-PC'); assert.strictEqual(alerts[1][1].uses, 2);
  assert.strictEqual(B.load(), null);
  assert.ok(A.load(), 'first computer keeps working');
  // refund alert
  const R = new License({ dir: path.dirname(A.file), config: one, fetch: mockFetch([ok(1, { refunded: true })]), machine: 'PC-A', computer: 'CHURCH-MAC', notify, now: () => Date.now() + 10 * 864e5 });
  assert.strictEqual((await R.check()).state, 'needs-activation');
  assert.strictEqual(alerts[2][0], 'revoked');
});

test('notifier: ntfy push with title, tags, details; never throws', async () => {
  const sent = [];
  const f = async (url, o) => { sent.push({ url, o }); return { ok: true }; };
  const n = createNotifier({ config: { productName: 'Scripture Studio NDI Pro', version: '1.0.0', notify: { ntfyServer: 'https://ntfy.sh', ntfyTopic: 'ssndi-abc' } }, fetch: f });
  assert.strictEqual(await n('activation', { email: 'a@b.org', key: 'KEY1…ABCD', uses: 1, computer: 'MAC' }), true);
  assert.strictEqual(sent[0].url, 'https://ntfy.sh/ssndi-abc');
  assert.match(sent[0].o.headers.Title, /New activation/); assert.strictEqual(sent[0].o.headers.Priority, 'high');
  assert.ok(/^[\x20-\x7e]+$/.test(sent[0].o.headers.Title), 'HTTP header must be plain ASCII');
  assert.match(sent[0].o.body, /Buyer: a@b.org/); assert.match(sent[0].o.body, /Computer: MAC/); assert.match(sent[0].o.body, /Activations used: 1/);
  await n('blocked', {}); assert.strictEqual(sent[1].o.headers.Priority, 'urgent');
  const off = createNotifier({ config: { notify: { ntfyTopic: '' } }, fetch: f });
  assert.strictEqual(await off('activation', {}), false);
  const broken = createNotifier({ config: { productName: 'x', version: '1', notify: { ntfyTopic: 't' } }, fetch: async () => { throw new Error('offline'); } });
  assert.strictEqual(await broken('activation', {}), false);
});

test('bridge: songs are saved to a file with daily backups', async () => {
  const dataDir = tmp();
  const b = new Bridge({ webRoot: path.join(__dirname, '..', 'web'), firstPort: 39800, lastPort: 39820, dataDir });
  const port = await b.start();
  try {
    let r = await req(port, 'GET', '/api/songs'); assert.deepStrictEqual(JSON.parse(r.body), { songs: [], deleted: {} });
    r = await req(port, 'POST', '/api/songs', JSON.stringify({ songs: [{ id: 'g45', title: 'Hymn', book: 'Gushimisha', num: '45' }], deleted: {} }));
    assert.strictEqual(r.status, 200);
    r = await req(port, 'POST', '/api/songs', JSON.stringify({ songs: [{ id: 'g45' }, { id: 'a12' }], deleted: {} }));
    assert.strictEqual(JSON.parse((await req(port, 'GET', '/api/songs')).body).songs.length, 2);
    assert.strictEqual(fs.readdirSync(path.join(dataDir, 'backups')).length, 1);
    r = await req(port, 'POST', '/api/songs', 'not json'); assert.strictEqual(r.status, 400);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'songs.json'))).songs.length, 2, 'bad data never overwrites the file');
  } finally { await b.stop(); }
});

test('installers: NDI engine bundled inside the app is tried first', () => {
  const mac = lib.candidatePaths('darwin', { SS_RESOURCES: '/Apps/X.app/Contents/Resources' });
  assert.strictEqual(mac[0], path.join('/Apps/X.app/Contents/Resources', 'ndi', 'libndi.dylib'));
  const win = lib.candidatePaths('win32', { SS_RESOURCES: 'C:\\X\\resources', ProgramFiles: 'C:\\Program Files' });
  assert.ok(win[0].endsWith(path.join('ndi', 'Processing.NDI.Lib.x64.dll')));
});

test('installers: free and Pro builds are set up for Mac (.dmg) and Windows (Setup.exe)', () => {
  const pkg = require('../package.json');
  const free = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'build-free.json'), 'utf8'));
  assert.strictEqual(free.extraMetadata.edition, 'free');
  assert.strictEqual(free.productName, 'Scripture Studio');
  for (const b of [pkg.build, free]) {
    assert.ok(b.mac.target.some(t => t.target === 'dmg' && t.arch.includes('universal')));
    assert.ok(b.win.target.some(t => t.target === 'nsis'));
    assert.strictEqual(b.afterPack, 'build/afterPack.js');
  }
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'build', 'afterPack.js')));
  assert.ok(fs.existsSync(path.join(__dirname, '..', '.github', 'workflows', 'build-installers.yml')));
  assert.notStrictEqual(pkg.build.appId, free.appId);
});

test('coffee unlock: one code, one computer, works offline for a while', async () => {
  const { Coffee, normalizeCode } = require('../src/coffee');
  assert.strictEqual(normalizeCode(' ss-ab12-cd34-ef56 '), 'SS-AB12-CD34-EF56');
  assert.strictEqual(normalizeCode('AB12CD34EF56'), 'SS-AB12-CD34-EF56');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cof-'));
  const server = { bound: null, down: false };
  const fakeFetch = async url => {
    if (server.down) throw new Error('offline');
    const q = new URL(url).searchParams;
    const ok = q.get('code') === 'SS-AB12-CD34-EF56';
    let j;
    if (!ok) j = { ok: false, reason: 'That unlock code was not found.' };
    else if (server.bound && server.bound !== q.get('machine')) j = { ok: false, blocked: true, reason: 'Already used on another computer.' };
    else { server.bound = q.get('machine'); j = { ok: true, email: 'a@b.c' }; }
    return { ok: true, status: 200, json: async () => j };
  };
  const cfg = { version: '1.0.0', coffee: { serverUrl: 'https://script.google.com/macros/s/X/exec', recheckDays: 14, offlineGraceDays: 60 } };
  let t = Date.now();
  const a = new Coffee({ dir, config: cfg, fetch: fakeFetch, machine: 'mac-1', now: () => t });
  assert.strictEqual((await a.check()).state, 'needs-activation');
  assert.strictEqual((await a.activate('nope')).ok, false);
  assert.strictEqual((await a.activate('ss-ab12-cd34-ef56')).ok, true);
  assert.strictEqual((await a.check()).state, 'active');
  // a second computer is refused
  const b = new Coffee({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'cof-')), config: cfg, fetch: fakeFetch, machine: 'mac-2' });
  const rb = await b.activate('SS-AB12-CD34-EF56');
  assert.strictEqual(rb.ok, false); assert.ok(rb.blocked);
  // copying the unlock file to another computer does not unlock it
  fs.copyFileSync(path.join(dir, 'coffee.json'), path.join(b.file));
  assert.strictEqual(b.load(), null);
  // offline later: still works inside the grace period, then asks to connect
  server.down = true; t += 20 * 86400000;
  assert.strictEqual((await a.check()).state, 'active');
  t += 60 * 86400000;
  assert.strictEqual((await a.check()).state, 'offline-expired');
});

test('NDI pixels: native copy works with the real koffi (no external ArrayBuffer)', (t) => {
  let koffi; try { koffi = require('koffi'); } catch { t.skip('koffi not installed here'); return; }
  const libc = koffi.load(process.platform === 'win32' ? 'msvcrt.dll' : process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
  const memcpy = libc.func('void *memcpy(void *dst, const void *src, size_t n)');
  const n = 1920 * 1080 * 4, p = koffi.alloc('uint8_t', n), v = new Uint8Array(n);
  v[0] = 7; v[n - 1] = 9; memcpy(p, v, n);
  const back = koffi.decode(p, 'uint8_t', 8);
  assert.strictEqual(back[0], 7);
  koffi.free(p);
});

test('NDI output in its own process: survives a crash of the NDI process and restarts by itself', async () => {
  const { fork } = require('child_process');
  let forks = 0;
  const forkHost = () => {
    forks++;
    const child = fork(path.join(__dirname, 'host-shim.js'), [], { serialization: 'advanced', stdio: 'ignore', env: Object.assign({}, process.env, forks === 1 ? { CRASH_AFTER_MS: '700' } : {}) });
    return { on: (ev, cb) => child.on(ev === 'message' ? 'message' : 'exit', ev === 'exit' ? (c, sig) => cb(c == null ? sig : c) : cb), once: (ev, cb) => child.once(ev, cb), postMessage: m => { try { child.send(m); } catch { /* gone */ } }, kill: () => child.kill() };
  };
  const out = new NdiOutput({ settings: { id: 'iso', name: 'Iso', res: '720p', fps: '30', bg: 'transparent' }, groups: '', displayUrl: () => '', forkHost, libModule: path.join(__dirname, 'fake-ndi.js'), libOptions: { conns: 1 } });
  const seen = []; out.on('status', s => seen.push(JSON.parse(JSON.stringify(s))));
  out.start();
  out.onPaint({ getSize: () => ({ width: 1280, height: 720 }), toBitmap: () => Buffer.alloc(1280 * 720 * 4, 9) });
  await new Promise(r => setTimeout(r, 600));
  assert.ok(seen.some(s => s.sourceName === 'TESTHOST (Iso)'), 'first NDI process came up');
  await new Promise(r => setTimeout(r, 3500));          // first process aborts at 0.7 s → restarted 1.5 s later
  assert.strictEqual(forks, 2, 'restarted once');
  assert.ok(seen.some(s => /restarted/.test(s.error || '')), 'told the user it restarted');
  const last = seen[seen.length - 1];
  assert.ok(last.fps > 0 || last.connections === 1, 'sending again after the restart');
  await out.stop();
  assert.strictEqual(out.host, null);
});

test("owner key unlocks the free app offline", async (t0) => {
  const OWN = process.env.SS_OWNER_CODE; if (!OWN) { t0.skip('set SS_OWNER_CODE to test the owner key'); return; }
  const { Coffee } = require('../src/coffee');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-'));
  const cfg = { version: '1.0.0', coffee: { serverUrl: 'https://x/exec', recheckDays: 14, offlineGraceDays: 60 } };
  let calls = 0; const fetch = async () => { calls++; throw new Error('offline'); };
  let t = Date.now();
  const c = new Coffee({ dir, config: cfg, fetch, machine: 'm1', now: () => t });
  assert.strictEqual((await c.activate(OWN.toLowerCase())).ok, true);
  t += 400 * 86400000;
  assert.strictEqual((await c.check()).state, 'active');
  assert.strictEqual(calls, 0, 'never needs the server');
  assert.strictEqual((await c.activate(OWN.slice(0, -1) + 'X')).ok, false);
});

test('bridge: videos are saved to the library folder and play with seeking (Range)', async () => {
  const dataDir = tmp();
  const b = new Bridge({ webRoot: path.join(__dirname, '..', 'web'), firstPort: 39830, lastPort: 39850, dataDir });
  const port = await b.start();
  const raw = (method, p, headers, body) => new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: headers || {} }, x => {
      const c = []; x.on('data', d => c.push(d)); x.on('end', () => res({ status: x.statusCode, headers: x.headers, body: Buffer.concat(c) }));
    });
    r.on('error', rej); if (body) r.write(body); r.end();
  });
  try {
    const video = Buffer.alloc(3_000_000); for (let i = 0; i < video.length; i++) video[i] = i % 251;
    let r = await raw('POST', '/api/media?id=vid_test1', { 'Content-Type': 'video/quicktime', 'Content-Length': video.length }, video);
    assert.strictEqual(r.status, 200);
    assert.ok(fs.existsSync(path.join(dataDir, 'media', 'vid_test1.mov')), 'kept in the app library, not the original folder');
    r = await raw('GET', '/api/media?id=vid_test1');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.headers['content-type'], 'video/quicktime'); assert.strictEqual(r.body.length, video.length);
    r = await raw('GET', '/api/media?id=vid_test1', { Range: 'bytes=1000-1999' });
    assert.strictEqual(r.status, 206); assert.strictEqual(r.headers['content-range'], `bytes 1000-1999/${video.length}`);
    assert.ok(r.body.equals(video.subarray(1000, 2000)), 'seeking returns the right bytes');
    r = await raw('GET', '/api/media?id=vid_test1', { Range: `bytes=${video.length + 5}-` }); assert.strictEqual(r.status, 416);
    const gif = Buffer.from('GIF89a-test');
    r = await raw('POST', '/api/media?id=vid_test2', { 'Content-Type': 'image/gif', 'Content-Length': gif.length }, gif);
    assert.strictEqual((await raw('GET', '/api/media?id=vid_test2')).headers['content-type'], 'image/gif');
    r = await raw('DELETE', '/api/media?id=vid_test1'); assert.strictEqual(r.status, 200);
    assert.strictEqual((await raw('GET', '/api/media?id=vid_test1')).status, 404);
  } finally { await b.stop(); }
});
