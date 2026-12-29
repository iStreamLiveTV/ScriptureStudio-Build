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
    try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch { try { d = JSON.parse(fs.readFileSync(this.file + '.bak', 'utf8')); } catch { /* first run */ } }   // damaged file → last good copy
    if (!d || typeof d !== 'object' || Array.isArray(d)) d = {};
    const out = Object.assign({}, JSON.parse(JSON.stringify(DEFAULTS)), d);
    out.outputs = DEFAULTS.outputs.map(def => Object.assign({}, def, (d.outputs || []).find(o => o.id === def.id) || {}));
    return out;
  }
  /** Safe save: write a temp file, keep the last good copy as .bak, then swap — a power cut can't leave a broken file. */
  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      try { if (fs.existsSync(this.file)) fs.copyFileSync(this.file, this.file + '.bak'); } catch { /* keep going */ }
      fs.renameSync(tmp, this.file);
    } catch (e) { try { console.error('[Scripture Studio] could not save settings:', e.message); } catch { /* ignore */ } }
  }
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
