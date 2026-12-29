// jsdom 11（jest 21 默认环境）缺少 TextEncoder/TextDecoder，而 @nexora/contracts 浏览器产物在加载时使用它们。
// 负责人：Nexora-测试与集成验收工程师
const util = require('util');
if (typeof global.TextEncoder === 'undefined') global.TextEncoder = util.TextEncoder;
if (typeof global.TextDecoder === 'undefined') global.TextDecoder = util.TextDecoder;
