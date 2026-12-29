// Gumroad license activation for Scripture Studio NDI Pro.
//
// • Activation calls Gumroad's verify API once with increment_uses_count=true.
// • The result is stored on this computer, signed and tied to this machine, so copying the
//   file to another computer does not unlock it there.
// • Every few days the key is checked again WITHOUT using an activation. Refunded or
//   disputed purchases are locked. Without internet the app keeps working for a grace period.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DAY = 24 * 60 * 60 * 1000;
const SALT = 'ss-ndi-pro|istreamlive|v1|7d1c4e';

function machineId() {
  const macs = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (!i.internal && i.mac && i.mac !== '00:00:00:00:00:00') macs.push(i.mac);
  }
  macs.sort();
  const raw = [os.hostname(), os.platform(), os.arch(), os.userInfo().username, macs[0] || ''].join('|');
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

function normalizeKey(k) {
  return String(k || '').trim().toUpperCase().replace(/\s+/g, '');
}

function maskKey(k) {
  const n = normalizeKey(k);
  return n.length > 8 ? n.slice(0, 4) + '…' + n.slice(-4) : n;
}

class License {
  /**
   * @param {object} o
   * @param {string} o.dir        folder to keep license.json in (app userData)
   * @param {object} o.config     require('./config')
   * @param {Function} [o.fetch]  fetch implementation (Electron net.fetch or global fetch)
   * @param {Function} [o.now]    clock (for tests)
   * @param {string} [o.machine]  machine id override (for tests)
   * @param {Function} [o.notify] (event, info) => Promise — seller alerts (src/notify.js)
   */
  constructor(o) {
    this.file = path.join(o.dir, 'license.json');
    this.cfg = o.config;
    this.fetch = o.fetch || globalThis.fetch;
    this.now = o.now || (() => Date.now());
    this.machine = o.machine || machineId();
    this.notify = o.notify || (async () => false);
    this.computer = o.computer || os.hostname();
    this.secret = crypto.createHash('sha256').update(SALT + '|' + this.machine).digest();
  }

  _sign(d) {
    const body = [d.key, d.email, d.uses, d.activatedAt, d.lastOk, d.machine, d.productId].join('|');
    return crypto.createHmac('sha256', this.secret).update(body).digest('hex');
  }

  load() {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!d || d.machine !== this.machine || d.productId !== this.cfg.gumroad.productId) return null;
      if (!crypto.timingSafeEqual(Buffer.from(d.sig || '', 'hex'), Buffer.from(this._sign(d), 'hex'))) return null;
      return d;
    } catch { return null; }
  }

  _save(d) {
    d.machine = this.machine;
    d.productId = this.cfg.gumroad.productId;
    d.sig = this._sign(d);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(d, null, 2));
    return d;
  }

  clear() { try { fs.unlinkSync(this.file); } catch { /* none */ } }

  /** Calls Gumroad. Returns {ok, data} or {ok:false, reason, network?} */
  async _verify(key, increment) {
    const body = new URLSearchParams({
      product_id: this.cfg.gumroad.productId,
      license_key: key,
      increment_uses_count: increment ? 'true' : 'false',
    });
    let res;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 15000);
      res = await this.fetch(this.cfg.gumroad.verifyUrl, {
        method: 'POST', body: body.toString(), signal: ctrl.signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
      clearTimeout(t);
    } catch (e) {
      return { ok: false, network: true, reason: 'Could not reach the license server. Check your internet connection and try again.' };
    }
    let j = null;
    try { j = await res.json(); } catch { /* not json */ }
    if (res.status >= 500 || (!j && !res.ok)) return { ok: false, network: true, reason: 'The license server is busy. Please try again in a minute.' };
    if (!j || !j.success) return { ok: false, reason: (j && j.message) || 'That license key is not valid for Scripture Studio NDI Pro.' };
    const p = j.purchase || {};
    if (p.refunded || p.chargebacked || (p.disputed && !p.dispute_won)) return { ok: false, revoked: true, reason: 'This purchase was refunded or disputed, so the license is no longer active.' };
    if (p.subscription_ended_at || p.subscription_cancelled_at || p.subscription_failed_at) return { ok: false, revoked: true, reason: 'This subscription has ended.' };
    return { ok: true, data: j };
  }

  /** First-time activation on this computer. */
  async activate(rawKey) {
    const key = normalizeKey(rawKey);
    if (key.length < 8) return { ok: false, reason: 'Please paste the full license key from your Gumroad receipt.' };
    if (/REPLACE_WITH/.test(this.cfg.gumroad.productId)) return { ok: false, reason: 'This build has no Gumroad product ID yet (developer setting in src/config.js).' };
    const r = await this._verify(key, true);
    if (!r.ok) return r;
    const uses = Number(r.data.uses || 0);
    const p = r.data.purchase || {};
    const info = { email: p.email || '', key: maskKey(key), uses, saleId: p.sale_id || p.id || '', computer: this.computer };
    if (uses > this.cfg.license.maxActivations) {
      this.notify('blocked', info);
      const n = this.cfg.license.maxActivations;
      return { ok: false, blocked: true, reason: n === 1
        ? `This license key is already activated on another computer. Each key works on one computer. Replaced your computer? Text ${this.cfg.support.phone} and we'll move it for you.`
        : `This key is already activated on ${n} computers. Text ${this.cfg.support.phone} to move it to a new computer.` };
    }
    const t = this.now();
    const d = this._save({ key, email: p.email || '', uses, activatedAt: t, lastOk: t });
    this.notify('activation', info);
    return { ok: true, license: this.publicInfo(d) };
  }

  /**
   * Called at start-up. Returns {state:'active'|'needs-activation'|'offline-expired', license?, reason?}
   * Does an online re-check (no activation used) when due.
   */
  async check() {
    const d = this.load();
    if (!d) return { state: 'needs-activation' };
    const t = this.now();
    if (t - d.lastOk < this.cfg.license.recheckDays * DAY) return { state: 'active', license: this.publicInfo(d) };
    const r = await this._verify(d.key, false);
    if (r.ok) { d.lastOk = t; this._save(d); return { state: 'active', license: this.publicInfo(d) }; }
    if (r.network) {
      if (t - d.lastOk < this.cfg.license.offlineGraceDays * DAY) return { state: 'active', license: this.publicInfo(d), warning: 'Working offline' };
      return { state: 'offline-expired', reason: 'Please connect to the internet once so we can confirm your license.' };
    }
    this.clear();
    if (r.revoked) this.notify('revoked', { email: d.email, key: maskKey(d.key), computer: this.computer, reason: r.reason });
    return { state: 'needs-activation', reason: r.reason };
  }

  deactivate() { this.clear(); }

  publicInfo(d) {
    return { email: d.email, key: maskKey(d.key), activatedAt: d.activatedAt, lastOk: d.lastOk };
  }
}

module.exports = { License, machineId, normalizeKey, maskKey };
