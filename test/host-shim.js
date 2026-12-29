// Runs sender-host.js in a plain Node child process the way Electron's utilityProcess would.
'use strict';
const { EventEmitter } = require('events');
const pp = new EventEmitter();
pp.postMessage = m => process.send(m);
process.parentPort = pp;
process.on('message', m => pp.emit('message', { data: m }));
if (process.env.CRASH_AFTER_MS) setTimeout(() => process.abort(), +process.env.CRASH_AFTER_MS);
require('../src/ndi/sender-host.js');
