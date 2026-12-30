// Scripture Studio NDI Pro — main process.
// Made by David M · iStream Live (istreamlive.net)
'use strict';
const { app, BrowserWindow, ipcMain, shell, Tray, Menu, nativeImage, net, session, dialog, clipboard, utilityProcess, powerSaveBlocker } = require('electron');
const path = require('path');
const config = require('./config');
const { Bridge } = require('./bridge');
const { Coffee } = require('./coffee');
const { License } = require('./license');
const { createNotifier } = require('./notify');
const { Settings } = require('./settings');
const { NdiOutput } = require('./ndi/output');
const netinfo = require('./netinfo');
const ndiLib = require('./ndi/lib');

const ROOT = path.join(__dirname, '..');
const ICON = path.join(ROOT, 'build', config.edition === 'free' ? 'icon-free.png' : 'icon.png');
let license, settings, bridge, tray;
let panelWin = null, consoleWin = null, activateWin = null;
const outputs = new Map();
let quitting = false, forceQuit = false;
// Keep the Mac/PC from napping or throttling while NDI outputs are on (screen can still sleep).
let keepAwake = -1;
function updateKeepAwake() {
  const on = [...outputs.values()].some(o => o.status && o.status.running);
  if (on && keepAwake < 0) keepAwake = powerSaveBlocker.start('prevent-app-suspension');
  else if (!on && keepAwake >= 0) { try { powerSaveBlocker.stop(keepAwake); } catch { /* ignore */ } keepAwake = -1; }
}

// One-click unlock: scripturestudio://activate?code=SS-XXXX-XXXX-XXXX (from the download page)
const SCHEME = 'scripturestudio';
let pendingCode = null;
function codeFromUrl(u) { try { const x = new URL(String(u)); if (x.protocol === SCHEME + ':') return x.searchParams.get('code'); } catch { /* not a link */ } return null; }
if (config.edition === 'free') {
  if (process.defaultApp && process.argv.length >= 2) app.setAsDefaultProtocolClient(SCHEME, process.execPath, [path.resolve(process.argv[1])]);
  else app.setAsDefaultProtocolClient(SCHEME);
  pendingCode = process.argv.map(codeFromUrl).find(Boolean) || null;           // Windows: link opened the app
  app.on('open-url', (e, u) => { e.preventDefault(); const c = codeFromUrl(u); if (c) oneClick(c); });   // Mac
}
async function oneClick(code) {
  if (!license) { pendingCode = code; return; }
  const a = await license.activate(code);
  if (a.ok) { if (!panelWin) { startApp({ state: 'active', license: a.license }); if (activateWin) { activateWin.removeAllListeners('closed'); activateWin.close(); activateWin = null; } } }
  else if (!panelWin) showActivation(a.reason);
  else dialog.showMessageBox(panelWin, { type: 'info', message: a.reason || 'Could not unlock.' });
}

// Keep rendering at full speed in the background.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');   // videos may start with sound on the projector

if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', (_e, argv) => { const c = (argv || []).map(codeFromUrl).find(Boolean); if (c) oneClick(c); (panelWin || consoleWin || activateWin)?.show(); (panelWin || consoleWin || activateWin)?.focus(); });

app.setName(config.productName);
app.setAboutPanelOptions?.({
  applicationName: config.productName, applicationVersion: config.version,
  copyright: '© 2026 David M · iStream Live. NDI® is a registered trademark of Vizrt NDI AB.', website: config.support.website,
});

// ───────────────────────── start-up ─────────────────────────
app.whenReady().then(async () => {
  const fetchFn = (u, o) => net.fetch(u, o);
  license = new License({ dir: app.getPath('userData'), config, fetch: fetchFn, notify: createNotifier({ config, fetch: fetchFn }) });
  settings = new Settings(app.getPath('userData'));
  setupIpc();
  if (config.edition === 'free') license = new Coffee({ dir: app.getPath('userData'), config, fetch: fetchFn });   // free app: unlocked by Buy Me a Coffee, no NDI
  // Owner copy: until a Gumroad product ID is set in src/config.js, the NDI Pro app is David's own copy and needs no key.
  if (config.edition !== 'free' && /REPLACE_WITH/.test(config.gumroad.productId)) return startApp({ state: 'active', warning: 'Owner copy — no license needed (set the Gumroad product ID before selling)' });
  const r = await license.check();
  if (r.state !== 'active' && pendingCode) { const a = await license.activate(pendingCode); pendingCode = null; if (a.ok) return startApp({ state: 'active', license: a.license }); return showActivation(a.reason); }
  if (r.state === 'active') return startApp(r);
  showActivation(r.reason || '');
});

app.on('window-all-closed', () => { if (config.edition === 'free') app.quit(); /* Pro keeps running in the tray */ });
app.on('before-quit', async e => {
  if (quitting) return;
  e.preventDefault();
  // Live safety: ask before quitting while a YoloBox / vMix / OBS is receiving our NDI.
  const watching = [...outputs.values()].reduce((n, o) => n + ((o.status && o.status.connections) || 0), 0);
  if (watching > 0 && !forceQuit) {
    const r = await dialog.showMessageBox({ type: 'warning', buttons: ['Keep running', 'Quit anyway'], defaultId: 0, cancelId: 0,
      message: 'Scripture Studio is live', detail: watching + ' device' + (watching > 1 ? 's are' : ' is') + ' receiving your NDI right now. Quit anyway?' });
    if (r.response !== 1) return;
  }
  quitting = true;
  await Promise.all([...outputs.values()].map(o => o.stop()));
  if (bridge) await bridge.stop();
  app.exit(0);
});
app.on('activate', () => { if (panelWin) panelWin.show(); else if (activateWin) activateWin.show(); });

function showActivation(reason) {
  if (activateWin) { activateWin.show(); return; }
  activateWin = new BrowserWindow({
    width: 560, height: 640, resizable: false, title: config.productName, icon: ICON, backgroundColor: '#0b0d14', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  activateWin.setMenuBarVisibility(false);
  activateWin.loadFile(path.join(__dirname, 'ui', 'activate.html'), { query: { reason } });
  activateWin.once('ready-to-show', () => activateWin.show());
  activateWin.on('closed', () => { activateWin = null; if (!panelWin) app.quit(); });
}

async function startApp(lic) {
  try { return await startAppInner(lic); }
  catch (e) {
    dialog.showErrorBox(config.productName + ' could not start', (e && e.message) || String(e));
    forceQuit = true; app.quit();
  }
}
async function startAppInner(lic) {
  bridge = new Bridge({ webRoot: path.join(ROOT, 'web'), firstPort: config.bridge.firstPort, lastPort: config.bridge.lastPort, lan: settings.data.lan, dataDir: app.getPath('userData') });
  try { await bridge.start(); }
  catch (e) { dialog.showErrorBox(config.productName, 'Could not start the local server: ' + e.message); app.quit(); return; }

  setupPermissions();
  buildMenu();
  createTray();
  if (config.edition !== 'free') for (const s of settings.data.outputs) {
    const o = new NdiOutput({ settings: s, groups: settings.data.groups, displayUrl, createWindow: createOffscreen, forkHost: forkNdiHost });
    o.on('status', () => pushStatus());
    outputs.set(s.id, o);
    if (s.enabled) o.start();
  }
  if (settings.data.showPanelOnStart !== false) openPanel();
  if (config.edition !== 'free') openConsole(); else if (settings.data.showPanelOnStart === false) openPanel();
  setInterval(() => { pushStatus(); updateKeepAwake(); }, 1000);
  if (lic && lic.warning) consoleWin?.webContents.once('did-finish-load', () => consoleWin.webContents.send('toast', lic.warning));
  setTimeout(checkForUpdate, 8000); setInterval(checkForUpdate, 6 * 3600 * 1000);
}

// ───────────────────────── updates ─────────────────────────
// Asks the coffee server which version is newest. If it is newer, offers a one-click download:
// the server checks this computer's unlock code and gives a fresh one-time download link.
const cmpVer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1; } return 0; };
let updateAsking = false;
async function checkForUpdate(manual) {
  const server = config.coffee && config.coffee.serverUrl;
  if (!server || updateAsking) return;
  try {
    const r = await net.fetch(server + '?api=version&edition=' + config.edition + '&v=' + config.version, { cache: 'no-store' });
    const j = await r.json();
    const latest = j && (config.edition === 'free' ? j.free : j.pro) || (j && j.version);
    if (!latest || cmpVer(latest, config.version) <= 0) { if (manual === true) dialog.showMessageBox(panelWin || consoleWin, { type: 'info', message: `You have the newest version (${config.version}).` }); return; }
    if (manual !== true && settings.data.skipVersion === latest) return;
    let code = '';
    try { const d = license && license.load && license.load(); if (d && d.code && !d.owner) code = d.code; } catch { /* none */ }
    updateAsking = true;
    const res = await dialog.showMessageBox(panelWin || consoleWin, {
      type: 'info', buttons: ['Download update', 'Later', 'Skip this version'], defaultId: 0, cancelId: 1,
      message: `${config.productName} ${latest} is ready`,
      detail: (j.notes ? j.notes + '\n\n' : '') + 'Install it over this one — your songs, pictures, videos, settings and unlock code stay.',
    });
    updateAsking = false;
    if (res.response === 0) shell.openExternal(server + '?u=' + encodeURIComponent(code) + '&ed=' + config.edition);
    if (res.response === 2) { settings.data.skipVersion = latest; settings.save(); }
  } catch (e) { updateAsking = false; if (manual === true) dialog.showMessageBox(panelWin || consoleWin, { type: 'info', message: 'Could not check for updates. Check the internet and try again.' }); }
}


function base() { return `http://127.0.0.1:${bridge.port}`; }
function displayUrl(s) {
  if (s.mode === 'screen') return `${base()}/display?projector&app=ndi-screen`;  // own row in the panel's Outputs tab
  const bg = s.bg && s.bg !== 'transparent' ? `&bg=${encodeURIComponent(s.bg)}` : '';
  return `${base()}/display?app=ndi${bg}`;
}

// Each NDI output sends from its own background process: a problem inside the NDI engine can't close the app.
const NDI_HOST = path.join(__dirname, 'ndi', 'sender-host.js').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
function forkNdiHost() { return utilityProcess.fork(NDI_HOST, [], { serviceName: 'Scripture Studio NDI', stdio: 'ignore' }); }

// Last line of defence: log unexpected errors instead of closing the app in the middle of a service.
process.on('uncaughtException', e => { try { console.error('[Scripture Studio] unexpected error:', e); } catch { /* ignore */ } });
process.on('unhandledRejection', e => { try { console.error('[Scripture Studio] unhandled promise:', e); } catch { /* ignore */ } });

// Offscreen renderer that feeds an NDI output.
function createOffscreen(w, h, fps, url, onPaint) {
  const win = new BrowserWindow({
    show: false, width: w, height: h, frame: false, transparent: true, backgroundColor: '#00000000',
    useContentSize: true, enableLargerThanScreen: true,
    webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true, sandbox: true },
  });
  win.webContents.setFrameRate(fps);
  win.webContents.on('paint', (_e, _dirty, image) => onPaint(image));
  win.webContents.on('render-process-gone', () => setTimeout(() => { if (!win.isDestroyed()) win.loadURL(url); }, 1000));
  win.loadURL(url);
  return {
    close: () => { if (!win.isDestroyed()) win.destroy(); },
    setSize: (a, b) => { if (!win.isDestroyed()) win.setContentSize(Math.max(1, a), Math.max(1, b)); },
    getSize: () => win.getContentSize(),
  };
}

function setupPermissions() {
  const allow = new Set(['window-management', 'fullscreen', 'clipboard-sanitized-write', 'clipboard-read']);
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(allow.has(perm)));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => allow.has(perm));
}

function openPanel() {
  if (panelWin) { panelWin.show(); panelWin.focus(); return; }
  panelWin = new BrowserWindow({
    width: 1400, height: 880, minWidth: 980, minHeight: 620, title: config.productName, icon: ICON, backgroundColor: '#0b0d14', show: false,
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  panelWin.loadURL(base() + (config.edition === 'free' ? '/?app=1' : '/?pro=1'));
  panelWin.once('ready-to-show', () => panelWin.show());
  panelWin.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(base()) || url === 'about:blank') {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, backgroundColor: '#000000', icon: ICON, title: 'Scripture Studio — Screen' } };
    }
    shell.openExternal(url); return { action: 'deny' };
  });
  panelWin.on('close', e => { if (!quitting && config.edition !== 'free') { e.preventDefault(); panelWin.hide(); } });
  panelWin.on('closed', () => { panelWin = null; });
}

function openConsole() {
  if (consoleWin) { consoleWin.show(); consoleWin.focus(); return; }
  consoleWin = new BrowserWindow({
    width: 980, height: 760, minWidth: 820, minHeight: 600, title: 'NDI Output — ' + config.productName, icon: ICON, backgroundColor: '#0b0d14', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  consoleWin.setMenuBarVisibility(false);
  consoleWin.loadFile(path.join(__dirname, 'ui', 'output.html'));
  consoleWin.once('ready-to-show', () => consoleWin.show());
  consoleWin.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  consoleWin.on('close', e => { if (!quitting) { e.preventDefault(); consoleWin.hide(); } });
  consoleWin.on('closed', () => { consoleWin = null; });
}

// ───────────────────────── status ─────────────────────────
function snapshot() {
  const outs = settings.data.outputs.map(s => {
    const st = outputs.get(s.id)?.status || {};
    return Object.assign({}, s, { status: st, displayUrl: bridge ? displayUrl(s) : '' });
  });
  const nets = netinfo.listNetworks();
  return {
    product: config.productName, version: config.version, platform: process.platform,
    bridge: bridge ? { port: bridge.port, lan: bridge.lan, local: base(), lanUrls: nets.map(n => `http://${n.address}:${bridge.port}/display`) } : null,
    outputs: outs, groups: settings.data.groups, openAtLogin: settings.data.openAtLogin,
    networks: nets, ndiNetwork: netinfo.getNdiNetwork(), ndiConfigPath: netinfo.ndiConfigPath(),
    ndiDownload: ndiLib.downloadUrl(), hostname: require('os').hostname(),
    license: config.edition === 'free' ? null : (license.load() ? license.publicInfo(license.load()) : null),
    support: config.support,
  };
}

let lastTray = '';
function pushStatus() {
  if (!bridge) return;
  const snap = snapshot();
  if (consoleWin && !consoleWin.isDestroyed()) consoleWin.webContents.send('status', snap);
  const live = snap.outputs.filter(o => o.enabled && o.status.running);
  const viewers = live.reduce((a, o) => a + (o.status.connections || 0), 0);
  const onAir = live.some(o => o.status.tally && o.status.tally.program);
  const t = onAir ? '● ON AIR' : viewers ? `● ${viewers} receiver${viewers > 1 ? 's' : ''}` : live.length ? '○ Ready' : '○ Off';
  if (tray && t !== lastTray) { lastTray = t; tray.setToolTip(`${config.productName} — ${t}`); if (process.platform === 'darwin') tray.setTitle(' ' + t.replace(/^. /, '')); }
}

function createTray() {
  try {
    const img = nativeImage.createFromPath(ICON).resize({ width: 18, height: 18 });
    tray = new Tray(img);
    const free = config.edition === 'free';
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Control Panel', click: openPanel },
      ...(free ? [{ label: 'Copy display link (OBS · vMix · Ecamm)', click: () => clipboard.writeText(base().replace('127.0.0.1', 'localhost') + '/display') }]
               : [{ label: 'NDI Output', click: openConsole }]),
      { type: 'separator' },
      { label: 'Quit ' + config.productName, click: () => app.quit() },
    ]));
    tray.on('click', () => (free ? openPanel() : openConsole()));
  } catch { /* tray not available */ }
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { label: 'Window', submenu: [
      { label: 'Control Panel', accelerator: 'CmdOrCtrl+1', click: openPanel },
      ...(config.edition === 'free' ? [{ label: 'Copy display link (OBS · vMix · Ecamm)', accelerator: 'CmdOrCtrl+L', click: () => clipboard.writeText(base().replace('127.0.0.1', 'localhost') + '/display') }]
                                    : [{ label: 'NDI Output', accelerator: 'CmdOrCtrl+2', click: openConsole }]),
      { label: 'Open Control Panel in Browser', click: () => shell.openExternal(base() + '/') },
      { type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }, { role: 'minimize' }, { role: 'togglefullscreen' },
    ] },
    { role: 'help', submenu: [
      ...(config.edition === 'free' ? [{ label: 'Get Scripture Studio NDI Pro', click: () => shell.openExternal(config.gumroad.buyUrl) }] : []),
      { label: 'Check for updates…', click: () => checkForUpdate(true) },
      { label: 'iStream Live website', click: () => shell.openExternal(config.support.website) },
    ] },
  ]));
}

// ───────────────────────── IPC ─────────────────────────
function setupIpc() {
  ipcMain.handle('license:activate', async (_e, key) => {
    const r = await license.activate(key);
    if (r.ok) { setTimeout(() => { startApp(); if (activateWin) { activateWin.removeAllListeners('closed'); activateWin.close(); activateWin = null; } }, 900); }
    return r;
  });
  ipcMain.handle('license:buy', () => shell.openExternal(config.edition === 'free' ? config.coffee.buyUrl : config.gumroad.buyUrl));
  ipcMain.handle('license:deactivate', async () => {
    const c = await dialog.showMessageBox(consoleWin, { type: 'question', buttons: ['Deactivate', 'Cancel'], defaultId: 1, message: 'Remove the license from this computer?', detail: 'You will need your key to use Scripture Studio NDI Pro here again.' });
    if (c.response !== 0) return false;
    license.deactivate(); app.relaunch(); app.quit(); return true;
  });
  ipcMain.handle('app:info', () => ({ product: config.productName, edition: config.edition, version: config.version, buyUrl: config.edition === 'free' ? config.coffee.buyUrl : config.gumroad.buyUrl, support: config.support, platform: process.platform }));
  ipcMain.handle('status:get', () => bridge ? snapshot() : null);
  ipcMain.handle('output:update', async (_e, id, patch) => {
    const s = settings.updateOutput(id, patch);
    const o = outputs.get(id);
    if (s && o) await o.update(s);
    pushStatus();
    return true;
  });
  ipcMain.handle('groups:set', async (_e, g) => {
    settings.data.groups = String(g || '').replace(/[^\w ,\-]/g, '').slice(0, 120); settings.save();
    for (const [id, o] of outputs) await o.update(settings.output(id), settings.data.groups);
    return true;
  });
  ipcMain.handle('lan:set', async (_e, on) => { settings.data.lan = !!on; settings.save(); await bridge.setLan(!!on); pushStatus(); return true; });
  ipcMain.handle('login:set', (_e, on) => { settings.data.openAtLogin = !!on; settings.save(); app.setLoginItemSettings({ openAtLogin: !!on }); return true; });
  ipcMain.handle('ndinet:set', async (_e, v) => {
    const r = netinfo.setNdiNetwork(v);
    if (r.ok) {
      const c = await dialog.showMessageBox(consoleWin, { type: 'info', buttons: ['Restart now', 'Later'], message: 'Network settings saved', detail: 'Restart Scripture Studio NDI Pro (and other NDI apps on this computer) to use them.' });
      if (c.response === 0) { app.relaunch(); app.quit(); }
    }
    return r;
  });
  ipcMain.handle('open:panel', () => openPanel());
  ipcMain.handle('open:external', (_e, url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });
  ipcMain.handle('copy', (_e, text) => { clipboard.writeText(String(text)); return true; });
}
