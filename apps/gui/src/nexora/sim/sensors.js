// 运行时模拟传感器引擎：在模拟运行期间生成平滑变化的传感器数据，并支持手动注入覆盖。
const round1 = n => Math.round(n * 10) / 10;
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

const METRIC_DEFAULTS = {
    temperature: {base: 24.5, amp: 2.0, periodMs: 12000, min: -40, max: 85, round: round1},
    humidity: {base: 55.0, amp: 5.0, periodMs: 15000, min: 0, max: 100, round: round1},
    light: {base: 500, amp: 120, periodMs: 10000, min: 0, max: 10000, round: Math.round},
    distance: {base: 45, amp: 15, periodMs: 8000, min: 2, max: 400, round: round1},
    chipTemp: {base: 38.5, amp: 1.5, periodMs: 16000, min: 10, max: 95, round: round1},
    adcRaw: {base: 2048, amp: 512, periodMs: 9000, min: 0, max: 4095, round: Math.round}
};

const DRIVER_METRICS = {
    dht11: ['temperature', 'humidity'],
    dht22: ['temperature', 'humidity'],
    ds18b20: ['temperature']
};

const hashPhase = key => {
    let h = 0;
    const s = String(key || '');
    for (let i = 0; i < s.length; i += 1) {
        h = ((h * 31) + s.charCodeAt(i)) % 360;
    }
    return (h * Math.PI) / 180;
};

const waveValue = (spec, elapsedMs, phase) => {
    const angle = ((elapsedMs / spec.periodMs) * Math.PI * 2) + phase;
    const raw = spec.base + (Math.sin(angle) * spec.amp);
    return spec.round(clamp(raw, spec.min, spec.max));
};

export const createSensorEngine = ({getProject}) => {
    let startedAt = Date.now();
    let manual = {};
    let current = {};
    let lastValid = {};

    const reset = () => {
        startedAt = Date.now();
        manual = {};
        current = {};
        lastValid = {};
    };

    const setManual = (sourceId, channel, value) => {
        const key = `${sourceId}.${channel}`;
        manual[key] = value;
        current[key] = value;
        lastValid[key] = value;
    };

    const clearManual = (sourceId, channel) => {
        delete manual[`${sourceId}.${channel}`];
    };

    const hasManual = (sourceId, channel) =>
        Object.prototype.hasOwnProperty.call(manual, `${sourceId}.${channel}`);

    const getManual = (sourceId, channel) => manual[`${sourceId}.${channel}`];

    const computeMetric = (sourceId, metric, now) => {
        const key = `${sourceId}.${metric}`;
        if (Object.prototype.hasOwnProperty.call(manual, key)) return manual[key];
        const spec = METRIC_DEFAULTS[metric] || METRIC_DEFAULTS.temperature;
        const elapsed = Math.max(0, now - startedAt);
        const val = waveValue(spec, elapsed, hashPhase(key));
        current[key] = val;
        lastValid[key] = val;
        return val;
    };

    const tick = (now = Date.now()) => {
        const project = getProject();
        const peripherals = (project && project.hardware && project.hardware.peripherals) || [];
        const pins = (project && project.hardware && project.hardware.pins) || [];

        computeMetric('chip', 'chipTemp', now);

        peripherals.forEach(p => {
            if (p.kind !== 'sensor') return;
            const driver = p.config && p.config.driver ? String(p.config.driver).toLowerCase() : '';
            const metrics = DRIVER_METRICS[driver] || ['temperature', 'humidity'];
            metrics.forEach(metric => computeMetric(p.id, metric, now));
        });

        pins.forEach(pin => {
            if (pin.mode !== 'adc') return;
            computeMetric(pin.id, 'adcRaw', now);
        });
    };

    const readSensor = (periphId, metric, now = Date.now()) => {
        const key = `${periphId}.${metric}`;
        if (Object.prototype.hasOwnProperty.call(manual, key)) return Number(manual[key]) || 0;
        const project = getProject();
        const peripherals = (project && project.hardware && project.hardware.peripherals) || [];
        const periph = peripherals.find(p => p.id === periphId);
        if (!periph) {
            return Object.prototype.hasOwnProperty.call(lastValid, key) ? lastValid[key] : 0;
        }
        return computeMetric(periphId, metric || 'temperature', now);
    };

    const readChipTemp = (now = Date.now()) => {
        if (Object.prototype.hasOwnProperty.call(manual, 'chip.temperature')) {
            return Number(manual['chip.temperature']) || 0;
        }
        if (Object.prototype.hasOwnProperty.call(manual, 'chip.chipTemp')) {
            return Number(manual['chip.chipTemp']) || 0;
        }
        return computeMetric('chip', 'chipTemp', now);
    };

    const readAnalog = (pinId, unit, now = Date.now()) => {
        const u = unit === 'mv' ? 'mv' : 'raw';
        const directKey = `${pinId}.${u}`;
        if (Object.prototype.hasOwnProperty.call(manual, directKey)) {
            return Math.round(Number(manual[directKey]) || 0);
        }
        if (Object.prototype.hasOwnProperty.call(manual, `${pinId}.adc`)) {
            const rawVal = clamp(Math.round(Number(manual[`${pinId}.adc`]) || 0), 0, 4095);
            return u === 'mv' ? Math.round((rawVal * 3300) / 4095) : rawVal;
        }
        const raw = computeMetric(pinId, 'adcRaw', now);
        return u === 'mv' ? Math.round((raw * 3300) / 4095) : raw;
    };

    const getSnapshot = () => Object.assign({}, current, manual);

    return {
        reset,
        tick,
        setManual,
        clearManual,
        hasManual,
        getManual,
        readSensor,
        readChipTemp,
        readAnalog,
        getSnapshot
    };
};
