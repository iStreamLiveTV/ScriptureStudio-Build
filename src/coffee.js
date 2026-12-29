// Buy Me a Coffee unlock for the free Scripture Studio app.
//
// • After someone buys you a coffee, your Google Apps Script (coffee-server/) emails them a
//   one-time download link and an unlock code.
// • The code unlocks ONE computer. The first computer that uses it is remembered by the server;
//   any other computer is refused (move it by clearing the "Computer" cell in your Google Sheet).
// • One click: the "Activate" button on the download page opens scripturestudio://activate?code=…
//   and the app unlocks itself. Typing the code into the app works too.
// • The unlock is stored on this computer, signed and tied to this machine. It is re-checked
//   online now and then; without internet the app keeps working for a grace period.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { machineId } = require('./license');

const DAY = 24 * 60 * 60 * 1000;
const SALT = 'ss-coffee|istreamlive|v1|a83f2b';
// David's own owner key works without the server and without internet. Only its fingerprint is stored here.
const OWNER = 'd5f6abae5762237e66b70879d9b89e0f750739418ddcbba1f2c9302aaf5e7fa0';
const isOwner = code => crypto.createHash('sha256').update('ss-owner|istreamlive|' + code).digest('hex') === OWNER;

function normalizeCode(c) {
  return String(c || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(SS)?/, 'SS').replace(/^SS(.{4})(.{4})(.{4})$/, 'SS-$1-$2-$3');
}

class Coffee {
  constructor(o) {
    this.file = path.join(o.dir, 'coffee.json');
    this.cfg = o.config;
    this.fetch = o.fetch || globalThis.fetch;
    this.now = o.now || (() => Date.now());
    this.machine = o.machine || machineId();
    this.computer = o.computer || os.hostname();
    this.secret = crypto.createHash('sha256').update(SALT + '|' + this.machine).digest();
  }
  _sign(d) { return crypto.createHmac('sha256', this.secret).update([d.code, d.email, d.activatedAt, d.lastOk, d.machine, d.owner ? 'o' : ''].join('|')).digest('hex'); }
  load() {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!d || d.machine !== this.machine) return null;
      if (!crypto.timingSafeEqual(Buffer.from(d.sig || '', 'hex'), Buffer.from(this._sign(d), 'hex'))) return null;
      return d;
    } catch { return null; }
  }
  _save(d) {
    d.machine = this.machine; d.sig = this._sign(d);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(d, null, 2));
    return d;
  }
  clear() { try { fs.unlinkSync(this.file); } catch { /* none */ } }

  async _call(action, code) {
    const api = this.cfg.coffee.serverUrl;
    if (!api || /REPLACE_WITH/.test(api)) return { ok: false, reason: 'This build has no unlock server yet (developer setting coffee.serverUrl in src/config.js).' };
    const q = new URLSearchParams({ api: action, code, machine: this.machine, computer: this.computer, os: `${process.platform} ${process.arch}`, app: this.cfg.version });
    try {
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 20000);
      const res = await this.fetch(`${api}?${q}`, { signal: ctrl.signal, redirect: 'follow' });
      clearTimeout(t);
      const j = await res.json();
      return j && typeof j === 'object' ? j : { ok: false, network: true, reason: 'The unlock server gave an unexpected answer. Try again in a minute.' };
    } catch {
      return { ok: false, network: true, reason: 'Could not reach the unlock server. Check your internet connection and try again.' };
    }
  }

  /** Unlock this computer with the code from the email (or the one-click link). */
  async activate(raw) {
    const code = normalizeCode(raw);
    if (!/^SS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) return { ok: false, reason: 'Please use the unlock code from your email (it looks like SS-XXXX-XXXX-XXXX).' };
    if (isOwner(code)) {
      const t0 = this.now();
      const d0 = this._save({ code, email: 'Owner — David M', activatedAt: t0, lastOk: t0, owner: true });
      return { ok: true, license: this.publicInfo(d0) };
    }
    const r = await this._call('activate', code);
    if (!r.ok) return r;
    const t = this.now();
    const d = this._save({ code, email: r.email || '', activatedAt: t, lastOk: t });
    return { ok: true, license: this.publicInfo(d) };
  }

  /** At start-up: {state:'active'|'needs-activation'|'offline-expired'} */
  async check() {
    const d = this.load();
    if (!d) return { state: 'needs-activation' };
    const t = this.now();
    if (d.owner && isOwner(d.code)) return { state: 'active', license: this.publicInfo(d) };
    if (t - d.lastOk < this.cfg.coffee.recheckDays * DAY) return { state: 'active', license: this.publicInfo(d) };
    const r = await this._call('check', d.code);
    if (r.ok) { d.lastOk = t; this._save(d); return { state: 'active', license: this.publicInfo(d) }; }
    if (r.network) {
      if (t - d.lastOk < this.cfg.coffee.offlineGraceDays * DAY) return { state: 'active', license: this.publicInfo(d), warning: 'Working offline' };
      return { state: 'offline-expired', reason: 'Please connect to the internet once so we can confirm your unlock.' };
    }
    this.clear();
    return { state: 'needs-activation', reason: r.reason };
  }
  deactivate() { this.clear(); }
  publicInfo(d) { return { email: d.email, key: d.code.slice(0, 7) + '…' + d.code.slice(-4), activatedAt: d.activatedAt, lastOk: d.lastOk }; }
}

module.exports = { Coffee, normalizeCode };
