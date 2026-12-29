// Runs after each app is packed, before the .dmg / Setup.exe is made.
// Mac, when no Apple Developer ID is set up yet: give the app an "ad-hoc" signature. Apple silicon Macs refuse to open apps with no
// signature at all; with this, buyers only see the normal "Open Anyway" step the first time.
// (A paid Apple Developer ID later removes that step too.)
'use strict';
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  if (process.env.CSC_LINK) return;
  if (/universal-(x64|arm64)-temp/.test(context.appOutDir)) return;   // one-architecture halves of the universal app: sign the joined app only          // a real Apple Developer ID is set: electron-builder signs + notarizes instead
  const app = fs.readdirSync(context.appOutDir).find(f => f.endsWith('.app'));
  if (!app) return;
  const p = path.join(context.appOutDir, app);
  try { execFileSync('xattr', ['-cr', p]); } catch { /* fine */ }
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', p], { stdio: 'inherit' });
  console.log('  • ad-hoc signed', app);
};
