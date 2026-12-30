// Local web server ("Bridge"): serves the control panel and display pages and relays
// live state from the panel to every display (NDI outputs, Ecamm, OBS, vMix browser input).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', json: 'application/json',
  txt: 'text/plain; charset=utf-8', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', gif: 'image/gif', woff2: 'font/woff2', ico: 'image/x-icon', xml: 'application/xml',
};

function isLocal(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

class Bridge {
  /**
   * @param {object} o
   * @param {string} o.webRoot   folder with Scripture-Studio.html and Scripture-Studio-Display.html
   * @param {number} o.firstPort first port to try
   * @param {number} o.lastPort  last port to try
   * @param {boolean} [o.lan]    also listen on the local network (read-only for other computers)
   */
  constructor(o) {
    this.webRoot = path.resolve(o.webRoot);
    this.firstPort = o.firstPort || 7777;
    this.lastPort = o.lastPort || this.firstPort + 20;
    this.lan = !!o.lan;
    this.dataDir = o.dataDir || null; // songs.json + backups/ are kept here
    this.state = '';
    this.seq = 0;
    this.seen = new Map();
    this.port = 0;
    this.server = null;
    this.onState = null; // optional callback(stateText, seq)
  }

  async start() {
    for (let p = this.firstPort; p <= this.lastPort; p++) {
      try { await this._listen(p); this.port = p; return p; } catch (e) { if (e.code !== 'EADDRINUSE' && e.code !== 'EACCES') throw e; }
    }
    throw new Error(`Ports ${this.firstPort}-${this.lastPort} are all busy`);
  }

  _listen(port) {
    // Local only: IPv4 + IPv6 loopback (so both "127.0.0.1" and "localhost" work).
    // Network on: every interface, so other computers can load the display page.
    const hosts = this.lan ? ['0.0.0.0', '::1'] : ['127.0.0.1', '::1'];
    const servers = [];
    const one = host => new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => this._handle(req, res));
      srv.keepAliveTimeout = 2000;
      srv.once('error', reject);
      srv.listen({ port, host, ipv6Only: host === '::1' }, () => { srv.removeListener('error', reject); servers.push(srv); resolve(); });
    });
    return one(hosts[0]).then(() => one(hosts[1]).catch(() => { /* no IPv6: fine */ })).then(() => { this.servers = servers; this.server = servers[0]; });
  }

  async setLan(on) {
    if (!!on === this.lan && this.server) return;
    this.lan = !!on;
    const port = this.port;
    await this.stop();
    await this._listen(port);
  }

  stop() {
    const list = this.servers || [];
    this.servers = []; this.server = null;
    return Promise.all(list.map(srv => new Promise(r => { srv.close(() => r()); srv.closeAllConnections?.(); })));
  }

  status() {
    const now = Date.now();
    const seen = {};
    for (const [k, t] of this.seen) seen[k] = Math.round((now - t) / 1000);
    return { ok: true, seq: this.seq, port: this.port, seen, pro: true };
  }

  setState(text) {
    this.state = text;
    this.seq++;
    if (this.onState) { try { this.onState(text, this.seq); } catch { /* ignore */ } }
    return this.seq;
  }

  _send(res, code, type, body, extra) {
    const h = Object.assign({
      'Content-Type': type, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'X-Seq',
    }, extra || {});
    res.writeHead(code, h);
    res.end(body || '');
  }

  _handle(req, res) {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    const local = isLocal(req.socket.remoteAddress);

    if (req.method === 'OPTIONS') {
      return this._send(res, 204, 'text/plain', '', { 'Access-Control-Allow-Methods': 'GET, POST, DELETE', 'Access-Control-Allow-Headers': 'Content-Type, Range' });
    }

    if (p === '/api/state') {
      if (req.method === 'POST') {
        // Only this computer may change what is on screen.
        if (!local) return this._send(res, 403, 'text/plain', 'Forbidden');
        let body = '';
        let size = 0;
        req.on('data', c => { size += c.length; if (size > 2_000_000) { req.destroy(); return; } body += c; });
        req.on('end', () => { const s = this.setState(body); this._send(res, 200, 'application/json', JSON.stringify({ ok: true, seq: s })); });
        return;
      }
      const who = (u.searchParams.get('who') || 'display').replace(/[^\w-]/g, '').slice(0, 32) || 'display';
      this.seen.set(who, Date.now());
      const since = Number(u.searchParams.get('since') || 0) || 0;
      if (!this.state || since >= this.seq) return this._send(res, 204, 'text/plain', '');
      return this._send(res, 200, 'application/json; charset=utf-8', this.state, { 'X-Seq': String(this.seq) });
    }

    if (p === '/api/videos') {
      // The video library list (names, order, thumbnails). The files themselves live in media/.
      if (!this.dataDir) return this._send(res, 404, 'text/plain', 'No storage');
      if (!local) return this._send(res, 403, 'text/plain', 'Forbidden');
      const file = path.join(this.dataDir, 'videos.json');
      if (req.method === 'POST') {
        const chunks = []; let size = 0;
        req.on('data', c => { size += c.length; if (size > 50_000_000) { req.destroy(); return; } chunks.push(c); });
        req.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          try { const j = JSON.parse(body); if (!Array.isArray(j.videos)) throw new Error('no list'); }
          catch { return this._send(res, 400, 'text/plain', 'Bad data'); }
          try { fs.mkdirSync(this.dataDir, { recursive: true }); fs.writeFileSync(file + '.tmp', body); fs.renameSync(file + '.tmp', file); this._send(res, 200, 'application/json', '{"ok":true}'); }
          catch (e) { this._send(res, 500, 'text/plain', 'Cannot save: ' + e.message); }
        });
        return;
      }
      fs.readFile(file, 'utf8', (err, data) => this._send(res, 200, 'application/json; charset=utf-8', err ? '{"videos":[]}' : data));
      return;
    }

    if (p === '/api/songs') {
      if (!this.dataDir) return this._send(res, 404, 'text/plain', 'No song storage');
      const file = path.join(this.dataDir, 'songs.json');
      if (req.method === 'POST') {
        if (!local) return this._send(res, 403, 'text/plain', 'Forbidden');
        const chunks = []; let size = 0;
        req.on('data', c => { size += c.length; if (size > 40_000_000) { req.destroy(); return; } chunks.push(c); });
        req.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          try { const j = JSON.parse(body); if (!Array.isArray(j.songs)) throw new Error('no songs'); }
          catch { return this._send(res, 400, 'text/plain', 'Bad data'); }
          try {
            const bdir = path.join(this.dataDir, 'backups');
            fs.mkdirSync(bdir, { recursive: true });
            const day = new Date().toISOString().slice(0, 10);
            const bk = path.join(bdir, `songs-${day}.json`);
            if (fs.existsSync(file) && !fs.existsSync(bk)) fs.copyFileSync(file, bk);
            const old = fs.readdirSync(bdir).filter(f => /^songs-.*\.json$/.test(f)).sort();
            old.slice(0, Math.max(0, old.length - 30)).forEach(f => fs.unlinkSync(path.join(bdir, f)));
            fs.writeFileSync(file + '.tmp', body); fs.renameSync(file + '.tmp', file);
            this._send(res, 200, 'application/json', '{"ok":true}');
          } catch (e) { this._send(res, 500, 'text/plain', 'Cannot save: ' + e.message); }
        });
        return;
      }
      if (!local) return this._send(res, 403, 'text/plain', 'Forbidden');
      fs.readFile(file, 'utf8', (err, data) => this._send(res, 200, 'application/json; charset=utf-8', err ? '{"songs":[],"deleted":{}}' : data));
      return;
    }

    if (p === '/api/media') {
      // Pictures and videos from the panel, so other displays (another browser, vMix, OBS, other computers) can load them.
      if (!this.dataDir) return this._send(res, 404, 'text/plain', 'No storage');
      const id = u.searchParams.get('id') || '';
      if (!/^[\w-]{4,64}$/.test(id)) return this._send(res, 400, 'text/plain', 'Bad id');
      const dir = path.join(this.dataDir, 'media');
      const exts = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', m4v: 'video/mp4' };
      const removeOthers = keep => { for (const e of Object.keys(exts)) if (e !== keep) { try { fs.unlinkSync(path.join(dir, `${id}.${e}`)); } catch { /* none */ } } };
      if (req.method === 'POST' || req.method === 'DELETE') {
        if (!local) return this._send(res, 403, 'text/plain', 'Forbidden');
        if (req.method === 'DELETE') { removeOthers(''); return this._send(res, 200, 'application/json', '{"ok":true}'); }
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        const ext = /png/.test(ct) ? 'png' : /webp/.test(ct) ? 'webp' : /gif/.test(ct) ? 'gif' : /quicktime/.test(ct) ? 'mov' : /webm/.test(ct) ? 'webm' : /video|mp4/.test(ct) ? 'mp4' : 'jpg';
        const isVideo = /^(mp4|mov|webm)$/.test(ext);
        const limit = isVideo || ext === 'gif' ? 8_000_000_000 : 40_000_000;
        // Stream straight to disk: videos can be several gigabytes.
        let f, tmp, out;
        try { fs.mkdirSync(dir, { recursive: true }); f = path.join(dir, `${id}.${ext}`); tmp = f + '.part'; out = fs.createWriteStream(tmp); }
        catch (e) { return this._send(res, 500, 'text/plain', 'Cannot save: ' + e.message); }
        let size = 0, failed = false;
        const fail = (code, text) => { if (failed) return; failed = true; try { out.destroy(); fs.unlinkSync(tmp); } catch { /* gone */ } this._send(res, code, 'text/plain', text); };
        req.on('data', c => { size += c.length; if (size > limit) { fail(413, 'Too big'); req.destroy(); } });
        req.on('error', () => fail(400, 'Upload stopped'));
        out.on('error', e => fail(500, 'Cannot save: ' + e.message));
        out.on('finish', () => {
          if (failed) return;
          if (!size) return fail(400, 'Empty');
          try { removeOthers(ext); fs.renameSync(tmp, f); this._send(res, 200, 'application/json', '{"ok":true}'); }
          catch (e) { fail(500, 'Cannot save: ' + e.message); }
        });
        req.pipe(out);
        return;
      }
      for (const e of Object.keys(exts)) {
        const f = path.join(dir, `${id}.${e}`);
        let st; try { st = fs.statSync(f); } catch { continue; }
        const type = exts[e], total = st.size;
        const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
        const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
        if (range && total > 0) {
          let start = range[1] === '' ? Math.max(0, total - Number(range[2] || 0)) : Number(range[1]);
          let end = range[1] !== '' && range[2] !== '' ? Number(range[2]) : total - 1;
          if (range[1] === '' && range[2] === '') { start = 0; end = total - 1; }
          end = Math.min(end, total - 1);
          if (!(start <= end) || start >= total) { res.writeHead(416, Object.assign(base, { 'Content-Range': `bytes */${total}` })); return res.end(); }
          res.writeHead(206, Object.assign(base, { 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': end - start + 1 }));
          if (req.method === 'HEAD') return res.end();
          return fs.createReadStream(f, { start, end }).on('error', () => res.destroy()).pipe(res);
        }
        res.writeHead(200, Object.assign(base, { 'Content-Length': total }));
        if (req.method === 'HEAD') return res.end();
        return fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
      }
      return this._send(res, 404, 'text/plain', 'Not found');
    }

    if (p === '/api/status') return this._send(res, 200, 'application/json', JSON.stringify(this.status()));

    if (req.method !== 'GET' && req.method !== 'HEAD') return this._send(res, 405, 'text/plain', 'Method not allowed');

    let file = p === '/' || p === '/panel' ? 'Scripture-Studio.html'
      : p === '/display' ? 'Scripture-Studio-Display.html'
      : decodeURIComponent(p.replace(/^\/+/, ''));
    // Other computers on the network may only load the display, never the control panel.
    if (!local && file !== 'Scripture-Studio-Display.html') return this._send(res, 403, 'text/plain', 'Forbidden');
    if (!file || file.includes('..') || file.includes('\\') || path.isAbsolute(file)) return this._send(res, 404, 'text/plain', 'Not found');
    const full = path.join(this.webRoot, file);
    if (!full.startsWith(this.webRoot + path.sep)) return this._send(res, 404, 'text/plain', 'Not found');
    fs.readFile(full, (err, data) => {
      if (err) return this._send(res, 404, 'text/plain', 'Not found');
      const ext = (file.split('.').pop() || '').toLowerCase();
      this._send(res, 200, TYPES[ext] || 'application/octet-stream', req.method === 'HEAD' ? '' : data);
    });
  }
}

module.exports = { Bridge };
