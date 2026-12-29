import PropTypes from 'prop-types';
import React from 'react';
import bindAll from 'lodash.bindall';
import {getProjectState} from '../core';
import ScreenImage, {isValidImageSrc} from './ScreenImage.jsx';

// 设计器画布、页面缩略图与舞台共用的屏幕渲染器。
// 所有坐标均为屏幕逻辑像素（基准 240×320），通过 scale 等比缩放。

const num = (v, fallback) => (typeof v === 'number' && isFinite(v) ? v : fallback);

/**
 * 格式化绑定值，支持 {value} 占位符及常见 printf 风格（%d / %f / %.Nf / %s）。
 * @param {*} value 原始值
 * @param {string} format 格式模板
 * @returns {*} 格式化后的值
 */
export const formatBindingValue = (value, format) => {
    if (!format || typeof format !== 'string') return value;
    try {
        if (format.indexOf('{value}') >= 0) {
            return format.split('{value}').join(String(value));
        }
        const re = /%([+-]?\d*(?:\.\d+)?)([dfs])/;
        if (re.test(format)) {
            return format.replace(re, (match, spec, kind) => {
                if (kind === 's') return String(value);
                const n = Number(value);
                if (!isFinite(n)) return String(value);
                if (kind === 'd') return String(Math.round(n));
                const dot = spec.indexOf('.');
                const digits = dot >= 0 ? Math.min(10, Math.max(0, parseInt(spec.slice(dot + 1), 10) || 0)) : 2;
                return n.toFixed(digits);
            }).replace(/%%/g, '%');
        }
        return format;
    } catch (e) {
        return value;
    }
};

const findBinding = (widget, property) => {
    const bindings = widget.bindings || [];
    return bindings.find(b => (
        b.property === property ||
        b.property === `props.${property}` ||
        b.property === `style.${property}`
    )) || null;
};

/**
 * 读取控件属性。
 * 优先级：绑定变量值（read / two_way） > widgetOverrides > widget.props。
 * @param {object} widget 控件
 * @param {string} property 属性名
 * @param {object} values 运行时变量值
 * @param {object} widgetOverrides 运行时未绑定属性覆盖
 * @returns {*} 属性值
 */
export const resolveProp = (widget, property, values, widgetOverrides) => {
    const props = widget.props || {};
    const binding = findBinding(widget, property);
    if (binding && binding.direction !== 'write' && values) {
        let v = values[binding.variableId];
        if (typeof v === 'undefined' || v === null) v = binding.fallback;
        if (typeof v !== 'undefined' && v !== null) {
            const t = binding.transform;
            if (t && typeof v === 'number') {
                if (typeof t.scale === 'number') v *= t.scale;
                if (typeof t.offset === 'number') v += t.offset;
            }
            if (t && t.invert && typeof v === 'boolean') v = !v;
            if (binding.format) v = formatBindingValue(v, binding.format);
            return v;
        }
    }
    const overrides = widgetOverrides && widgetOverrides[widget.id];
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, property)) {
        return overrides[property];
    }
    return props[property];
};

const resolveStyleProp = (widget, property, values, widgetOverrides, fallback) => {
    const style = widget.style || {};
    const resolved = resolveProp(widget, property, values, widgetOverrides);
    if (typeof resolved !== 'undefined' && resolved !== null && resolved !== '') {
        return resolved;
    }
    return style[property] || fallback;
};

const textStyle = (style, fallbackColor) => ({
    color: style.textColor || fallbackColor,
    fontSize: num(style.fontSize, 14),
    fontWeight: style.fontWeight === 'bold' ? 'bold' : (style.fontWeight === 'medium' ? 500 : 'normal'),
    textAlign: style.textAlign || 'left',
    justifyContent: style.textAlign === 'center' ? 'center' : (style.textAlign === 'right' ? 'flex-end' : 'flex-start')
});

const borderStyle = style => (style.borderWidth ? {
    border: `${style.borderWidth}px solid ${style.borderColor || '#000000'}`
} : null);

const baseBox = widget => {
    const style = widget.style || {};
    return Object.assign({
        position: 'relative',
        width: '100%',
        height: '100%',
        boxSizing: 'border-box',
        overflow: 'hidden',
        display: 'flex',
        alignItems: 'center'
    }, borderStyle(style), {
        borderRadius: num(style.borderRadius, 0)
    });
};

const renderLabel = (widget, ctx) => {
    const style = widget.style || {};
    const text = resolveProp(widget, 'text', ctx.values, ctx.widgetOverrides);
    const bg = resolveStyleProp(widget, 'backgroundColor', ctx.values, ctx.widgetOverrides, 'transparent');
    const color = resolveStyleProp(widget, 'textColor', ctx.values, ctx.widgetOverrides, '#FFFFFF');
    return (
        <div
            style={Object.assign(baseBox(widget), {
                backgroundColor: bg,
                padding: num(style.padding, 0)
            }, textStyle(style, color), {color})}
        >
            <span style={{width: '100%', textAlign: style.textAlign || 'left', whiteSpace: 'pre-wrap'}}>
                {typeof text === 'undefined' || text === null ? '' : String(text)}
            </span>
        </div>
    );
};

const renderButton = (widget, ctx) => {
    const style = widget.style || {};
    const text = resolveProp(widget, 'text', ctx.values, ctx.widgetOverrides);
    const bg = resolveStyleProp(widget, 'backgroundColor', ctx.values, ctx.widgetOverrides, '#4C97FF');
    const color = resolveStyleProp(widget, 'textColor', ctx.values, ctx.widgetOverrides, '#FFFFFF');
    return (
        <div
            style={Object.assign(baseBox(widget), {
                backgroundColor: bg,
                padding: num(style.padding, 0),
                opacity: widget.disabled ? 0.5 : 1
            }, textStyle(style, color), {
                color,
                justifyContent: style.textAlign === 'left' ? 'flex-start' :
                    (style.textAlign === 'right' ? 'flex-end' : 'center')
            })}
        >
            <span style={{width: '100%', textAlign: style.textAlign || 'center'}}>
                {typeof text === 'undefined' || text === null ? '' : String(text)}
            </span>
        </div>
    );
};

const renderRect = (widget, ctx) => {
    const bg = resolveStyleProp(widget, 'backgroundColor', ctx.values, ctx.widgetOverrides, '#1E293B');
    return (
        <div
            style={Object.assign(baseBox(widget), {
                backgroundColor: bg
            })}
        />
    );
};

const renderBar = (widget, ctx) => {
    const style = widget.style || {};
    const props = widget.props || {};
    const min = num(props.min, 0);
    const max = num(props.max, 100);
    const raw = Number(resolveProp(widget, 'value', ctx.values, ctx.widgetOverrides));
    const value = isFinite(raw) ? raw : min;
    const ratio = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
    const radius = num(style.borderRadius, Math.floor(num(widget.height, 0) / 2));
    const fillColor = resolveStyleProp(widget, 'backgroundColor', ctx.values, ctx.widgetOverrides, '#22C55E');
    return (
        <div
            style={Object.assign(baseBox(widget), {
                backgroundColor: props.trackColor || style.trackColor || '#334155',
                borderRadius: radius
            })}
        >
            <div
                data-bar-ratio={ratio}
                style={{
                    width: `${ratio * 100}%`,
                    height: '100%',
                    backgroundColor: fillColor,
                    borderRadius: radius
                }}
            />
        </div>
    );
};

const renderLed = (widget, ctx) => {
    const props = widget.props || {};
    const on = Boolean(resolveProp(widget, 'on', ctx.values, ctx.widgetOverrides));
    const onColor = props.onColor || resolveStyleProp(widget, 'backgroundColor', ctx.values, ctx.widgetOverrides,
        '#22C55E');
    const offColor = props.offColor || '#475569';
    return (
        <div
            data-led-on={on ? 'true' : 'false'}
            style={Object.assign(baseBox(widget), {
                backgroundColor: on ? onColor : offColor,
                borderRadius: '50%',
                border: '2px solid rgba(255, 255, 255, 0.25)',
                boxShadow: on ? `0 0 10px ${onColor}, inset 0 0 4px rgba(255,255,255,0.6)` :
                    'inset 0 2px 4px rgba(0,0,0,0.4)'
            })}
        />
    );
};

const renderSlider = (widget, ctx) => {
    const style = widget.style || {};
    const props = widget.props || {};
    const min = num(props.min, 0);
    const max = num(props.max, 100);
    const step = num(props.step, 1) > 0 ? num(props.step, 1) : 1;
    const raw = Number(resolveProp(widget, 'value', ctx.values, ctx.widgetOverrides));
    const value = isFinite(raw) ? Math.max(min, Math.min(max, raw)) : min;
    const ratio = max > min ? (value - min) / (max - min) : 0;
    const trackH = Math.max(4, Math.min(8, Math.round(num(widget.height, 24) * 0.3)));
    const thumbSize = Math.max(12, Math.min(num(widget.height, 24) - 2, 20));
    const accent = style.textColor || '#4C97FF';
    const trackColor = style.backgroundColor || '#334155';
    return (
        <div
            data-slider-value={value}
            style={Object.assign(baseBox(widget), {
                overflow: 'visible',
                opacity: widget.disabled ? 0.5 : 1
            })}
        >
            <div
                style={{
                    position: 'relative',
                    width: '100%',
                    height: trackH,
                    borderRadius: trackH / 2,
                    backgroundColor: trackColor
                }}
            >
                <div
                    style={{
                        width: `${ratio * 100}%`,
                        height: '100%',
                        borderRadius: trackH / 2,
                        backgroundColor: accent
                    }}
                />
                <div
                    style={{
                        position: 'absolute',
                        left: `calc(${ratio * 100}% - ${thumbSize / 2}px)`,
                        top: '50%',
                        transform: 'translateY(-50%)',
                        width: thumbSize,
                        height: thumbSize,
                        borderRadius: '50%',
                        backgroundColor: '#FFFFFF',
                        border: `2px solid ${accent}`,
                        boxSizing: 'border-box',
                        boxShadow: '0 1px 3px rgba(0,0,0,0.35)'
                    }}
                />
            </div>
            {ctx.interactive && !widget.disabled ? (
                <input
                    data-testid={`screen-render-slider-${widget.id}`}
                    data-widget-id={widget.id}
                    max={max}
                    min={min}
                    step={step}
                    style={{
                        position: 'absolute',
                        left: 0,
                        top: 0,
                        width: '100%',
                        height: '100%',
                        margin: 0,
                        opacity: 0,
                        cursor: 'pointer'
                    }}
                    type="range"
                    value={value}
                    onChange={ctx.handleSliderChange}
                />
            ) : null}
        </div>
    );
};

const renderSwitch = (widget, ctx) => {
    const style = widget.style || {};
    const checked = Boolean(resolveProp(widget, 'checked', ctx.values, ctx.widgetOverrides));
    const h = Math.max(16, num(widget.height, 30));
    const knob = Math.max(10, h - 6);
    const onColor = style.backgroundColor || '#22C55E';
    return (
        <div
            data-switch-checked={checked ? 'true' : 'false'}
            style={Object.assign(baseBox(widget), {
                backgroundColor: checked ? onColor : '#475569',
                borderRadius: h / 2,
                padding: 3,
                justifyContent: checked ? 'flex-end' : 'flex-start',
                opacity: widget.disabled ? 0.5 : 1
            })}
        >
            <div
                style={{
                    width: knob,
                    height: knob,
                    borderRadius: '50%',
                    backgroundColor: '#FFFFFF',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.35)'
                }}
            />
        </div>
    );
};

const polar = (cx, cy, r, deg) => {
    const rad = (deg * Math.PI) / 180;
    return {x: cx + (r * Math.cos(rad)), y: cy + (r * Math.sin(rad))};
};

const arcPath = (cx, cy, r, startDeg, endDeg) => {
    const sweep = Math.max(0.01, Math.min(359.9, endDeg - startDeg));
    const start = polar(cx, cy, r, startDeg);
    const end = polar(cx, cy, r, startDeg + sweep);
    const large = sweep > 180 ? 1 : 0;
    const sx = start.x.toFixed(2);
    const sy = start.y.toFixed(2);
    const ex = end.x.toFixed(2);
    const ey = end.y.toFixed(2);
    const rr = r.toFixed(2);
    return `M ${sx} ${sy} A ${rr} ${rr} 0 ${large} 1 ${ex} ${ey}`;
};

const renderGauge = (widget, ctx) => {
    const style = widget.style || {};
    const props = widget.props || {};
    const min = num(props.min, 0);
    const max = num(props.max, 100);
    const resolved = resolveProp(widget, 'value', ctx.values, ctx.widgetOverrides);
    const raw = Number(resolved);
    const value = isFinite(raw) ? raw : min;
    const ratio = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
    const startAngle = num(props.startAngle, 135);
    const endAngle = num(props.endAngle, 405);
    const totalSweep = Math.max(30, endAngle - startAngle);
    const valAngle = startAngle + (totalSweep * ratio);
    const w = Math.max(24, num(widget.width, 120));
    const h = Math.max(24, num(widget.height, 120));
    const size = Math.min(w, h);
    const stroke = Math.max(4, Math.round(size * 0.09));
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.max(6, (size / 2) - stroke - 2);
    const accent = style.textColor || '#38BDF8';
    const bg = style.backgroundColor || '#1E293B';
    const tip = polar(cx, cy, r - (stroke * 0.6), valAngle);
    const displayText = typeof resolved === 'string' && !isFinite(Number(resolved)) ? resolved :
        String(Math.round(value * 10) / 10);
    const unit = props.unit || '';

    return (
        <div
            data-gauge-ratio={ratio}
            style={Object.assign(baseBox(widget), {
                backgroundColor: bg,
                borderRadius: num(style.borderRadius, Math.round(size / 2)),
                justifyContent: 'center'
            })}
        >
            <svg
                height={h}
                viewBox={`0 0 ${w} ${h}`}
                width={w}
            >
                <path
                    d={arcPath(cx, cy, r, startAngle, startAngle + totalSweep)}
                    fill="none"
                    stroke="#334155"
                    strokeLinecap="round"
                    strokeWidth={stroke}
                />
                {ratio > 0 ? (
                    <path
                        d={arcPath(cx, cy, r, startAngle, valAngle)}
                        fill="none"
                        stroke={accent}
                        strokeLinecap="round"
                        strokeWidth={stroke}
                    />
                ) : null}
                <line
                    stroke={accent}
                    strokeLinecap="round"
                    strokeWidth={Math.max(2, Math.round(stroke * 0.35))}
                    x1={cx}
                    x2={tip.x}
                    y1={cy}
                    y2={tip.y}
                />
                <circle
                    cx={cx}
                    cy={cy}
                    fill="#F8FAFC"
                    r={Math.max(2.5, stroke * 0.4)}
                />
                <text
                    dominantBaseline="central"
                    fill="#F8FAFC"
                    fontSize={Math.max(10, Math.round(size * 0.17))}
                    fontWeight="bold"
                    textAnchor="middle"
                    x={cx}
                    y={cy + (size * 0.22)}
                >
                    {displayText}
                </text>
                {unit ? (
                    <text
                        dominantBaseline="central"
                        fill="#94A3B8"
                        fontSize={Math.max(8, Math.round(size * 0.1))}
                        textAnchor="middle"
                        x={cx}
                        y={cy + (size * 0.36)}
                    >
                        {unit}
                    </text>
                ) : null}
            </svg>
        </div>
    );
};

/**
 * 从显式传入的 assets/extraFiles 或核心 ProjectStore 中解析图片资源的 Data URL。
 * 确保设计器画布与右侧舞台（未显式传 assets 时）均可真实渲染已导入图片。
 * @param {string} assetId 资源 ID
 * @param {Array} [assetsProp] 显式传入的资源列表
 * @param {object} [extraFilesProp] 显式传入的 extraFiles
 * @returns {string} 图片 Data URL 或空字符串
 */
export const resolveAssetImageUrl = (assetId, assetsProp, extraFilesProp) => {
    if (!assetId) return '';
    let entries = assetsProp;
    let extraFiles = extraFilesProp;
    if (!entries || !extraFiles) {
        try {
            const st = getProjectState();
            const proj = st && st.project;
            if (!entries && proj && proj.assets) entries = proj.assets.entries;
            if (!extraFiles && proj) extraFiles = proj.extraFiles;
        } catch (e) {
            // 忽略未初始化 store
        }
    }
    const entry = (entries || []).find(a => a && a.id === assetId);
    if (!entry) return '';
    if (typeof entry.dataUrl === 'string' && isValidImageSrc(entry.dataUrl)) {
        return entry.dataUrl.trim();
    }
    if (entry.relativePath && extraFiles) {
        const b64 = extraFiles[`assets/${entry.relativePath}`];
        if (typeof b64 === 'string' && b64) {
            return `data:${entry.mimeType || 'image/png'};base64,${b64}`;
        }
    }
    return '';
};

const renderImage = (widget, ctx) => {
    const style = widget.style || {};
    const props = widget.props || {};
    const assetId = props.assetId || (widget.assetRefs && widget.assetRefs[0]) || '';
    const assetUrl = assetId ? resolveAssetImageUrl(assetId, ctx.assets, ctx.extraFiles) : '';
    const fallbackSrc = resolveProp(widget, 'src', ctx.values, ctx.widgetOverrides);
    const src = assetUrl || (typeof fallbackSrc === 'string' ? fallbackSrc : '');
    const fit = props.fit || 'contain';
    const alt = props.alt || assetId || '图片';
    const boxStyle = Object.assign(baseBox(widget), {
        backgroundColor: style.backgroundColor || '#1E293B',
        justifyContent: 'center',
        flexDirection: 'column',
        color: '#94A3B8'
    });
    return (
        <ScreenImage
            alt={String(alt)}
            boxStyle={boxStyle}
            fit={fit}
            src={src}
        />
    );
};

const parseSeries = (props, resolvedValue, min, max) => {
    const raw = typeof props.data === 'string' ? props.data : '';
    const parsed = raw.split(',')
        .map(s => Number(s.trim()))
        .filter(n => isFinite(n));
    const count = Math.max(2, Math.min(40, Math.round(num(props.pointCount, 12))));
    const base = parsed.length >= 2 ? parsed.slice(-count) : [min, (min + max) / 2];
    const v = Number(resolvedValue);
    if (isFinite(v)) {
        const next = base.slice();
        next[next.length - 1] = v;
        return next;
    }
    return base;
};

const renderChart = (widget, ctx) => {
    const style = widget.style || {};
    const props = widget.props || {};
    const min = num(props.min, 0);
    const max = num(props.max, 100);
    const span = max > min ? max - min : 1;
    const chartType = props.chartType === 'bar' ? 'bar' : 'line';
    const resolvedVal = resolveProp(widget, 'value', ctx.values, ctx.widgetOverrides);
    const series = parseSeries(props, resolvedVal, min, max);
    const w = Math.max(32, num(widget.width, 180));
    const h = Math.max(24, num(widget.height, 96));
    const pad = 6;
    const innerW = Math.max(8, w - (pad * 2));
    const innerH = Math.max(8, h - (pad * 2));
    const accent = style.textColor || '#38BDF8';
    const bg = style.backgroundColor || '#0F172A';

    const points = series.map((v, i) => {
        const x = pad + (series.length > 1 ? (i / (series.length - 1)) * innerW : innerW / 2);
        const norm = Math.max(0, Math.min(1, (v - min) / span));
        const y = pad + ((1 - norm) * innerH);
        return {x, y, norm};
    });
    const poly = points.map(pt => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
    const barW = Math.max(3, (innerW / series.length) - 3);

    return (
        <div
            data-chart-type={chartType}
            style={Object.assign(baseBox(widget), {
                backgroundColor: bg
            })}
        >
            <svg
                height={h}
                viewBox={`0 0 ${w} ${h}`}
                width={w}
            >
                {[0.25, 0.5, 0.75].map(g => (
                    <line
                        key={g}
                        stroke="rgba(148,163,184,0.2)"
                        strokeDasharray="2 2"
                        strokeWidth="1"
                        x1={pad}
                        x2={w - pad}
                        y1={pad + (innerH * g)}
                        y2={pad + (innerH * g)}
                    />
                ))}
                {chartType === 'bar' ? points.map((pt, idx) => (
                    <rect
                        key={idx}
                        fill={accent}
                        height={Math.max(2, pt.norm * innerH)}
                        rx="2"
                        width={barW}
                        x={pad + (idx * (innerW / series.length)) + 1.5}
                        y={pt.y}
                    />
                )) : (
                    <polyline
                        fill="none"
                        points={poly}
                        stroke={accent}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="2"
                    />
                )}
            </svg>
        </div>
    );
};

// 其余未列入常用 10 类的控件类型以占位外观渲染，保证页面不缺元素。
const renderFallback = widget => {
    const style = widget.style || {};
    return (
        <div
            style={Object.assign(baseBox(widget), {
                backgroundColor: style.backgroundColor || 'rgba(255,255,255,0.08)',
                border: `1px dashed ${style.borderColor || '#94A3B8'}`,
                color: style.textColor || '#CBD5E1',
                fontSize: 10,
                justifyContent: 'center'
            })}
        >
            {widget.type}
        </div>
    );
};

export const RENDERERS = {
    label: renderLabel,
    button: renderButton,
    rect: renderRect,
    bar: renderBar,
    led: renderLed,
    slider: renderSlider,
    switch: renderSwitch,
    gauge: renderGauge,
    arc: renderGauge,
    image: renderImage,
    chart: renderChart
};

class ScreenRenderer extends React.Component {
    constructor (props) {
        super(props);
        bindAll(this, ['handleWidgetClick', 'handleSliderChange']);
    }

    findWidgetById (id) {
        const widgets = (this.props.page && this.props.page.widgets) || [];
        return widgets.find(w => w.id === id) || null;
    }

    handleWidgetClick (e) {
        const {onWidgetEvent, values, widgetOverrides} = this.props;
        if (typeof onWidgetEvent !== 'function') return;
        const id = e.currentTarget.getAttribute('data-widget-id');
        const widget = this.findWidgetById(id);
        if (!widget || widget.disabled) return;
        if (widget.type === 'slider') return;
        if (widget.type === 'switch') {
            const checked = Boolean(resolveProp(widget, 'checked', values, widgetOverrides));
            onWidgetEvent(widget.id, 'onCheckedChanged', !checked);
            return;
        }
        const meta = widget.type === 'button' && widget.props && widget.props.navigatePageId ?
            {navigatePageId: widget.props.navigatePageId} : null;
        onWidgetEvent(widget.id, 'onClick', void 0, meta);
    }

    handleSliderChange (e) {
        const {onWidgetEvent} = this.props;
        if (typeof onWidgetEvent !== 'function') return;
        const id = e.currentTarget.getAttribute('data-widget-id');
        const widget = this.findWidgetById(id);
        if (!widget || widget.disabled) return;
        const nextVal = Number(e.target.value);
        if (isFinite(nextVal)) {
            onWidgetEvent(widget.id, 'onValueChanged', nextVal);
        }
    }

    render () {
        const {page, values, widgetOverrides, assets, extraFiles, scale, mode, onWidgetEvent, overlay} = this.props;
        if (!page) return null;
        const s = typeof scale === 'number' && scale > 0 ? scale : 1;
        const width = num(page.width, 240);
        const height = num(page.height, 320);
        const widgets = (page.widgets || [])
            .filter(w => w.visible !== false)
            .slice()
            .sort((a, b) => num(a.zIndex, 0) - num(b.zIndex, 0));
        const interactive = mode === 'run' && typeof onWidgetEvent === 'function';
        const ctx = {
            values,
            widgetOverrides,
            assets,
            extraFiles,
            interactive,
            handleSliderChange: this.handleSliderChange
        };

        return (
            <div
                data-mode={mode || 'design'}
                data-page-id={page.id}
                data-scale={s}
                data-testid="screen-render-root"
                style={{
                    position: 'relative',
                    width: width * s,
                    height: height * s,
                    overflow: 'hidden',
                    flexShrink: 0
                }}
            >
                <div
                    data-testid="screen-render-screen"
                    style={{
                        position: 'absolute',
                        left: 0,
                        top: 0,
                        width,
                        height,
                        transform: `scale(${s})`,
                        transformOrigin: '0 0',
                        backgroundColor: page.backgroundColor || '#000000',
                        overflow: 'hidden',
                        fontFamily: '"Helvetica Neue", Helvetica, Arial, sans-serif'
                    }}
                >
                    {widgets.map(widget => {
                        const render = RENDERERS[widget.type] || renderFallback;
                        const canInteract = interactive && !widget.disabled;
                        const isPointer = canInteract && (
                            widget.type === 'button' || widget.type === 'switch' || widget.type === 'slider'
                        );
                        return (
                            <div
                                key={widget.id}
                                data-testid={`screen-render-widget-${widget.id}`}
                                data-widget-id={widget.id}
                                data-widget-type={widget.type}
                                style={{
                                    position: 'absolute',
                                    left: num(widget.x, 0),
                                    top: num(widget.y, 0),
                                    width: num(widget.width, 0),
                                    height: num(widget.height, 0),
                                    pointerEvents: canInteract ? 'auto' : 'none',
                                    cursor: isPointer ? 'pointer' : 'default'
                                }}
                                onClick={canInteract ? this.handleWidgetClick : null}
                            >
                                {render(widget, ctx)}
                            </div>
                        );
                    })}
                    {overlay}
                </div>
            </div>
        );
    }
}

ScreenRenderer.propTypes = {
    page: PropTypes.shape({
        id: PropTypes.string,
        name: PropTypes.string,
        width: PropTypes.number,
        height: PropTypes.number,
        backgroundColor: PropTypes.string,
        widgets: PropTypes.arrayOf(PropTypes.shape({}))
    }),
    values: PropTypes.objectOf(PropTypes.oneOfType([PropTypes.bool, PropTypes.number, PropTypes.string])),
    widgetOverrides: PropTypes.objectOf(PropTypes.shape({})),
    assets: PropTypes.arrayOf(PropTypes.shape({})),
    extraFiles: PropTypes.objectOf(PropTypes.string),
    scale: PropTypes.number,
    mode: PropTypes.oneOf(['design', 'run']),
    onWidgetEvent: PropTypes.func,
    /** 设计器叠加层（选中框等），位于逻辑像素坐标系内 */
    overlay: PropTypes.node
};

ScreenRenderer.defaultProps = {
    scale: 1,
    mode: 'design'
};

export default ScreenRenderer;
