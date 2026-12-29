// 对 scratch-blocks 的界面定制，不改其源码。
import messages from './messages';
import {normalizeLocale} from './i18n';

const bootText = ScratchBlocks =>
    messages[normalizeLocale(ScratchBlocks.ScratchMsgs.currentLocale_)]['nexora.blocks.boot'];

// 变量分类只保留新建、读取、设置、增加；不开放列表和监视器显示/隐藏。
export const isKeptDataItem = el => {
    const key = el.getAttribute('callbackKey');
    if (key) return key === 'CREATE_VARIABLE';
    const type = el.getAttribute('type');
    return ['data_variable', 'data_setvariableto', 'data_changevariableby'].indexOf(type) >= 0;
};

// ctrl.stop 只支持停止全部脚本或本脚本；已保存的旧选项保留显示。
export const filterStopOptions = (options, current) =>
    options.filter(o => o[1] === 'all' || o[1] === 'this script' || o[1] === current);

const limitStopOptions = def => {
    if (!def || def.nexoraLimited) return;
    const init = def.init;
    def.nexoraLimited = true;
    def.init = function () {
        init.call(this);
        const field = this.getField('STOP_OPTION');
        const generate = field.menuGenerator_;
        field.menuGenerator_ = function () {
            return filterStopOptions(generate.call(this), this.value_);
        };
    };
};

export const customizeScratchBlocks = ScratchBlocks => {
    limitStopOptions(ScratchBlocks.Blocks.control_stop);
    ScratchBlocks.Blocks.event_whenflagclicked.init = function () {
        this.jsonInit({
            id: 'event_whenflagclicked',
            message0: bootText(ScratchBlocks),
            category: ScratchBlocks.Categories.event,
            extensions: ['colours_event', 'shape_hat']
        });
    };
};

const makeTextBlockXml = (type, input, def) =>
    `<block type="${type}"><value name="${input}">` +
    `<shadow type="text"><field name="TEXT">${def}</field></shadow></value></block>`;

const NXFUNC_XML = [
    makeTextBlockXml('nxfunc_return', 'VALUE', '0'),
    makeTextBlockXml('nxfunc_callC', 'NAME', 'user_fn'),
    makeTextBlockXml('nxfunc_rawC', 'CODE', '')
];

export const buildProcedureCategoryBlocks = (ScratchBlocks, ws) => {
    const base = ScratchBlocks.Procedures && typeof ScratchBlocks.Procedures.flyoutCategory === 'function' ?
        ScratchBlocks.Procedures.flyoutCategory(ws) : [];
    if (!ScratchBlocks.Xml || typeof ScratchBlocks.Xml.textToDom !== 'function') return base;
    const extra = NXFUNC_XML.map(xml => ScratchBlocks.Xml.textToDom(`<xml>${xml}</xml>`).firstChild);
    return base.concat(extra);
};

export const installDataCategory = (ScratchBlocks, workspace) => {
    workspace.registerToolboxCategoryCallback('VARIABLE', ws =>
        ScratchBlocks.DataCategory(ws).filter(isKeptDataItem));
    // 自制积木分类为 custom="PROCEDURE"，在回调中追加 nxfunc_* 积木以便工具箱显示。
    workspace.registerToolboxCategoryCallback('PROCEDURE', ws =>
        buildProcedureCategoryBlocks(ScratchBlocks, ws));
};
