import {addLocaleData} from 'react-intl';

import {localeData, isRtl} from 'scratch-l10n';
import upstreamMessages from 'scratch-l10n/locales/editor-msgs';
import {nexoraMessages} from '../nexora/core/modules';

const DEFAULT_LOCALE = 'zh-cn';

// 合并 Nexora 文案并去除品牌词
const mergeMessages = source => {
    const out = {};
    Object.keys(source).forEach(locale => {
        const merged = {};
        Object.keys(source[locale]).forEach(id => {
            const text = source[locale][id];
            merged[id] = typeof text === 'string' ? text.replace(/Scratch/g, 'Nexora') : text;
        });
        out[locale] = Object.assign(merged, nexoraMessages[locale] || nexoraMessages.en);
    });
    return out;
};
const editorMessages = mergeMessages(upstreamMessages);

addLocaleData(localeData);

const UPDATE_LOCALES = 'scratch-gui/locales/UPDATE_LOCALES';
const SELECT_LOCALE = 'scratch-gui/locales/SELECT_LOCALE';

const initialState = {
    isRtl: false,
    locale: DEFAULT_LOCALE,
    messagesByLocale: editorMessages,
    messages: editorMessages[DEFAULT_LOCALE]
};

const reducer = function (state, action) {
    if (typeof state === 'undefined') state = initialState;
    switch (action.type) {
    case SELECT_LOCALE:
        return Object.assign({}, state, {
            isRtl: isRtl(action.locale),
            locale: action.locale,
            messagesByLocale: state.messagesByLocale,
            messages: state.messagesByLocale[action.locale]
        });
    case UPDATE_LOCALES:
        return Object.assign({}, state, {
            isRtl: state.isRtl,
            locale: state.locale,
            messagesByLocale: action.messagesByLocale,
            messages: action.messagesByLocale[state.locale]
        });
    default:
        return state;
    }
};

const selectLocale = function (locale) {
    return {
        type: SELECT_LOCALE,
        locale: locale
    };
};

const setLocales = function (localesMessages) {
    return {
        type: UPDATE_LOCALES,
        messagesByLocale: mergeMessages(localesMessages)
    };
};
const initLocale = function (currentState, locale) {
    if (Object.prototype.hasOwnProperty.call(currentState.messagesByLocale, locale)) {
        return Object.assign(
            {},
            currentState,
            {
                isRtl: isRtl(locale),
                locale: locale,
                messagesByLocale: currentState.messagesByLocale,
                messages: currentState.messagesByLocale[locale]
            }
        );
    }
    // don't change locale if it's not in the current messages
    return currentState;
};
export {
    reducer as default,
    initialState as localesInitialState,
    initLocale,
    selectLocale,
    setLocales
};
