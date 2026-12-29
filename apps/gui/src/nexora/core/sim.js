import {toWidgetOverrides} from '@nexora/contracts';
import {bus, getService} from './index';

// sim 服务未提供时的兜底适配：直接驱动 VM 的绿旗/停止。
const fallbacks = new WeakMap();
const noop = () => {};

const createFallback = vm => {
    const listeners = new Set();
    let running = false;
    const getState = () => {
        const stage = vm.runtime && vm.runtime.getTargetForStage();
        const values = {};
        if (stage) {
            Object.keys(stage.variables).forEach(id => {
                values[id] = stage.variables[id].value;
            });
        }
        return {running, pageId: null, values, widgetOverrides: {}};
    };
    const set = next => {
        running = next;
        bus.emit('sim.state', {running});
        listeners.forEach(fn => fn(getState()));
    };
    return {
        start: () => {
            vm.greenFlag();
            set(true);
            return Promise.resolve();
        },
        stop: () => {
            vm.stopAll();
            set(false);
            return Promise.resolve();
        },
        getState,
        subscribe: fn => {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        setValue: noop,
        triggerEvent: noop,
        setInput: noop,
        injectSerial: noop
    };
};

export const getSim = vm => {
    const sim = getService('sim');
    if (sim) return sim;
    if (!vm) return null;
    if (!fallbacks.has(vm)) fallbacks.set(vm, createFallback(vm));
    return fallbacks.get(vm);
};

// 读取并补齐 widgetOverrides
export const readSimState = sim => {
    const state = sim.getState();
    if (state.widgetOverrides) return state;
    const local = typeof sim.getLocalValues === 'function' ? sim.getLocalValues() : {};
    return {...state, widgetOverrides: toWidgetOverrides(local)};
};
