/* eslint-env node */
const util = require('util');

if (typeof global.TextEncoder === 'undefined') global.TextEncoder = util.TextEncoder;
if (typeof global.TextDecoder === 'undefined') global.TextDecoder = util.TextDecoder;

// Jest 21 的 jsdom 没有 Web Crypto，本机账号的 PBKDF2 需要它
const nodeCrypto = require('crypto');
if (nodeCrypto.webcrypto) {
    if (typeof global.crypto === 'undefined') global.crypto = nodeCrypto.webcrypto;
    if (typeof global.window !== 'undefined' && !global.window.crypto) {
        global.window.crypto = nodeCrypto.webcrypto;
    }
}
