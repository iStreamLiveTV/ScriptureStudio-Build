// Network helpers: list this computer's networks, and read/write the NDI configuration file
// (the same file NDI Access Manager edits) for Discovery Server and network-adapter choice.
'use strict';
const os = require('os');
const fs = require('fs');
const path = require('path');

function kindOf(name) {
  const n = name.toLowerCase();
  if (/wi-?fi|wlan|wireless|airport/.test(n)) return 'Wi-Fi';
  if (/ethernet|^eth|^enp|^eno|^lan|thunderbolt|usb/.test(n)) return 'Ethernet';
  if (/^en0$/.test(n)) return process.platform === 'darwin' ? 'Wi-Fi / Ethernet' : 'Network';
  if (/^en\d+$/.test(n)) return 'Ethernet / adapter';
  if (/vpn|utun|tun|tap|zerotier|tailscale|wg/.test(n)) return 'VPN';
  if (/vmnet|vbox|virtual|veth|docker|bridge/.test(n)) return 'Virtual';
  return 'Network';
}

function listNetworks() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.internal || i.family !== 'IPv4' && i.family !== 4) continue;
      if (/^169\.254\./.test(i.address)) continue; // no DHCP → not really connected
      out.push({ name, address: i.address, netmask: i.netmask, mac: i.mac, kind: kindOf(name) });
    }
  }
  const rank = n => (n.kind === 'VPN' || n.kind === 'Virtual') ? 2 : 0;
  return out.sort((a, b) => rank(a) - rank(b));
}

function ndiConfigPath(platform = process.platform) {
  if (platform === 'win32') return path.join(process.env.ProgramData || 'C:\\ProgramData', 'NDI', 'ndi-config.v1.json');
  return path.join(os.homedir(), '.ndi', 'ndi-config.v1.json');
}

function readNdiConfig(file = ndiConfigPath()) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}

/** Returns {discovery, adapters[]} from the NDI config file. */
function getNdiNetwork(file) {
  const c = readNdiConfig(file);
  const n = c.ndi || {};
  const allowed = (n.adapters && n.adapters.allowed) || [];
  return {
    discovery: (n.networks && n.networks.discovery) || '',
    adapters: allowed.flatMap(a => String(a).split(',')).map(s => s.trim()).filter(Boolean),
  };
}

/**
 * Merges discovery server + allowed adapters into the NDI config, keeping every other setting.
 * @returns {{ok:boolean, file:string, error?:string}}
 */
function setNdiNetwork({ discovery, adapters }, file = ndiConfigPath()) {
  const c = readNdiConfig(file);
  c.ndi = c.ndi || {};
  c.ndi.networks = c.ndi.networks || {};
  c.ndi.networks.discovery = String(discovery || '').trim();
  if (c.ndi.networks.ips === undefined) c.ndi.networks.ips = '';
  c.ndi.adapters = c.ndi.adapters || {};
  c.ndi.adapters.allowed = (adapters || []).map(s => String(s).trim()).filter(Boolean);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(c, null, 2));
    return { ok: true, file };
  } catch (e) {
    return { ok: false, file, error: process.platform === 'win32'
      ? 'Windows blocked the change. Use NDI Access Manager (from NDI Tools) to set this, or run the app as administrator once.'
      : e.message };
  }
}

module.exports = { listNetworks, ndiConfigPath, readNdiConfig, getNdiNetwork, setNdiNetwork, kindOf };
