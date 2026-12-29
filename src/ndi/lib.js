// NDI® runtime binding (loaded at run time with koffi — no compiler needed).
// The NDI runtime ships inside the app (resources/ndi). If it is missing, an installed NDI Tools / Runtime is used.
// NDI® is a registered trademark of Vizrt NDI AB.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const FOURCC = s => (s.charCodeAt(0) | (s.charCodeAt(1) << 8) | (s.charCodeAt(2) << 16) | (s.charCodeAt(3) << 24)) >>> 0;
const FOURCC_BGRA = FOURCC('BGRA');
const FOURCC_BGRX = FOURCC('BGRX');
const TIMECODE_SYNTH = 9223372036854775807n; // INT64_MAX: let NDI make the timecode

function globDir(dir, re) {
  try { return fs.readdirSync(dir).filter(f => re.test(f)).map(f => path.join(dir, f)); } catch { return []; }
}

/** Every place an NDI runtime may live on this computer, most likely first. */
function candidatePaths(platform = process.platform, env = process.env) {
  const out = [];
  // 1) the copy bundled with the app (put there by the installer build)
  const res = env.SS_RESOURCES || process.resourcesPath;
  if (res) {
    if (platform === 'win32') out.push(path.join(res, 'ndi', 'Processing.NDI.Lib.x64.dll'));
    else if (platform === 'darwin') out.push(path.join(res, 'ndi', 'libndi.dylib'));
    else out.push(path.join(res, 'ndi', 'libndi.so.6'));
  }
  if (platform === 'win32') {
    const dll = process.arch === 'ia32' ? 'Processing.NDI.Lib.x86.dll' : 'Processing.NDI.Lib.x64.dll';
    for (const v of ['NDI_RUNTIME_DIR_V6', 'NDI_RUNTIME_DIR_V5', 'NDI_RUNTIME_DIR_V4']) if (env[v]) out.push(path.join(env[v], dll));
    const pf = env.ProgramFiles || 'C:\\Program Files';
    for (const sub of ['NDI\\NDI 6 Runtime\\v6', 'NDI\\NDI 6 Tools\\Runtime', 'NDI\\NDI 5 Runtime\\v5', 'NDI\\NDI 6 SDK\\Bin\\x64', 'NDI\\NDI 5 SDK\\Bin\\x64']) out.push(path.join(pf, sub, dll));
    out.push(dll); // on PATH
  } else if (platform === 'darwin') {
    for (const v of ['NDI_RUNTIME_DIR_V6', 'NDI_RUNTIME_DIR_V5']) if (env[v]) out.push(path.join(env[v], 'libndi.dylib'));
    out.push('/usr/local/lib/libndi.dylib', '/usr/local/lib/libndi_advanced.dylib', '/opt/homebrew/lib/libndi.dylib',
      '/Library/NDI SDK for Apple/lib/macOS/libndi.dylib', '/Library/NDI Advanced SDK for Apple/lib/macOS/libndi_advanced.dylib');
    out.push(...globDir('/usr/local/lib', /^libndi.*\.dylib$/));
    for (const app of globDir('/Applications', /^NDI.*\.app$/)) out.push(...globDir(path.join(app, 'Contents/Frameworks'), /^libndi.*\.dylib$/));
    for (const d of globDir('/Applications', /^NDI/)) for (const app of globDir(d, /\.app$/)) out.push(...globDir(path.join(app, 'Contents/Frameworks'), /^libndi.*\.dylib$/));
  } else {
    for (const v of ['NDI_RUNTIME_DIR_V6', 'NDI_RUNTIME_DIR_V5']) if (env[v]) out.push(path.join(env[v], 'libndi.so.6'), path.join(env[v], 'libndi.so'));
    out.push('/usr/lib/libndi.so.6', '/usr/local/lib/libndi.so.6', '/usr/lib/libndi.so', '/usr/local/lib/libndi.so', 'libndi.so.6', 'libndi.so');
  }
  return [...new Set(out)];
}

function downloadUrl() { return 'https://ndi.video/tools/'; }

/**
 * Loads the NDI runtime. Returns an object with plain JS functions, or throws with a friendly message.
 * @param {object} [o]
 * @param {object} [o.koffi] koffi module (injected for tests)
 * @param {string[]} [o.paths]
 */
function load(o = {}) {
  const koffi = o.koffi || require('koffi');
  const paths = o.paths || candidatePaths();
  let lib = null, libPath = null, lastErr = null;
  for (const p of paths) {
    if (path.isAbsolute(p) && !fs.existsSync(p)) continue;
    try { lib = koffi.load(p); libPath = p; break; } catch (e) { lastErr = e; }
  }
  if (!lib) {
    const err = new Error('The NDI engine could not be loaded. Reinstall Scripture Studio NDI Pro, or install the free "NDI Tools" from ndi.video, then restart the app.');
    err.code = 'NDI_NOT_FOUND'; err.cause = lastErr; throw err;
  }

  const SendCreate = koffi.struct('NDIlib_send_create_t', {
    p_ndi_name: 'const char *', p_groups: 'const char *', clock_video: 'bool', clock_audio: 'bool',
  });
  const VideoFrame = koffi.struct('NDIlib_video_frame_v2_t', {
    xres: 'int', yres: 'int', FourCC: 'uint32_t', frame_rate_N: 'int', frame_rate_D: 'int',
    picture_aspect_ratio: 'float', frame_format_type: 'int', timecode: 'int64_t',
    p_data: 'void *', line_stride_in_bytes: 'int', p_metadata: 'const char *', timestamp: 'int64_t',
  });
  const Tally = koffi.struct('NDIlib_tally_t', { on_program: 'bool', on_preview: 'bool' });
  const Source = koffi.struct('NDIlib_source_t', { p_ndi_name: 'const char *', p_url_address: 'const char *' });

  const f = {
    initialize: lib.func('bool NDIlib_initialize()'),
    version: (() => { try { return lib.func('const char * NDIlib_version()'); } catch { return () => ''; } })(),
    send_create: lib.func('void * NDIlib_send_create(const NDIlib_send_create_t * p)'),
    send_destroy: lib.func('void NDIlib_send_destroy(void * p)'),
    send_video: lib.func('void NDIlib_send_send_video_v2(void * p, const NDIlib_video_frame_v2_t * f)'),
    connections: lib.func('int NDIlib_send_get_no_connections(void * p, uint32_t timeout)'),
    tally: lib.func('bool NDIlib_send_get_tally(void * p, _Out_ NDIlib_tally_t * t, uint32_t timeout)'),
    source_name: (() => { try { return lib.func('const NDIlib_source_t * NDIlib_send_get_source_name(void * p)'); } catch { return null; } })(),
  };

  if (!f.initialize()) {
    const err = new Error('The NDI runtime could not start on this computer (CPU not supported?).');
    err.code = 'NDI_INIT_FAILED'; throw err;
  }

  // Pixels are drawn into a normal JS buffer and copied into native memory just before each send.
  // (koffi.view() makes an "external" ArrayBuffer, which Electron's V8 memory cage forbids → the app aborted.)
  let memcpy = null;
  try {
    const libc = koffi.load(process.platform === 'win32' ? 'msvcrt.dll' : process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
    memcpy = libc.func('void *memcpy(void *dst, const void *src, size_t n)');
  } catch { memcpy = null; }
  const native = typeof koffi.alloc === 'function' && !!memcpy;

  return {
    path: libPath,
    version: String(f.version() || ''),

    /** Allocates a pixel buffer NDI can read directly. Returns {ptr, view:Uint8Array} */
    allocFrame(bytes) {
      const view = new Uint8Array(bytes);
      if (native) { try { return { ptr: koffi.alloc('uint8_t', bytes), view, bytes, copy: true }; } catch { /* fall back */ } }
      return { ptr: view, view, bytes };
    },
    freeFrame(fr) { if (fr && fr.copy && fr.ptr && typeof koffi.free === 'function') { try { koffi.free(fr.ptr); } catch { /* already freed */ } } },

    createSender(name, groups) {
      const s = f.send_create({ p_ndi_name: name, p_groups: groups || null, clock_video: true, clock_audio: false });
      if (!s) throw new Error('Could not create the NDI source "' + name + '"');
      return s;
    },
    destroySender(s) { if (s) f.send_destroy(s); },

    /** Synchronous send. With clock_video it also paces to the frame rate. */
    sendVideo(s, fr, w, h, fpsN, fpsD, opaque) {
      if (fr.copy) memcpy(fr.ptr, fr.view, fr.bytes);
      f.send_video(s, {
        xres: w, yres: h, FourCC: opaque ? FOURCC_BGRX : FOURCC_BGRA, frame_rate_N: fpsN, frame_rate_D: fpsD,
        picture_aspect_ratio: w / h, frame_format_type: 1, timecode: TIMECODE_SYNTH,
        p_data: fr.ptr, line_stride_in_bytes: w * 4, p_metadata: null, timestamp: 0n,
      });
    },
    connections(s) { return f.connections(s, 0); },
    tally(s) { const t = {}; f.tally(s, t, 0); return { program: !!t.on_program, preview: !!t.on_preview }; },
    sourceName(s) {
      if (!f.source_name) return '';
      try { const p = f.source_name(s); if (!p) return ''; if (typeof p === 'object' && 'p_ndi_name' in p) return p.p_ndi_name || ''; return koffi.decode(p, Source).p_ndi_name || ''; } catch { return ''; }
    },
  };
}

module.exports = { load, candidatePaths, downloadUrl, FOURCC_BGRA, FOURCC_BGRX, hostname: () => os.hostname() };
