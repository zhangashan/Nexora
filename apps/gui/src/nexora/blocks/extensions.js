// 由目录快照构造 scratch-vm 内置扩展实例。
import snapshot from './catalog';
import {getBlocksLocale, optionLabel, t} from './i18n';
import {EMPTY_VALUE, collectItems, findWidget, listVariables} from './provider';
import {readVariable, withVmVariables} from './variables';

export const WIDGET_EVENT_OPCODE = 'nxevent_whenWidgetEvent';

const SHAPES = {hat: 'event', command: 'command', reporter: 'reporter', boolean: 'Boolean'};
const ARG_TYPES = {number: 'number', string: 'string', boolean: 'Boolean', color: 'color'};

const truthy = v => v === true || v === 'true' || (Number(v) || 0) !== 0;

// 同一扩展内，同名但过滤条件不同的下拉需要不同的菜单名。
const menuNameFor = (arg, used) => {
    const sig = JSON.stringify([arg.kind, arg.filter || null, arg.options || null]);
    let name = arg.name;
    let i = 1;
    while (used[name] && used[name] !== sig) {
        i += 1;
        name = `${arg.name}${i}`;
    }
    used[name] = sig;
    return name;
};

const handlers = ctx => {
    const {vm, getProject, sim} = ctx;
    const skip = fallback => {
        sim.print(t('noTarget'), 'warn');
        return fallback;
    };
    return {
        nxui_setText: a => (sim.setWidgetValue(a.WIDGET, 'text', String(a.TEXT)) ? null : skip(null)),
        nxui_getValue: a => (findWidget(getProject(), a.WIDGET) ? sim.getWidgetValue(a.WIDGET) : skip(0)),
        nxgpio_digitalWrite: a => {
            if (a.PIN === EMPTY_VALUE) return skip(null);
            sim.setInput(a.PIN, 'level', truthy(a.LEVEL) ? 1 : 0);
            return null;
        },
        nxgpio_digitalRead: a => truthy(sim.getInput(a.PIN, 'level')),
        nxserial_print: a => sim.print(a.TEXT),
        nxserial_printVariable: a => {
            const project = withVmVariables(vm, getProject());
            const def = listVariables(project).find(d => d.id === a.VARIABLE);
            if (!def) return skip(null);
            sim.print(`${def.name}=${readVariable(vm, project, def.id)}`);
            return null;
        },
        nxdev_setMotor: a => {
            if (a.DEVICE === EMPTY_VALUE) return skip(null);
            sim.setInput(a.DEVICE, 'on', truthy(a.STATE));
            return null;
        }
    };
};

export const dynamicMenuItems = (project, arg) => {
    const items = collectItems(project, arg);
    return items.length ? items : [{text: t(`empty.${arg.kind}`), value: EMPTY_VALUE}];
};

export const createExtensions = ctx => {
    const impl = handlers(ctx);
    const menuProject = arg => (arg.kind === 'variable' ?
        withVmVariables(ctx.vm, ctx.getProject()) : ctx.getProject());
    return snapshot.categories.map(cat => {
        const specs = snapshot.blocks.filter(b => b.category === cat.id);
        const used = {};
        const menus = {};
        const ext = {};
        const menuOf = {};
        specs.forEach(spec => {
            const short = spec.opcode.slice(cat.extensionId.length + 1);
            if (spec.shape !== 'hat') {
                if (!impl[spec.opcode]) throw new Error(`Missing implementation for ${spec.opcode}`);
                ext[short] = impl[spec.opcode];
            }
            spec.args.forEach(arg => {
                if (!arg.source && !arg.options) return;
                const name = menuNameFor(arg, used);
                menuOf[`${spec.opcode}.${arg.name}`] = name;
                menus[name] = arg;
                if (arg.source) ext[`menu_${name}`] = () => dynamicMenuItems(menuProject(arg), arg);
            });
        });
        ext.getInfo = () => {
            const locale = getBlocksLocale();
            const menuInfo = {};
            Object.keys(menus).forEach(name => {
                const arg = menus[name];
                // 影子积木形式 <ext>_menu_<NAME>，与示例项目保持一致。
                menuInfo[name] = {
                    acceptReporters: true,
                    items: arg.source ? `menu_${name}` :
                        arg.options.map(o => ({text: optionLabel(arg.name, o), value: o.value}))
                };
            });
            return {
                id: cat.extensionId,
                name: cat.label[locale],
                color1: cat.colors[0],
                color2: cat.colors[1],
                color3: cat.colors[2],
                menus: menuInfo,
                blocks: specs.map(spec => {
                    const args = {};
                    spec.args.forEach(arg => {
                        const menu = menuOf[`${spec.opcode}.${arg.name}`];
                        if (menu) {
                            args[arg.name] = {
                                type: 'string',
                                menu,
                                defaultValue: arg.source ?
                                    dynamicMenuItems(menuProject(arg), arg)[0].value : arg.default
                            };
                        } else {
                            args[arg.name] = {type: ARG_TYPES[arg.kind] || 'string', defaultValue: arg.default};
                        }
                    });
                    const info = {
                        opcode: spec.opcode.slice(cat.extensionId.length + 1),
                        blockType: SHAPES[spec.shape],
                        text: spec.text[locale],
                        arguments: args,
                        disableMonitor: true,
                        hideFromPalette: spec.p1 !== 'toolbox'
                    };
                    if (spec.shape === 'hat') {
                        info.isEdgeActivated = false;
                        info.shouldRestartExistingThreads = false;
                    }
                    return info;
                })
            };
        };
        return ext;
    });
};
