/* eslint-env node */
// jest 21 不能直接加载 ESM 的 @nexora 浏览器产物。
const babelJest = require('babel-jest');
const babel = require('@babel/core');

const upstream = babelJest.createTransformer ? babelJest.createTransformer() : babelJest;
const isLib = filename => /[\\/]packages[\\/][^\\/]+[\\/]lib[\\/]browser\.js$/.test(filename);

module.exports = {
    process (src, filename, config, options) {
        if (!isLib(filename)) return upstream.process(src, filename, config, options);
        return babel.transformSync(src, {
            filename,
            babelrc: false,
            configFile: false,
            plugins: ['@babel/plugin-transform-modules-commonjs']
        }).code;
    },
    getCacheKey (src, filename, config, options) {
        return `${upstream.getCacheKey(src, filename, config, options)}:nx1`;
    }
};
