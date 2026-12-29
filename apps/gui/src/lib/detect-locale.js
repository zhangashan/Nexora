import queryString from 'query-string';

// Nexora 默认简体中文，可用 ?locale=en 覆盖
const detectLocale = supportedLocales => {
    const queryParams = queryString.parse(location.search);
    const requested = [].concat(queryParams.locale, queryParams.lang).filter(l => l)[0];
    if (requested && supportedLocales.includes(requested.toLowerCase())) return requested.toLowerCase();
    return 'zh-cn';
};

export {
    detectLocale
};
