// 由目录快照构造 scratch-vm 内置扩展实例（覆盖全部 46 个 Nexora 扩展积木）。
import snapshot from './catalog';
import {getBlocksLocale, optionLabel, t} from './i18n';
import {EMPTY_VALUE, collectItems, findWidget, listVariables} from './provider';
import {readVariable, withVmVariables} from './variables';

export const WIDGET_EVENT_OPCODE = 'nxevent_whenWidgetEvent';

const SHAPES = {hat: 'event', command: 'command', reporter: 'reporter', boolean: 'Boolean'};
const ARG_TYPES = {number: 'number', string: 'string', boolean: 'Boolean', color: 'color'};

const truthy = v => v === true || v === 'true' || (Number(v) || 0) !== 0;
const clamp = (v, min, max) => Math.max(min, Math.min(max, Number(v) || 0));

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
    const hasRef = val => Boolean(val && val !== EMPTY_VALUE);

    return {
        // 屏幕（nxui）
        nxui_setText: a => (sim.setWidgetValue(a.WIDGET, 'text', String(a.TEXT)) ? null : skip(null)),
        nxui_getValue: a => (findWidget(getProject(), a.WIDGET) ? sim.getWidgetValue(a.WIDGET) : skip(0)),
        nxui_setValue: a => (sim.setWidgetValue(a.WIDGET, null, Number(a.VALUE)) ? null : skip(null)),
        nxui_setColor: a => (sim.setWidgetValue(a.WIDGET, String(a.PART || 'backgroundColor'), String(a.COLOR)) ?
            null : skip(null)),
        nxui_setImage: a => (hasRef(a.ASSET) && sim.setWidgetValue(a.WIDGET, 'assetId', String(a.ASSET)) ?
            null : skip(null)),
        nxui_setVisible: a => (sim.setWidgetValue(a.WIDGET, 'visible', truthy(a.VISIBLE)) ? null : skip(null)),
        nxui_setEnabled: a => (sim.setWidgetValue(a.WIDGET, 'disabled', !truthy(a.ENABLED)) ? null : skip(null)),
        nxui_navigate: a => (hasRef(a.PAGE) && sim.navigateToPage(a.PAGE) ? null : skip(null)),
        nxui_isPage: a => hasRef(a.PAGE) && sim.getCurrentPageId() === String(a.PAGE),
        nxui_setBacklight: a => {
            sim.setInput('display', 'backlight', clamp(a.BRIGHTNESS, 0, 100));
            return null;
        },

        // 引脚（nxgpio）
        nxgpio_digitalWrite: a => {
            if (!hasRef(a.PIN)) return skip(null);
            sim.setInput(a.PIN, 'level', truthy(a.LEVEL) ? 1 : 0);
            return null;
        },
        nxgpio_digitalRead: a => (hasRef(a.PIN) ? truthy(sim.getInput(a.PIN, 'level')) : false),
        nxgpio_toggle: a => {
            if (!hasRef(a.PIN)) return skip(null);
            const cur = truthy(sim.getInput(a.PIN, 'level'));
            sim.setInput(a.PIN, 'level', cur ? 0 : 1);
            return null;
        },
        nxgpio_analogRead: a => (hasRef(a.PIN) ? sim.readAnalog(a.PIN, a.UNIT) : skip(0)),
        nxgpio_pwmWrite: a => {
            if (!hasRef(a.PIN)) return skip(null);
            sim.setInput(a.PIN, 'pwm', clamp(a.DUTY, 0, 100));
            return null;
        },

        // 传感器（nxsensor）
        nxsensor_read: a => (hasRef(a.SENSOR) ? sim.readSensor(a.SENSOR, a.METRIC) : skip(0)),
        nxsensor_chipTemp: () => sim.readChipTemp(),

        // 模块控制（nxdev）
        nxdev_setLed: a => {
            if (!hasRef(a.DEVICE)) return skip(null);
            sim.setInput(a.DEVICE, 'on', truthy(a.ON));
            return null;
        },
        nxdev_beep: a => {
            if (!hasRef(a.DEVICE)) return skip(null);
            sim.beep(a.DEVICE, Number(a.FREQ), Number(a.MS));
            return null;
        },
        nxdev_setServo: a => {
            if (!hasRef(a.DEVICE)) return skip(null);
            sim.setInput(a.DEVICE, 'angle', clamp(a.ANGLE, 0, 180));
            return null;
        },
        nxdev_setMotor: a => {
            if (!hasRef(a.DEVICE)) return skip(null);
            sim.setInput(a.DEVICE, 'on', truthy(a.STATE));
            return null;
        },
        nxdev_setMotorSpeed: a => {
            if (!hasRef(a.DEVICE)) return skip(null);
            sim.setInput(a.DEVICE, 'speed', clamp(a.SPEED, 0, 100));
            sim.setInput(a.DEVICE, 'direction', String(a.DIR || 'forward'));
            return null;
        },
        nxdev_setRelay: a => {
            if (!hasRef(a.DEVICE)) return skip(null);
            sim.setInput(a.DEVICE, 'closed', truthy(a.CLOSED));
            return null;
        },

        // 定时（nxtimer）
        nxtimer_millis: () => sim.getMillis(),
        nxtimer_reset: () => {
            sim.resetTimer();
            return null;
        },

        // 串口（nxserial）
        nxserial_print: a => sim.print(a.TEXT),
        nxserial_printVariable: a => {
            const project = withVmVariables(vm, getProject());
            const def = listVariables(project).find(d => d.id === a.VARIABLE);
            if (!def) return skip(null);
            sim.print(`${def.name}=${readVariable(vm, project, def.id)}`);
            return null;
        },
        nxserial_send: a => {
            if (!hasRef(a.BUS)) return skip(null);
            sim.sendSerial(a.BUS, a.TEXT);
            return null;
        },
        nxserial_received: () => sim.getLastSerialLine(),

        // 总线（nxbus）
        nxbus_i2cWrite: a => {
            if (!hasRef(a.BUS)) return skip(null);
            sim.i2cWrite(a.BUS, Number(a.ADDR), Number(a.REG), Number(a.VALUE));
            return null;
        },
        nxbus_i2cRead: a => (hasRef(a.BUS) ? sim.i2cRead(a.BUS, Number(a.ADDR), Number(a.REG)) : skip(-1)),
        nxbus_spiTransfer: a => (hasRef(a.BUS) && hasRef(a.PIN) ?
            sim.spiTransfer(a.BUS, a.PIN, Number(a.VALUE)) : skip(0)),

        // 网络（nxnet）
        nxnet_wifiConnect: a => {
            sim.wifiConnect(a.SSID, a.CRED);
            return null;
        },
        nxnet_isConnected: () => sim.isWifiConnected(),
        nxnet_mqttPublish: a => {
            sim.mqttPublish(a.TOPIC, a.PAYLOAD);
            return null;
        },

        // 控制（nxctrl）
        nxctrl_break: (_a, util) => {
            const thread = util && util.thread;
            if (!thread || !Array.isArray(thread.stackFrames)) return null;
            // 跳出最近一层循环栈帧
            while (thread.stackFrames.length > 1) {
                const frame = thread.stackFrames[thread.stackFrames.length - 1];
                thread.popStack();
                if (frame && frame.isLoop) break;
            }
            return null;
        },

        // 自制积木（nxfunc）
        nxfunc_return: (a, util) => {
            sim.setReturnValue(a.VALUE);
            if (util && util.thread && typeof util.thread.stopThisScript === 'function') {
                util.thread.stopThisScript();
            }
            return null;
        },
        nxfunc_callC: a => {
            sim.print(`[模拟] 调用 C 函数: ${a.NAME}()`);
            return null;
        },
        nxfunc_rawC: a => {
            sim.print(`[模拟] 自定义 C 代码: ${a.CODE}`);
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
