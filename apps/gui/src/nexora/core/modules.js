// 汇总各模块的文案与 reducer，已接入 src/reducers/locales.js 与 gui.js。
import {combineReducers} from 'redux';
import aiMessages from '../ai/messages';
import aiReducer from '../ai/reducer';
import designerMessages from '../designer/messages';
import designerReducer from '../designer/reducer';
import screenRenderMessages from '../screen-render/messages';
import screenRenderReducer from '../screen-render/reducer';
import stageMessages from '../stage/messages';
import stageReducer from '../stage/reducer';
import deviceLibraryMessages from '../device-library/messages';
import deviceLibraryReducer from '../device-library/reducer';
import assetsMessages from '../assets/messages';
import assetsReducer from '../assets/reducer';
import blocksMessages from '../blocks/messages';
import blocksReducer from '../blocks/reducer';
import simMessages from '../sim/messages';
import simReducer from '../sim/reducer';
import codeModeMessages from '../code-mode/messages';
import codeModeReducer from '../code-mode/reducer';
import buildMessages from '../build/messages';
import buildReducer from '../build/reducer';
import consoleMessages from '../console/messages';
import consoleReducer from '../console/reducer';
import debugMessages from '../debug/messages';
import debugReducer from '../debug/reducer';
import shellMessages from '../shell/messages';
import shellReducer from '../shell/reducer';
import accountMessages from '../account/messages';
import accountReducer from '../account/reducer';
import settingsMessages from '../settings/messages';
import settingsReducer from '../settings/reducer';
import pluginsMessages from '../plugins/messages';
import pluginsReducer from '../plugins/reducer';
import brandMessages from '../brand/messages';
import brandReducer from '../brand/reducer';

export const nexoraReducer = combineReducers({
    'ai': aiReducer,
    'designer': designerReducer,
    'screen-render': screenRenderReducer,
    'stage': stageReducer,
    'device-library': deviceLibraryReducer,
    'assets': assetsReducer,
    'blocks': blocksReducer,
    'sim': simReducer,
    'code-mode': codeModeReducer,
    'build': buildReducer,
    'console': consoleReducer,
    'debug': debugReducer,
    'shell': shellReducer,
    'account': accountReducer,
    'settings': settingsReducer,
    'plugins': pluginsReducer,
    'brand': brandReducer
});

const all = [
    aiMessages,
    designerMessages,
    screenRenderMessages,
    stageMessages,
    deviceLibraryMessages,
    assetsMessages,
    blocksMessages,
    simMessages,
    codeModeMessages,
    buildMessages,
    consoleMessages,
    debugMessages,
    shellMessages,
    accountMessages,
    settingsMessages,
    pluginsMessages,
    brandMessages
];
const merge = locale => Object.assign({}, ...all.map(m => m[locale] || {}));

export const nexoraMessages = {'zh-cn': merge('zh-cn'), 'en': merge('en')};
