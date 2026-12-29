const ACTIVATE_TAB = 'scratch-gui/navigation/ACTIVATE_TAB';

// 内部索引保持稳定；视觉顺序见 TAB_VISUAL_ORDER
const BLOCKS_TAB_INDEX = 0;
const SCREEN_TAB_INDEX = 1;
const COSTUMES_TAB_INDEX = SCREEN_TAB_INDEX;
const AI_TAB_INDEX = 2;
const CODE_MODE_INDEX = 3;
// 声音页已移除，旧调用回到积木页
const SOUNDS_TAB_INDEX = BLOCKS_TAB_INDEX;

const TAB_VISUAL_ORDER = [AI_TAB_INDEX, BLOCKS_TAB_INDEX, SCREEN_TAB_INDEX, CODE_MODE_INDEX];
const TAB_VIEWS = ['blocks', 'screen', 'ai', 'code'];

const initialState = {
    activeTabIndex: BLOCKS_TAB_INDEX
};

const reducer = function (state, action) {
    if (typeof state === 'undefined') state = initialState;
    switch (action.type) {
    case ACTIVATE_TAB:
        return Object.assign({}, state, {
            activeTabIndex: action.activeTabIndex
        });
    default:
        return state;
    }
};

const activateTab = function (tab) {
    return {
        type: ACTIVATE_TAB,
        activeTabIndex: tab
    };
};

export {
    reducer as default,
    initialState as editorTabInitialState,
    activateTab,
    BLOCKS_TAB_INDEX,
    SCREEN_TAB_INDEX,
    COSTUMES_TAB_INDEX,
    SOUNDS_TAB_INDEX,
    AI_TAB_INDEX,
    CODE_MODE_INDEX,
    TAB_VISUAL_ORDER,
    TAB_VIEWS
};
