// Seller alerts: pushes a notification to David's phone (ntfy app) on every activation,
// blocked activation (key already used on another computer) and revoked license.
// Fire-and-forget: never blocks or breaks activation if the alert can't be sent.
'use strict';
const os = require('os');

const EVENTS = {
  activation: { title: 'New activation - Scripture Studio NDI Pro', tags: 'white_check_mark,tv', priority: 'high' },
  blocked: { title: 'BLOCKED activation - key used on another computer', tags: 'warning,no_entry', priority: 'urgent' },
  revoked: { title: 'License locked (refund or dispute)', tags: 'money_with_wings', priority: 'default' },
};

function osName() {
  return process.platform === 'darwin' ? `macOS ${os.release()}` : process.platform === 'win32' ? `Windows ${os.release()}` : `${process.platform} ${os.release()}`;
}

/**
 * @param {object} o
 * @param {object} o.config   require('./config')
 * @param {Function} [o.fetch]
 * @returns {(event:string, info:object) => Promise<boolean>}
 */
function createNotifier(o) {
  const n = (o.config && o.config.notify) || {};
  const doFetch = o.fetch || globalThis.fetch;
  return async function notify(event, info = {}) {
    if (!n.ntfyTopic || !doFetch) return false;
    const e = EVENTS[event] || { title: event, tags: 'bell', priority: 'default' };
    const lines = [
      info.email ? `Buyer: ${info.email}` : null,
      `Computer: ${info.computer || os.hostname()} (${osName()})`,
      info.key ? `Key: ${info.key}` : null,
      info.uses !== undefined ? `Activations used: ${info.uses}` : null,
      info.saleId ? `Sale: ${info.saleId}` : null,
      info.reason ? `Note: ${info.reason}` : null,
      `App: ${o.config.productName} ${o.config.version}`,
    ].filter(Boolean);
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);
      const res = await doFetch(`${n.ntfyServer || 'https://ntfy.sh'}/${encodeURIComponent(n.ntfyTopic)}`, {
        method: 'POST', body: lines.join('\n'), signal: ctrl.signal,
        headers: { Title: e.title, Tags: e.tags, Priority: e.priority },
      });
      clearTimeout(t);
      return !!(res && res.ok);
    } catch { return false; }
  };
}

module.exports = { createNotifier, EVENTS };
