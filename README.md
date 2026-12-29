# Scripture Studio + Scripture Studio NDI Pro — guide

Made by David M · iStream Live. One project that builds the free **Scripture Studio** app and the paid **NDI Pro** app ($29, Gumroad), for Mac and Windows.

## What it does
- Turns the Scripture Studio display into **NDI sources on the local network** that YoloBox, vMix, Ecamm Live, OBS (DistroAV), TriCaster, Wirecast and ProPresenter can find automatically.
- **Overlay output**: lower thirds with a transparent (alpha) background. You can also send it with a green, blue or black background instead.
- **Screen output**: a full-screen look for LED walls, TVs and projectors fed by NDI.
- **Formats:** 720p, 1080p, 1440p or 4K, at 25, 29.97, 30, 50, 59.94 or 60 fps. Frame pacing is steady, and frames are only sent while a receiver is connected.
- **Status:** tally (ON AIR / PREVIEW), receiver count and live fps.
- **Network:** shows this computer's network addresses. You can pick which network NDI uses, set a Discovery Server and NDI groups, and optionally let other computers load the display URL.
- **License:** Gumroad keys, **one computer per key**. A second computer is refused. The key is checked again every 7 days, with 30 days of offline grace. Refunded or disputed purchases are locked.
- **Alerts to your phone** (free ntfy app) on every activation, every blocked share attempt and every locked refund.
- Runs on **Mac** (Intel and Apple silicon, as separate downloads) and **Windows** (64-bit).

## Two apps from this one project
| App | Who | What |
|---|---|---|
| **Scripture Studio** (free) | everyone | Control panel, projector / second screen, OBS · vMix · Ecamm links, songs, pictures, timers, New Year show. Bridge built in. |
| **Scripture Studio NDI Pro** ($29) | buyers | Everything above **plus NDI built in** (YoloBox, vMix, TriCaster…), Gumroad key, one computer per key. |

Both install like normal apps — **no Terminal, no scripts, no OBS, no plug-ins, no NDI Tools**:
- **Mac:** open the `.dmg` → drag the app to **Applications**. (One `.dmg` for Apple silicon, one for Intel.)
- **Windows:** run the `Setup.exe` → Next → Install. Desktop and Start-menu shortcuts are made.

The NDI engine (NDI® runtime) is packed inside the Pro app by the build.

## Getting the installers — no Terminal (GitHub does the building)
1. Make a free account on **github.com** → **New repository** (Private) → name it `scripture-studio`.
2. On the new repository page: **uploading an existing file** → drag in *everything inside this folder*
   (including the `.github` folder — on Mac press ⌘⇧. in the file window to see it) → **Commit changes**.
3. Open the **Actions** tab → **Build installers** → **Run workflow** → **Run workflow**.
4. Wait about 15 minutes for the green tick. Open the run and download at the bottom:
   - **Mac installers** → `Scripture-Studio-…-Mac-arm64.dmg`, `…-Mac-x64.dmg`, `Scripture-Studio-NDI-Pro-…-Mac-arm64.dmg`, `…-Mac-x64.dmg`
   - **Windows installers** → `Scripture-Studio-…-Windows-Setup.exe`, `Scripture-Studio-NDI-Pro-…-Windows-Setup.exe`
5. Upload the **NDI Pro** files to Gumroad, and share the free **Scripture Studio** files wherever you like.

Next time you change something, upload the changed files and press **Run workflow** again.

## Before you sell (one time)
1. Create the Gumroad product: $29, with **"Generate a unique license key per sale"** turned on.
2. Put the product's **product_id** in `src/config.js` → `gumroad.productId` (edit it right on github.com with the ✏️ pencil), and set `gumroad.buyUrl`.
3. Build the installers (above) and upload them to the Gumroad product.
4. Test it like a buyer: make a 100%-off discount code, "buy" with it, install, activate with the key from the receipt.

## Opening with no warnings (signing) — for both apps
Mac and Windows only trust apps that are signed by a known developer. The build signs both apps
by itself as soon as you add your signing details on GitHub (repository → **Settings → Secrets and
variables → Actions → New repository secret**). Nothing else changes.

**Mac — Apple Developer Program ($99 a year)**
1. Join at developer.apple.com/programs (as an individual).
2. In your developer account, create a **Developer ID Application** certificate and export it as a `.p12` file with a password.
3. At appleid.apple.com → Sign-In and Security → **App-Specific Passwords**, make one.
4. Add these secrets: `MAC_CERT_P12_BASE64` (the .p12 file as base64 text — base64.guru/converter/encode/file does it in the browser),
   `MAC_CERT_PASSWORD`, `APPLE_ID` (your Apple ID email), `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` (10 characters, in Membership details).
Result: the apps are signed and notarized by Apple. Customers double-click and they open — no System Settings, no "Open Anyway".

**Windows — Azure Artifact Signing (Microsoft, about $9.99 a month)**
1. Create an Azure account → **Artifact Signing** → create a signing account, verify your identity (individuals in the USA are accepted), and create a **Public Trust** certificate profile.
2. Create an App registration with a client secret and give it the "Artifact Signing Certificate Profile Signer" role.
3. Add these secrets: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_PUBLISHER_NAME` (your name exactly as verified),
   `AZURE_SIGNING_ENDPOINT` (e.g. https://eus.codesigning.azure.net), `AZURE_SIGNING_ACCOUNT`, `AZURE_CERT_PROFILE`.
Result: Setup.exe shows **David M / iStream Live** as the publisher instead of "Unknown publisher".

Until these are added, the apps still build and work, but each computer shows the usual first-time warning.

## Project layout
| Path | What |
|---|---|
| `src/main.js` | App start-up, windows, tray, IPC |
| `src/license.js` | Gumroad activation, machine binding, re-check, grace period |
| `src/bridge.js` | Local web server (panel, display, live state relay) |
| `src/ndi/lib.js` | NDI runtime binding (koffi, loaded at run time; no compiler needed) |
| `src/ndi/output.js` | Offscreen renderer → shared memory → sender worker |
| `src/ndi/sender-worker.js` | NDI send loop (clock_video pacing, tally, connections) |
| `src/ndi/frames.js` | Lock-free triple buffer, premultiplied → straight alpha |
| `src/netinfo.js` | Network list, NDI config file (Discovery Server, adapter) |
| `src/ui/` | Activation window and NDI Output console |
| `web/` | Scripture Studio panel + display (used by both apps) |
| `build-free.json` | Settings for the free **Scripture Studio** installers |
| `build/afterPack.js` | Signs the Mac apps (ad-hoc) so Apple silicon Macs can open them |
| `.github/workflows/build-installers.yml` | Builds all installers on GitHub (Mac + Windows) |
| `vendor/ndi/` | The NDI runtime is put here by the build |
| `test/` | `npm test` — bridge, license, frames, sender (with a fake NDI), config |

## Run from source (for development)
```
npm install
npm start
```

## Notes
- **NDI runtime:** the build downloads the official NDI SDK from ndi.video and packs its runtime file inside the Pro app (NDI SDK license; notice in `vendor/NDI-NOTICE.txt`). If that download ever fails, the app still works with an installed NDI Tools. Keep the "NDI® is a registered trademark of Vizrt NDI AB" notice in the app and on the product page.
- **Unsigned builds:** buyers see one warning the first time they open the app:
  - Mac: System Settings → Privacy & Security → **Open Anyway**.
  - Windows: SmartScreen → **More info → Run anyway**.
  
  An Apple Developer ID ($99/yr) plus notarization, and a Windows code-signing certificate, remove these warnings later.
- **Activations:** one computer per key (`maxActivations: 1`). Reinstalling the app on the same computer keeps working, because the license is stored locally. A new computer (or an erased Mac) needs a reset: run **License Admin (Mac).command** → option 2. Gumroad counts activations but can't tell computers apart, so a computer whose key was moved keeps working until you disable the key.
- **Alerts:** install the free **ntfy** app on your phone and subscribe to the topic in `src/config.js` (`notify.ntfyTopic`). Purchases: turn on sale notifications in Gumroad → Settings → Notifications (email, or push in the Gumroad app).
- **License Admin (Mac).command** is for you only: check a key, move a key to a new computer, disable/enable a key, send a test alert. It is not included in the installers.

## Buy Me a Coffee unlock (free Scripture Studio)
The free app now asks for a coffee before it unlocks: one-time download link, one computer per code, one-click Activate.
Server: `coffee-server/` (Google Apps Script, free). Setup steps: `coffee-server/SETUP.md`.
After setup, put your web-app URL in `src/config.js` → `coffee.serverUrl` and rebuild the free app.
