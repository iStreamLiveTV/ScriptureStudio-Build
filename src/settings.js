// Persistent app settings (userData/settings.json).
'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  outputs: [
    { id: 'overlay', enabled: true, name: 'Scripture Studio', mode: 'overlay', res: '1080p', fps: '30', bg: 'transparent' },
    { id: 'screen', enabled: false, name: 'Scripture Studio Screen', mode: 'screen', res: '1080p', fps: '30', bg: 'theme' },
  ],
  groups: '',
  lan: false,
  openAtLogin: false,
  showPanelOnStart: true,
};

const clean = s => String(s || '').replace(/[^\w .()\-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 48);

class Settings {
  constructor(dir) { this.file = path.join(dir, 'settings.json'); this.data = this._load(); }
  _load() {
    let d = {};
    try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* first run */ }
    const out = Object.assign({}, JSON.parse(JSON.stringify(DEFAULTS)), d);
    out.outputs = DEFAULTS.outputs.map(def => Object.assign({}, def, (d.outputs || []).find(o => o.id === def.id) || {}));
    return out;
  }
  save() { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); }
  output(id) { return this.data.outputs.find(o => o.id === id); }
  updateOutput(id, patch) {
    const o = this.output(id);
    if (!o) return null;
    for (const k of ['enabled', 'name', 'res', 'fps', 'bg']) if (patch[k] !== undefined) o[k] = k === 'name' ? (clean(patch.name) || o.name) : patch[k];
    this.save();
    return o;
  }
}

module.exports = { Settings, DEFAULTS, cleanName: clean };
