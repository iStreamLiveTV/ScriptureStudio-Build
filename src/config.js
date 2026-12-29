// Scripture Studio NDI Pro — product configuration.
// ─────────────────────────────────────────────────────────────────────────────
// BEFORE YOU BUILD FOR SALE: paste your Gumroad product ID and product link here.
//   Gumroad → your product → Content → License key module → "product_id".
// ─────────────────────────────────────────────────────────────────────────────
const PKG = require('../package.json');
const EDITION = (PKG.edition === 'free' || process.argv.includes('--free')) ? 'free' : 'pro';     // set by the installer build (free = Scripture Studio, pro = NDI Pro)

module.exports = {
  edition: EDITION,
  productName: EDITION === 'free' ? 'Scripture Studio' : 'Scripture Studio NDI Pro',
  version: require('../package.json').version,

  gumroad: {
    productId: 'REPLACE_WITH_YOUR_GUMROAD_PRODUCT_ID',
    buyUrl: 'https://istreamlive.gumroad.com/l/scripture-studio-ndi-pro',
    verifyUrl: 'https://api.gumroad.com/v2/licenses/verify',
  },

  license: {
    // One computer per key. A second computer is refused (and you get a "blocked" alert).
    // To move a key to a new computer, reset it with "License Admin (Mac).command".
    maxActivations: 1,
    // Re-check the key online (without using an activation) this often.
    recheckDays: 7,
    // If the internet is down, keep working this long after the last good check.
    offlineGraceDays: 30,
  },

  // Push alerts to your phone for every activation (and every blocked share attempt).
  // Install the free "ntfy" app (iPhone/Android), tap +, and subscribe to this topic.
  // The topic works like a password: keep it private. Leave empty to turn alerts off.
  notify: {
    ntfyServer: 'https://ntfy.sh',
    ntfyTopic: '',
  },

  // Free Scripture Studio: unlocked after someone buys you a coffee.
  // serverUrl = your Google Apps Script web-app link (coffee-server/SETUP.md, step 4).
  coffee: {
    serverUrl: 'https://script.google.com/macros/s/AKfycbyL1TugkhF-KfQoPZAF_NNpzKEQnlvYQtmS6B90fkdHBL9jDkI9LZI6BFSyYVF6kBuqEg/exec',
    buyUrl: 'https://buymeacoffee.com/istreamlive',
    recheckDays: 14,
    offlineGraceDays: 60,
  },

  support: {
    name: 'David M · iStream Live',
    website: 'https://istreamlive.net',
    phone: '619-358-5862',
  },

  bridge: { firstPort: 7777, lastPort: 7797 },
};
