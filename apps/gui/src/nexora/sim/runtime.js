// SimRuntime 完整实现（契约见 packages/contracts/src/blocks.ts）。
// 变量值存放在 VM 舞台变量中；控件未绑定属性、引脚、模块、传感器状态存放在本对象，不写回项目数据。
import {toWidgetOverrides} from '@nexora/contracts';
import {findWidget, listVariables} from '../blocks/provider';
import {fromVmValue, readVariable, syncVariablesToVm, toVmValue, writeVariable} from '../blocks/variables';
import {createSensorEngine} from './sensors';

const PRIMARY = {
    led: 'on',
    switch: 'checked',
    checkbox: 'checked',
    radio: 'checked',
    slider: 'value',
    bar: 'value',
    arc: 'value',
    gauge: 'value',
    spinbox: 'value',
    dropdown: 'value'
};

const MAX_CONCURRENT_SCRIPTS = 8;
const MIN_TIMER_MS = 10;
const SENSOR_TICK_MS = 500;

export const primaryProperty = widget => {
    if (PRIMARY[widget.type]) return PRIMARY[widget.type];
    const props = widget.props || {};
    const found = ['value', 'checked', 'on', 'text'].find(k => Object.prototype.hasOwnProperty.call(props, k));
    return found || 'text';
};

const bindingFor = (widget, property) => (widget.bindings || []).find(b => b.property === property) || null;

const entryPage = project => {
    const pages = (project && project.ui && project.ui.pages) || [];
    const page = pages.find(p => p.isEntryPage) || pages[0];
    return page ? page.id : null;
};

const findPage = (project, pageId) => {
    const pages = (project && project.ui && project.ui.pages) || [];
    return pages.find(p => p.id === pageId) || null;
};

// 从控件属性中解析直接跳转页面的目标 ID（支持多种常见属性约定）。
const resolveDirectNavigatePageId = widget => {
    if (!widget) return null;
    const props = widget.props || {};
    if (typeof props.navigateToPageId === 'string' && props.navigateToPageId) return props.navigateToPageId;
    if (typeof props.targetPageId === 'string' && props.targetPageId) return props.targetPageId;
    if (typeof props.onClickPageId === 'string' && props.onClickPageId) return props.onClickPageId;
    if (props.action === 'navigate' && typeof props.pageId === 'string' && props.pageId) return props.pageId;
    if (props.action && typeof props.action === 'object' && props.action.type === 'navigate' && props.action.pageId) {
        return String(props.action.pageId);
    }
    if (Array.isArray(widget.events)) {
        const nav = widget.events.find(e => e && (e.type === 'onClick' || !e.type) &&
            (e.action === 'navigate' || e.targetPageId || e.pageId));
        if (nav) return String(nav.targetPageId || nav.pageId || '');
    }
    return null;
};

const readBlockNumberArg = (blocks, block, inputName, fallback) => {
    if (!block || !block.inputs || !block.inputs[inputName]) return fallback;
    const inp = block.inputs[inputName];
    const targetId = inp.block || inp.shadow;
    if (!targetId || !blocks[targetId]) return fallback;
    const child = blocks[targetId];
    const field = child.fields && (child.fields.NUM || child.fields.TEXT || Object.values(child.fields)[0]);
    const val = field ? Number(field.value) : NaN;
    return Number.isFinite(val) ? val : fallback;
};

export const createSimRuntime = ({vm, getProject, bus, trigger, triggerHat}) => {
    const listeners = new Set();
    const sensorEngine = createSensorEngine({getProject});
    let running = false;
    let pageId = null;
    let local = {};
    let inputs = {};
    let i2cRegs = {};
    let wifiConnected = false;
    let lastSerialLine = '';
    let lastReturnValue = 0;
    let timerStartMs = Date.now();
    let poll = null;
    let sensorTimer = null;
    let timerHandles = [];
    let last = '';

    const fireHat = (opcode, matchFields) => {
        if (typeof triggerHat === 'function') return triggerHat(opcode, matchFields);
        if (!vm || !vm.runtime || typeof vm.runtime.startHats !== 'function') return 0;
        const threads = vm.runtime.startHats(opcode, matchFields);
        return threads ? threads.length : 0;
    };

    const startHatBlock = (blockId, stage) => {
        if (!vm || !vm.runtime || !stage) return false;
        const threads = vm.runtime.threads || [];
        const activeCount = threads.filter(t => t.status !== 4).length;
        if (activeCount >= MAX_CONCURRENT_SCRIPTS) return false;
        const alreadyRunning = threads.some(t => t.target === stage && t.topBlock === blockId && t.status !== 4);
        if (alreadyRunning) return false;
        if (typeof vm.runtime._pushThread === 'function') {
            vm.runtime._pushThread(blockId, stage);
            return true;
        }
        return false;
    };

    const clearScheduledTimers = () => {
        timerHandles.forEach(h => {
            if (h.kind === 'interval') clearInterval(h.id);
            else clearTimeout(h.id);
        });
        timerHandles = [];
        if (sensorTimer) {
            clearInterval(sensorTimer);
            sensorTimer = null;
        }
    };

    const scheduleTimerHats = () => {
        clearScheduledTimers();
        const stage = vm && vm.runtime && typeof vm.runtime.getTargetForStage === 'function' ?
            vm.runtime.getTargetForStage() : null;
        if (!stage || !stage.blocks || !stage.blocks._blocks) return;
        const blocks = stage.blocks._blocks;
        Object.keys(blocks).forEach(id => {
            const blk = blocks[id];
            if (!blk || blk.shadow) return;
            if (blk.opcode === 'nxtimer_every') {
                const ms = Math.max(MIN_TIMER_MS, readBlockNumberArg(blocks, blk, 'MS', 1000));
                const handle = setInterval(() => {
                    if (running) startHatBlock(id, stage);
                }, ms);
                timerHandles.push({kind: 'interval', id: handle});
            } else if (blk.opcode === 'nxtimer_once') {
                const ms = Math.max(0, readBlockNumberArg(blocks, blk, 'MS', 1000));
                const handle = setTimeout(() => {
                    if (running) startHatBlock(id, stage);
                }, ms);
                timerHandles.push({kind: 'timeout', id: handle});
            }
        });
    };

    const getState = () => {
        const project = getProject();
        const values = {};
        listVariables(project).forEach(def => {
            values[def.id] = fromVmValue(def, readVariable(vm, project, def.id));
        });
        return {
            running,
            simulated: true,
            pageId: running ? pageId : entryPage(project),
            values,
            widgetOverrides: toWidgetOverrides(local),
            sensors: sensorEngine.getSnapshot()
        };
    };

    const notify = force => {
        const state = getState();
        const sig = JSON.stringify([state, local, inputs]);
        if (!force && sig === last) return;
        last = sig;
        Array.from(listeners).forEach(fn => fn(state));
    };

    const resetValues = () => {
        const project = getProject();
        syncVariablesToVm(vm, project);
        listVariables(project).forEach(def => writeVariable(vm, project, def.id, def.initialValue));
        local = {};
        inputs = {};
        i2cRegs = {};
        wifiConnected = false;
        lastSerialLine = '';
        lastReturnValue = 0;
        timerStartMs = Date.now();
        sensorEngine.reset();
    };

    const setRunning = next => {
        if (running === next) return;
        running = next;
        clearInterval(poll);
        poll = null;
        clearScheduledTimers();
        if (running) {
            pageId = entryPage(getProject());
            resetValues();
            sensorEngine.tick();
            scheduleTimerHats();
            sensorTimer = setInterval(() => {
                if (!running) return;
                sensorEngine.tick();
                notify(false);
            }, SENSOR_TICK_MS);
            poll = setInterval(() => notify(false), 33);
            if (pageId) {
                fireHat('nxevent_whenPageEvent', {PAGE: String(pageId), EVENT: 'onPageEnter'});
            }
        } else {
            resetValues();
        }
        bus.emit('sim.state', {running, simulated: true, pageId: running ? pageId : entryPage(getProject())});
        notify(true);
    };

    // 跟随 VM 的绿旗/停止，保证直接点运行按钮时状态一致。
    const onStart = () => setRunning(true);
    const onStop = () => setRunning(false);
    vm.runtime.on('PROJECT_START', onStart);
    vm.runtime.on('PROJECT_STOP_ALL', onStop);

    const print = (text, level) => bus.emit('console.print', {
        source: 'sim', level: level || 'info', text: String(text), timestamp: Date.now()
    });

    const getWidgetValue = (widgetId, property) => {
        const project = getProject();
        const widget = findWidget(project, widgetId);
        if (!widget) return null;
        const prop = property || primaryProperty(widget);
        const binding = bindingFor(widget, prop);
        if (binding) return readVariable(vm, project, binding.variableId);
        const key = `${widgetId}.${prop}`;
        if (Object.prototype.hasOwnProperty.call(local, key)) return local[key];
        const v = (widget.props || {})[prop];
        return typeof v === 'undefined' ? '' : toVmValue(v);
    };

    const setWidgetValue = (widgetId, property, value) => {
        const project = getProject();
        const widget = findWidget(project, widgetId);
        if (!widget) return false;
        const prop = property || primaryProperty(widget);
        let nextVal = value;
        if (prop === 'value' && typeof value === 'number' && Number.isFinite(value)) {
            const props = widget.props || {};
            if (typeof props.min === 'number') nextVal = Math.max(props.min, nextVal);
            if (typeof props.max === 'number') nextVal = Math.min(props.max, nextVal);
        }
        const binding = bindingFor(widget, prop);
        if (binding) writeVariable(vm, project, binding.variableId, nextVal);
        else local[`${widgetId}.${prop}`] = nextVal;
        notify(false);
        return true;
    };

    const navigateToPage = targetPageId => {
        const project = getProject();
        const target = findPage(project, targetPageId);
        if (!target) return false;
        const prev = pageId;
        if (prev === target.id) return true;
        pageId = target.id;
        notify(true);
        if (prev) {
            fireHat('nxevent_whenPageEvent', {PAGE: String(prev), EVENT: 'onPageExit'});
        }
        fireHat('nxevent_whenPageEvent', {PAGE: String(target.id), EVENT: 'onPageEnter'});
        return true;
    };

    const setInput = (sourceId, channel, value) => {
        const key = `${sourceId}.${channel}`;
        const prev = inputs[key];
        inputs[key] = value;
        sensorEngine.setManual(sourceId, channel, value);
        if (running && channel === 'level') {
            const prevHigh = prev === true || prev === 'true' || (Number(prev) || 0) !== 0;
            const nextHigh = value === true || value === 'true' || (Number(value) || 0) !== 0;
            if (prevHigh !== nextHigh) {
                const edge = nextHigh ? 'rising' : 'falling';
                fireHat('nxgpio_whenEdge', {PIN: String(sourceId), EDGE: edge});
                fireHat('nxgpio_whenEdge', {PIN: String(sourceId), EDGE: 'both'});
            }
        }
        notify(false);
    };

    const injectSerial = (text, busId) => {
        const line = String(text || '')
            .replace(/[\r\n]+$/, '')
            .slice(0, 128);
        lastSerialLine = line;
        print(line);
        if (running) {
            if (busId) {
                fireHat('nxserial_whenLine', {BUS: String(busId)});
            } else {
                const project = getProject();
                const buses = ((project && project.hardware && project.hardware.buses) || [])
                    .filter(b => b.kind === 'UART');
                if (buses.length) {
                    buses.forEach(b => fireHat('nxserial_whenLine', {BUS: String(b.id)}));
                } else {
                    fireHat('nxserial_whenLine', {});
                }
            }
        }
        notify(false);
    };

    return {
        start: () => {
            vm.greenFlag();
            return Promise.resolve();
        },
        stop: () => {
            vm.stopAll();
            return Promise.resolve();
        },
        getState,
        subscribe: fn => {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        setValue: (variableId, value) => {
            writeVariable(vm, getProject(), variableId, value);
            notify(false);
        },
        triggerEvent: (sourceId, eventType) => {
            trigger(sourceId, eventType);
            if (running && eventType === 'onClick') {
                const widget = findWidget(getProject(), sourceId);
                const navPageId = resolveDirectNavigatePageId(widget);
                if (navPageId) navigateToPage(navPageId);
            }
        },
        setInput,
        injectSerial,
        // 内部扩展，供积木实现与模拟器控制使用
        print,
        getWidgetValue,
        setWidgetValue,
        navigateToPage,
        getCurrentPageId: () => (running ? pageId : entryPage(getProject())),
        readSensor: (periphId, metric) => sensorEngine.readSensor(periphId, metric),
        readChipTemp: () => sensorEngine.readChipTemp(),
        readAnalog: (pinId, unit) => sensorEngine.readAnalog(pinId, unit),
        getSensorSnapshot: () => sensorEngine.getSnapshot(),
        tickSensors: now => {
            sensorEngine.tick(now);
            notify(false);
        },
        getMillis: () => Math.max(0, Date.now() - timerStartMs),
        resetTimer: () => {
            timerStartMs = Date.now();
        },
        sendSerial: (busId, text) => {
            print(`[模拟][UART:${busId}] ${String(text)}`);
        },
        getLastSerialLine: () => lastSerialLine,
        i2cWrite: (busId, addr, reg, value) => {
            i2cRegs[`${busId}:${addr}:${reg}`] = Number(value) & 0xff;
            notify(false);
        },
        i2cRead: (busId, addr, reg) => {
            const key = `${busId}:${addr}:${reg}`;
            return Object.prototype.hasOwnProperty.call(i2cRegs, key) ? i2cRegs[key] : 0;
        },
        spiTransfer: (busId, pinId, value) => {
            const v = Number(value) & 0xff;
            inputs[`${busId}.${pinId}.spi`] = v;
            return v;
        },
        wifiConnect: (ssid, cred) => {
            wifiConnected = Boolean(String(ssid || '').trim());
            inputs['net.wifi.ssid'] = String(ssid || '');
            inputs['net.wifi.cred'] = String(cred || '');
            print(`[模拟] Wi-Fi ${wifiConnected ? '已连接' : '连接失败'}: ${ssid}`);
            notify(false);
        },
        isWifiConnected: () => wifiConnected,
        mqttPublish: (topic, payload) => {
            inputs[`net.mqtt.${topic}`] = String(payload);
            print(`[模拟] MQTT [${topic}]: ${payload}`);
            notify(false);
        },
        beep: (deviceId, freqHz, durationMs) => {
            inputs[`${deviceId}.freqHz`] = Number(freqHz) || 0;
            inputs[`${deviceId}.durationMs`] = Number(durationMs) || 0;
            notify(false);
        },
        setReturnValue: value => {
            lastReturnValue = value;
        },
        getReturnValue: () => lastReturnValue,
        getInput: (sourceId, channel) => inputs[`${sourceId}.${channel}`],
        getLocalValues: () => Object.assign({}, local),
        dispose: () => {
            clearInterval(poll);
            poll = null;
            clearScheduledTimers();
            vm.runtime.removeListener('PROJECT_START', onStart);
            vm.runtime.removeListener('PROJECT_STOP_ALL', onStop);
            listeners.clear();
            inputs = {};
            local = {};
            i2cRegs = {};
            sensorEngine.reset();
        }
    };
};
