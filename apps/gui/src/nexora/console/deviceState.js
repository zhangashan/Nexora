/**
 * 设备连接状态共享存储：ConsolePanel 写入，顶栏 DeviceStatus 订阅显示。
 * 状态：disconnected（未连接）| connecting（连接中）| connected（已连接）
 *      | reconnecting（重连中）| error（错误）
 */
export const DEVICE_STATUSES = ['disconnected', 'connecting', 'connected', 'reconnecting', 'error'];

let state = {
    status: 'disconnected',
    port: null,
    label: null,
    baudRate: null,
    purpose: null,
    simulated: true,
    error: null
};

const listeners = new Set();

export const getDeviceState = () => state;

export const setDeviceState = patch => {
    state = {...state, ...patch};
    listeners.forEach(fn => fn(state));
    return state;
};

export const subscribeDeviceState = fn => {
    listeners.add(fn);
    return () => listeners.delete(fn);
};

export const resetDeviceState = () => setDeviceState({
    status: 'disconnected',
    port: null,
    label: null,
    baudRate: null,
    purpose: null,
    simulated: true,
    error: null
});
