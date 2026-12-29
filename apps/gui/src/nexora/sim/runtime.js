// SimRuntime 的 P1 最小实现（契约见 packages/contracts/src/blocks.ts）。
// 变量值存放在 VM 舞台变量中；控件未绑定属性、引脚、模块状态存放在本对象。
import {findWidget, listVariables} from '../blocks/provider';
import {fromVmValue, readVariable, syncVariablesToVm, toVmValue, writeVariable} from '../blocks/variables';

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

export const createSimRuntime = ({vm, getProject, bus, trigger}) => {
    const listeners = new Set();
    let running = false;
    let pageId = null;
    let local = {};
    let inputs = {};
    let poll = null;
    let last = '';

    const getState = () => {
        const project = getProject();
        const values = {};
        listVariables(project).forEach(def => {
            values[def.id] = fromVmValue(def, readVariable(vm, project, def.id));
        });
        return {running, pageId: running ? pageId : entryPage(project), values};
    };
    const notify = force => {
        const state = getState();
        const sig = JSON.stringify([state, local]);
        if (!force && sig === last) return;
        last = sig;
        Array.from(listeners).forEach(fn => fn(state));
    };
    const resetValues = () => {
        const project = getProject();
        syncVariablesToVm(vm, project);
        listVariables(project).forEach(def => writeVariable(vm, project, def.id, def.initialValue));
        local = {};
    };
    const setRunning = next => {
        if (running === next) return;
        running = next;
        clearInterval(poll);
        poll = null;
        if (running) {
            pageId = entryPage(getProject());
            resetValues();
            poll = setInterval(() => notify(false), 33);
        } else {
            resetValues();
        }
        bus.emit('sim.state', {running});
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
        const binding = bindingFor(widget, prop);
        if (binding) writeVariable(vm, project, binding.variableId, value);
        else local[`${widgetId}.${prop}`] = value;
        notify(false);
        return true;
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
        },
        setInput: (sourceId, channel, value) => {
            inputs[`${sourceId}.${channel}`] = value;
        },
        injectSerial: text => print(text),
        // 以下为 P1 内部扩展，供积木实现使用
        print,
        getWidgetValue,
        setWidgetValue,
        getInput: (sourceId, channel) => inputs[`${sourceId}.${channel}`],
        getLocalValues: () => Object.assign({}, local),
        dispose: () => {
            clearInterval(poll);
            vm.runtime.removeListener('PROJECT_START', onStart);
            vm.runtime.removeListener('PROJECT_STOP_ALL', onStop);
            listeners.clear();
            inputs = {};
        }
    };
};
