import PropTypes from 'prop-types';
import React from 'react';
import bindAll from 'lodash.bindall';

// 设计器画布、页面缩略图与舞台共用的屏幕渲染器。
// 所有坐标均为屏幕逻辑像素（基准 240×320），通过 scale 等比缩放。

const num = (v, fallback) => (typeof v === 'number' && isFinite(v) ? v : fallback);

/**
 * 读取控件属性；若存在绑定且提供了运行时变量值，则优先使用运行时值。
 * @param {object} widget 控件
 * @param {string} property 属性名
 * @param {object} values 运行时变量值
 * @returns {*} 属性值
 */
const resolveProp = (widget, property, values) => {
    const props = widget.props || {};
    const binding = (widget.bindings || []).find(b => b.property === property);
    if (binding && values) {
        let v = values[binding.variableId];
        if (typeof v === 'undefined' || v === null) v = binding.fallback;
        if (typeof v !== 'undefined' && v !== null) {
            const t = binding.transform;
            if (t && typeof v === 'number') {
                if (typeof t.scale === 'number') v *= t.scale;
                if (typeof t.offset === 'number') v += t.offset;
            }
            if (t && t.invert && typeof v === 'boolean') v = !v;
            return v;
        }
    }
    return props[property];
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
        position: 'absolute',
        left: num(widget.x, 0),
        top: num(widget.y, 0),
        width: num(widget.width, 0),
        height: num(widget.height, 0),
        boxSizing: 'border-box',
        overflow: 'hidden',
        display: 'flex',
        alignItems: 'center'
    }, borderStyle(style), {
        borderRadius: num(style.borderRadius, 0)
    });
};

const renderLabel = (widget, values) => {
    const style = widget.style || {};
    const text = resolveProp(widget, 'text', values);
    return (
        <div
            style={Object.assign(baseBox(widget), {
                backgroundColor: style.backgroundColor || 'transparent',
                padding: num(style.padding, 0)
            }, textStyle(style, '#FFFFFF'))}
        >
            <span style={{width: '100%', textAlign: style.textAlign || 'left', whiteSpace: 'pre-wrap'}}>
                {typeof text === 'undefined' || text === null ? '' : String(text)}
            </span>
        </div>
    );
};

const renderButton = (widget, values) => {
    const style = widget.style || {};
    const text = resolveProp(widget, 'text', values);
    return (
        <div
            style={Object.assign(baseBox(widget), {
                backgroundColor: style.backgroundColor || '#4C97FF',
                padding: num(style.padding, 0),
                opacity: widget.disabled ? 0.5 : 1
            }, textStyle(style, '#FFFFFF'), {justifyContent: style.textAlign === 'left' ? 'flex-start' :
                (style.textAlign === 'right' ? 'flex-end' : 'center')})}
        >
            <span style={{width: '100%', textAlign: style.textAlign || 'center'}}>
                {typeof text === 'undefined' || text === null ? '' : String(text)}
            </span>
        </div>
    );
};

const renderRect = widget => {
    const style = widget.style || {};
    return (
        <div
            style={Object.assign(baseBox(widget), {
                backgroundColor: style.backgroundColor || '#1E293B'
            })}
        />
    );
};

const renderBar = (widget, values) => {
    const style = widget.style || {};
    const props = widget.props || {};
    const min = num(props.min, 0);
    const max = num(props.max, 100);
    const raw = Number(resolveProp(widget, 'value', values));
    const value = isFinite(raw) ? raw : min;
    const ratio = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
    const radius = num(style.borderRadius, Math.floor(num(widget.height, 0) / 2));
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
                    backgroundColor: style.backgroundColor || '#22C55E',
                    borderRadius: radius
                }}
            />
        </div>
    );
};

// P1 之外的控件类型（如图标、指示灯等）以占位外观渲染，保证页面不缺元素。
const renderFallback = (widget, values) => {
    const style = widget.style || {};
    if (widget.type === 'led') {
        const on = Boolean(resolveProp(widget, 'on', values));
        const props = widget.props || {};
        return (
            <div
                style={Object.assign(baseBox(widget), {
                    backgroundColor: on ? (props.onColor || '#22C55E') : (props.offColor || style.backgroundColor ||
                        '#475569'),
                    borderRadius: '50%'
                })}
            />
        );
    }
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

const RENDERERS = {
    label: renderLabel,
    button: renderButton,
    rect: renderRect,
    bar: renderBar
};

class ScreenRenderer extends React.Component {
    constructor (props) {
        super(props);
        bindAll(this, ['handleWidgetClick']);
    }
    handleWidgetClick (e) {
        const {onWidgetEvent} = this.props;
        if (typeof onWidgetEvent === 'function') {
            onWidgetEvent(e.currentTarget.getAttribute('data-widget-id'), 'onClick');
        }
    }
    render () {
        const {page, values, scale, mode, onWidgetEvent, overlay} = this.props;
        if (!page) return null;
        const s = typeof scale === 'number' && scale > 0 ? scale : 1;
        const width = num(page.width, 240);
        const height = num(page.height, 320);
        const widgets = (page.widgets || [])
            .filter(w => w.visible !== false)
            .slice()
            .sort((a, b) => num(a.zIndex, 0) - num(b.zIndex, 0));
        const interactive = mode === 'run' && typeof onWidgetEvent === 'function';

        return (
            <div
                data-testid="screen-render-root"
                data-mode={mode || 'design'}
                data-page-id={page.id}
                data-scale={s}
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
                        return (
                            <div
                                key={widget.id}
                                data-testid={`screen-render-widget-${widget.id}`}
                                data-widget-id={widget.id}
                                data-widget-type={widget.type}
                                onClick={interactive ? this.handleWidgetClick : null}
                                style={{
                                    position: 'absolute',
                                    left: 0,
                                    top: 0,
                                    width: '100%',
                                    height: '100%',
                                    pointerEvents: interactive ? 'auto' : 'none',
                                    cursor: interactive && widget.type === 'button' ? 'pointer' : 'default'
                                }}
                            >
                                {render(widget, values)}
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
