// Nexora 测试配置（负责人：Nexora-测试与集成验收工程师）
// 继承 apps/gui/package.json 中的上游 jest 配置，仅补充 @nexora/* 浏览器产物的模块映射，
// 使 jest 能像 webpack alias 一样解析 src/ 中对 @nexora/contracts 等包的引用。
// 不修改 apps/gui/package.json。
const path = require('path');
const pkg = require('../../package.json');
const libs = require('../../../../scripts/browser-libs.cjs');

const rootDir = path.resolve(__dirname, '../..');
const mapper = Object.assign({}, pkg.jest.moduleNameMapper);
libs.forEach(name => {
    const file = path.resolve(rootDir, '../../packages', name, 'lib/browser.js');
    mapper['^@nexora/' + name + '$'] = file;
    mapper['^@nexora/' + name + '/browser$'] = file;
});

module.exports = Object.assign({}, pkg.jest, {
    rootDir,
    setupFiles: [...(pkg.jest.setupFiles || []), '<rootDir>/test/config/setup-nexora.js'],
    moduleNameMapper: mapper,
    transform: {'^.+\.jsx?$': '<rootDir>/test/config/esm-to-cjs-transformer.js'}
});
