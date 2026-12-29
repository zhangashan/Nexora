import messages from './messages';

let locale = 'zh-cn';

export const normalizeLocale = l => (!l || String(l).toLowerCase()
    .indexOf('zh') === 0 ? 'zh-cn' : 'en');
export const getBlocksLocale = () => locale;
export const setBlocksLocale = l => {
    locale = normalizeLocale(l);
    return locale;
};
export const t = key => messages[locale][`nexora.blocks.${key}`] || messages['zh-cn'][`nexora.blocks.${key}`] || '';
export const optionLabel = (argName, opt) => {
    if (locale === 'zh-cn') return opt.label;
    const en = messages.en;
    return en[`nexora.blocks.opt.${argName}.${opt.value}`] || en[`nexora.blocks.opt.${opt.value}`] || opt.value;
};
