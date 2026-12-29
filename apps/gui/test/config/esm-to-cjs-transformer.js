// 将 packages/*/lib/browser.js（ESM 产物）转换为 CommonJS，供 jest 21 加载。
// 其余文件沿用上游 babel-jest 处理。负责人：Nexora-测试与集成验收工程师
const babelJest = require('babel-jest');
const babel = require('@babel/core');

const upstream = babelJest.createTransformer ? babelJest.createTransformer() : babelJest;

module.exports = {
    process (src, filename, config, options) {
        if (/[\\/]packages[\\/][^\\/]+[\\/]lib[\\/]browser\.js$/.test(filename)) {
            const result = babel.transformSync(src, {
                filename,
                babelrc: false,
                configFile: false,
                sourceMaps: 'inline',
                plugins: ['@babel/plugin-transform-modules-commonjs']
            });
            return {code: result.code, map: result.map};
        }
        return upstream.process(src, filename, config, options);
    },
    getCacheKey (src, filename, config, options) {
        const base = upstream.getCacheKey ? upstream.getCacheKey(src, filename, config, options) : src;
        return base + ':nexora-esm-cjs-v1';
    }
};
