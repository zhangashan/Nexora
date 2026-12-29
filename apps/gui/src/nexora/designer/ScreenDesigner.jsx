import PropTypes from 'prop-types';
import React from 'react';
import bindAll from 'lodash.bindall';

import {dispatchPatch, setActivePage, setSelection, useProject} from '../core';
import ScreenRenderer from '../screen-render/ScreenRenderer.jsx';
import AssetDrawer from './AssetDrawer.jsx';
import BindingEditor from './BindingEditor.jsx';
import {buildSelectImageAssetActions} from './asset-ops';
import ColorInput from './ColorInput.jsx';
import CommitInput from './CommitInput.jsx';
import Field from './PropertyField.jsx';
import SectionTitle from './SectionTitle.jsx';
import {
    COMMON_WIDGET_TYPES,
    buildAddPageActions,
    buildAddWidgetActions,
    buildDeletePageActions,
    buildDuplicatePageActions,
    buildMoveWidgetActions,
    buildRemoveWidgetActions,
    buildSetBindingActions,
    buildUpdateWidgetActions,
    findPage,
    findWidget,
    sortedPages
} from './page-ops';

// Scratch 风格配色
const C = {
    primary: '#E5F0FF',
    secondary: '#E9F1FC',
    tertiary: '#D9E3F2',
    white: '#FFFFFF',
    text: '#575E75',
    blue: '#4C97FF',
    purple: '#855CD6',
    border: 'rgba(0, 0, 0, 0.15)',
    workspace: '#F9F9F9'
};
const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

const WIDGET_LABELS = {
    label: '文本',
    button: '按钮',
    rect: '矩形',
    bar: '进度条',
    led: '指示灯',
    slider: '滑块',
    switch: '开关',
    gauge: '仪表盘',
    image: '图片',
    chart: '图表'
};

const inputStyle = {
    fontFamily: FONT,
    fontSize: 12,
    color: C.text,
    border: `1px solid ${C.tertiary}`,
    borderRadius: 4,
    padding: '3px 6px',
    backgroundColor: C.primary,
    outline: 'none',
    width: '100%',
    boxSizing: 'border-box',
    minWidth: 0
};
const ZOOM_PRESETS = [0.5, 0.75, 1, 1.5, 2];
const THUMB_WIDTH = 96;
const isNil = v => typeof v === 'undefined' || v === null;

const buttonStyle = (variant, disabled) => ({
    fontFamily: FONT,
    fontSize: 12,
    fontWeight: 'bold',
    padding: '5px 10px',
    borderRadius: 16,
    border: variant === 'primary' ? 'none' : `1px solid ${C.border}`,
    backgroundColor: variant === 'primary' ? C.blue : C.white,
    color: variant === 'primary' ? C.white : C.text,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.5 : 1,
    outline: 'none',
    whiteSpace: 'nowrap'
});

const panelStyle = {
    backgroundColor: C.white,
    borderRadius: 8,
    border: `1px solid ${C.tertiary}`,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden'
};

class ScreenDesigner extends React.Component {
    constructor (props) {
        super(props);
        bindAll(this, [
            'handleAddPage',
            'handleDuplicatePage',
            'handleDeletePage',
            'handleThumbClick',
            'handleAddWidgetClick',
            'handleDeleteWidget',
            'handleWidgetFieldCommit',
            'handleWidgetBoolChange',
            'handleWidgetSelectChange',
            'handleSetBinding',
            'handlePageFieldCommit',
            'handleWidgetMouseDown',
            'handleCanvasMouseDown',
            'handleWindowMouseMove',
            'handleWindowMouseUp',
            'handleKeyDown',
            'handleZoomChange',
            'handleToggleAssets',
            'handleImageAssetSelect'
        ]);
        this.state = {zoom: 1, drag: null, showAssets: false};
    }

    componentDidMount () {
        window.addEventListener('keydown', this.handleKeyDown);
    }

    componentWillUnmount () {
        window.removeEventListener('keydown', this.handleKeyDown);
        this.stopDragListeners();
    }

    getPage () {
        const pages = sortedPages(this.props.project);
        return findPage(this.props.project, this.props.activePageId) || pages[0] || null;
    }

    getSelected () {
        const page = this.getPage();
        const ids = this.props.selectedWidgetIds;
        return page && ids.length ? findWidget(page, ids[0]) : null;
    }

    stopDragListeners () {
        window.removeEventListener('mousemove', this.handleWindowMouseMove);
        window.removeEventListener('mouseup', this.handleWindowMouseUp);
    }

    // ---------- 页面操作 ----------
    handleAddPage () {
        const r = buildAddPageActions(this.props.project);
        if (dispatchPatch(r.actions).applied) setActivePage(r.pageId);
    }

    handleDuplicatePage () {
        const page = this.getPage();
        const r = page && buildDuplicatePageActions(this.props.project, page.id);
        if (r && dispatchPatch(r.actions).applied) setActivePage(r.pageId);
    }

    handleDeletePage () {
        const page = this.getPage();
        const r = page && buildDeletePageActions(this.props.project, page.id);
        if (r && dispatchPatch(r.actions).applied && r.pageId) setActivePage(r.pageId);
    }

    handleThumbClick (e) {
        setActivePage(e.currentTarget.getAttribute('data-page-id'));
    }

    // ---------- 控件操作 ----------
    handleAddWidgetClick (e) {
        const page = this.getPage();
        if (!page) return;
        const r = buildAddWidgetActions(page, e.currentTarget.getAttribute('data-widget-type'));
        if (dispatchPatch(r.actions).applied) setSelection([r.widgetId]);
    }

    handleDeleteWidget () {
        const selected = this.getSelected();
        if (!selected) return;
        if (dispatchPatch(buildRemoveWidgetActions(selected.id)).applied) setSelection([]);
    }

    handleWidgetFieldCommit (field, value) {
        const selected = this.getSelected();
        if (!selected) return;
        const actions = buildUpdateWidgetActions(selected, field, value);
        if (actions.length) dispatchPatch(actions);
    }

    handleWidgetBoolChange (e) {
        const field = e.currentTarget.getAttribute('data-field');
        this.handleWidgetFieldCommit(field, e.target.checked);
    }

    handleWidgetSelectChange (e) {
        const field = e.currentTarget.getAttribute('data-field');
        this.handleWidgetFieldCommit(field, e.target.value);
    }

    handleSetBinding (property, binding) {
        const selected = this.getSelected();
        if (!selected) return;
        const actions = buildSetBindingActions(selected, property, binding);
        if (actions.length) dispatchPatch(actions);
    }

    handlePageFieldCommit (field, value) {
        const page = this.getPage();
        if (!page) return;
        dispatchPatch([{type: 'ui.update_page', pageId: page.id, patch: {[field]: value}}]);
    }

    handleZoomChange (e) {
        this.setState({zoom: Number(e.target.value)});
    }

    handleToggleAssets () {
        this.setState(prev => ({showAssets: !prev.showAssets}));
    }

    handleImageAssetSelect (e) {
        const selected = this.getSelected();
        if (!selected) return;
        const actions = buildSelectImageAssetActions(selected, e.target.value);
        if (actions.length) dispatchPatch(actions);
    }

    // ---------- 画布拖动 ----------
    handleWidgetMouseDown (e) {
        e.stopPropagation();
        e.preventDefault();
        const page = this.getPage();
        const widget = page && findWidget(page, e.currentTarget.getAttribute('data-widget-id'));
        if (!widget) return;
        setSelection([widget.id]);
        if (widget.locked) return;
        this.setState({
            drag: {
                id: widget.id,
                startX: e.clientX,
                startY: e.clientY,
                origX: widget.x,
                origY: widget.y,
                dx: 0,
                dy: 0
            }
        });
        window.addEventListener('mousemove', this.handleWindowMouseMove);
        window.addEventListener('mouseup', this.handleWindowMouseUp);
    }

    handleCanvasMouseDown (e) {
        if (e.target === e.currentTarget || e.target.getAttribute('data-canvas-bg') === 'true') setSelection([]);
    }

    handleWindowMouseMove (e) {
        const d = this.state.drag;
        if (!d) return;
        const scale = this.state.zoom;
        this.setState({
            drag: Object.assign({}, d, {
                dx: (e.clientX - d.startX) / scale,
                dy: (e.clientY - d.startY) / scale
            })
        });
    }

    handleWindowMouseUp (e) {
        const d = this.state.drag;
        this.stopDragListeners();
        this.setState({drag: null});
        const page = this.getPage();
        if (!d || !page) return;
        const widget = findWidget(page, d.id);
        if (!widget) return;
        const scale = this.state.zoom;
        const dx = (e.clientX - d.startX) / scale;
        const dy = (e.clientY - d.startY) / scale;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
        const actions = buildMoveWidgetActions(widget, d.origX + dx, d.origY + dy, page);
        if (actions.length) dispatchPatch(actions);
    }

    handleKeyDown (e) {
        const tag = e.target && e.target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (e.key === 'Delete' || e.key === 'Backspace') {
            if (!this.getSelected()) return;
            e.preventDefault();
            this.handleDeleteWidget();
        }
    }

    renderOverlay (page, previewWidget) {
        const {drag} = this.state;
        return (
            <React.Fragment>
                {page.widgets.filter(w => w.visible !== false)
                    .map(w => {
                        const shown = previewWidget && w.id === previewWidget.id ? previewWidget : w;
                        return (
                            <div
                                key={w.id}
                                data-testid={`designer-widget-hit-${w.id}`}
                                data-widget-id={w.id}
                                style={{
                                    position: 'absolute',
                                    left: shown.x,
                                    top: shown.y,
                                    width: shown.width,
                                    height: shown.height,
                                    cursor: w.locked ? 'not-allowed' : 'move',
                                    zIndex: 1000 + (w.zIndex || 0)
                                }}
                                onMouseDown={this.handleWidgetMouseDown}
                            />
                        );
                    })}
                {previewWidget ? (
                    <div
                        data-dragging={drag ? 'true' : 'false'}
                        data-testid="designer-selection-outline"
                        style={{
                            position: 'absolute',
                            left: previewWidget.x - 2,
                            top: previewWidget.y - 2,
                            width: previewWidget.width + 4,
                            height: previewWidget.height + 4,
                            border: `2px solid ${C.blue}`,
                            borderRadius: 3,
                            boxSizing: 'border-box',
                            pointerEvents: 'none',
                            zIndex: 2000,
                            boxShadow: '0 0 0 1px rgba(255,255,255,0.8)'
                        }}
                    >
                        {['tl', 'tr', 'bl', 'br'].map(pos => (
                            <span
                                key={pos}
                                data-handle={pos}
                                style={{
                                    position: 'absolute',
                                    left: pos[1] === 'l' ? -4 : 'auto',
                                    right: pos[1] === 'r' ? -4 : 'auto',
                                    top: pos[0] === 't' ? -4 : 'auto',
                                    bottom: pos[0] === 'b' ? -4 : 'auto',
                                    width: 8,
                                    height: 8,
                                    borderRadius: 2,
                                    backgroundColor: C.white,
                                    border: `2px solid ${C.blue}`,
                                    boxSizing: 'border-box'
                                }}
                            />
                        ))}
                        <span
                            data-testid="designer-selection-label"
                            style={{
                                position: 'absolute',
                                left: -2,
                                top: previewWidget.y > 18 ? -20 : previewWidget.height + 6,
                                fontSize: 10,
                                lineHeight: '14px',
                                padding: '0 4px',
                                borderRadius: 3,
                                backgroundColor: C.blue,
                                color: C.white,
                                whiteSpace: 'nowrap'
                            }}
                        >
                            {`${Math.round(previewWidget.x)}, ${Math.round(previewWidget.y)}`}
                        </span>
                    </div>
                ) : null}
            </React.Fragment>
        );
    }

    renderTypeSpecificFields (selected, pages) {
        const style = selected.style || {};
        const props = selected.props || {};
        const commit = this.handleWidgetFieldCommit;
        const type = selected.type;

        if (type === 'label' || type === 'button') {
            return (
                <React.Fragment>
                    <Field label="文本">
                        <CommitInput
                            field="text"
                            testId="designer-prop-text"
                            value={isNil(props.text) ? '' : String(props.text)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="文字颜色">
                        <ColorInput
                            field="textColor"
                            testId="designer-prop-text-color"
                            value={style.textColor}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="字号">
                        <CommitInput
                            field="fontSize"
                            min={1}
                            testId="designer-prop-font-size"
                            type="number"
                            value={style.fontSize || 14}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="背景颜色">
                        <ColorInput
                            field="backgroundColor"
                            testId="designer-prop-bg-color"
                            value={style.backgroundColor}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="圆角">
                        <CommitInput
                            field="borderRadius"
                            min={0}
                            testId="designer-prop-border-radius"
                            type="number"
                            value={isNil(style.borderRadius) ? 0 : style.borderRadius}
                            onCommit={commit}
                        />
                    </Field>
                    {type === 'button' ? (
                        <Field label="点击切页">
                            <select
                                data-field="navigatePageId"
                                data-testid="designer-prop-navigate-page"
                                style={inputStyle}
                                value={props.navigatePageId || ''}
                                onChange={this.handleWidgetSelectChange}
                            >
                                <option value="">{'无动作'}</option>
                                {pages.map(p => (
                                    <option
                                        key={p.id}
                                        value={p.id}
                                    >
                                        {p.name}
                                    </option>
                                ))}
                            </select>
                        </Field>
                    ) : null}
                </React.Fragment>
            );
        }

        if (type === 'rect') {
            return (
                <React.Fragment>
                    <Field label="背景颜色">
                        <ColorInput
                            field="backgroundColor"
                            testId="designer-prop-bg-color"
                            value={style.backgroundColor}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="边框颜色">
                        <ColorInput
                            field="borderColor"
                            testId="designer-prop-border-color"
                            value={style.borderColor}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="边框宽">
                        <CommitInput
                            field="borderWidth"
                            min={0}
                            testId="designer-prop-border-width"
                            type="number"
                            value={isNil(style.borderWidth) ? 0 : style.borderWidth}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="圆角">
                        <CommitInput
                            field="borderRadius"
                            min={0}
                            testId="designer-prop-border-radius"
                            type="number"
                            value={isNil(style.borderRadius) ? 0 : style.borderRadius}
                            onCommit={commit}
                        />
                    </Field>
                </React.Fragment>
            );
        }

        if (type === 'bar') {
            return (
                <React.Fragment>
                    <Field label="进度颜色">
                        <ColorInput
                            field="backgroundColor"
                            testId="designer-prop-bg-color"
                            value={style.backgroundColor}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="轨道颜色">
                        <ColorInput
                            field="trackColor"
                            testId="designer-prop-track-color"
                            value={props.trackColor || '#334155'}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="当前值">
                        <CommitInput
                            field="value"
                            testId="designer-prop-value"
                            type="number"
                            value={isNil(props.value) ? 0 : Number(props.value)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="最小值">
                        <CommitInput
                            field="min"
                            testId="designer-prop-min"
                            type="number"
                            value={isNil(props.min) ? 0 : Number(props.min)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="最大值">
                        <CommitInput
                            field="max"
                            testId="designer-prop-max"
                            type="number"
                            value={isNil(props.max) ? 100 : Number(props.max)}
                            onCommit={commit}
                        />
                    </Field>
                </React.Fragment>
            );
        }

        if (type === 'led') {
            return (
                <React.Fragment>
                    <Field label="默认亮起">
                        <input
                            checked={Boolean(props.on)}
                            data-field="on"
                            data-testid="designer-prop-on"
                            type="checkbox"
                            onChange={this.handleWidgetBoolChange}
                        />
                    </Field>
                    <Field label="亮起颜色">
                        <ColorInput
                            field="onColor"
                            testId="designer-prop-on-color"
                            value={props.onColor || '#22C55E'}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="熄灭颜色">
                        <ColorInput
                            field="offColor"
                            testId="designer-prop-off-color"
                            value={props.offColor || '#475569'}
                            onCommit={commit}
                        />
                    </Field>
                </React.Fragment>
            );
        }

        if (type === 'slider') {
            return (
                <React.Fragment>
                    <Field label="当前值">
                        <CommitInput
                            field="value"
                            testId="designer-prop-value"
                            type="number"
                            value={isNil(props.value) ? 50 : Number(props.value)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="最小值">
                        <CommitInput
                            field="min"
                            testId="designer-prop-min"
                            type="number"
                            value={isNil(props.min) ? 0 : Number(props.min)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="最大值">
                        <CommitInput
                            field="max"
                            testId="designer-prop-max"
                            type="number"
                            value={isNil(props.max) ? 100 : Number(props.max)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="步进">
                        <CommitInput
                            field="step"
                            min={1}
                            testId="designer-prop-step"
                            type="number"
                            value={isNil(props.step) ? 1 : Number(props.step)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="滑块颜色">
                        <ColorInput
                            field="textColor"
                            testId="designer-prop-text-color"
                            value={style.textColor || '#4C97FF'}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="轨道颜色">
                        <ColorInput
                            field="backgroundColor"
                            testId="designer-prop-bg-color"
                            value={style.backgroundColor || '#334155'}
                            onCommit={commit}
                        />
                    </Field>
                </React.Fragment>
            );
        }

        if (type === 'switch') {
            return (
                <React.Fragment>
                    <Field label="默认开启">
                        <input
                            checked={Boolean(props.checked)}
                            data-field="checked"
                            data-testid="designer-prop-checked"
                            type="checkbox"
                            onChange={this.handleWidgetBoolChange}
                        />
                    </Field>
                    <Field label="开启颜色">
                        <ColorInput
                            field="backgroundColor"
                            testId="designer-prop-bg-color"
                            value={style.backgroundColor || '#22C55E'}
                            onCommit={commit}
                        />
                    </Field>
                </React.Fragment>
            );
        }

        if (type === 'gauge' || type === 'arc') {
            return (
                <React.Fragment>
                    <Field label="当前值">
                        <CommitInput
                            field="value"
                            testId="designer-prop-value"
                            type="number"
                            value={isNil(props.value) ? 45 : Number(props.value)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="最小值">
                        <CommitInput
                            field="min"
                            testId="designer-prop-min"
                            type="number"
                            value={isNil(props.min) ? 0 : Number(props.min)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="最大值">
                        <CommitInput
                            field="max"
                            testId="designer-prop-max"
                            type="number"
                            value={isNil(props.max) ? 100 : Number(props.max)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="单位">
                        <CommitInput
                            field="unit"
                            testId="designer-prop-unit"
                            value={isNil(props.unit) ? '' : String(props.unit)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="起始角">
                        <CommitInput
                            field="startAngle"
                            testId="designer-prop-start-angle"
                            type="number"
                            value={isNil(props.startAngle) ? 135 : Number(props.startAngle)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="结束角">
                        <CommitInput
                            field="endAngle"
                            testId="designer-prop-end-angle"
                            type="number"
                            value={isNil(props.endAngle) ? 405 : Number(props.endAngle)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="指针颜色">
                        <ColorInput
                            field="textColor"
                            testId="designer-prop-text-color"
                            value={style.textColor || '#38BDF8'}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="背景颜色">
                        <ColorInput
                            field="backgroundColor"
                            testId="designer-prop-bg-color"
                            value={style.backgroundColor || '#1E293B'}
                            onCommit={commit}
                        />
                    </Field>
                </React.Fragment>
            );
        }

        if (type === 'image') {
            const assets = this.props.project && this.props.project.assets;
            const entries = (assets && assets.entries) || [];
            const imageAssets = entries.filter(a => a.kind === 'image');
            return (
                <React.Fragment>
                    <Field label="图片资源">
                        <select
                            data-testid="designer-prop-asset-id"
                            style={inputStyle}
                            value={props.assetId || ''}
                            onChange={this.handleImageAssetSelect}
                        >
                            <option value="">{'无 / 自定义路径'}</option>
                            {imageAssets.map(a => (
                                <option
                                    key={a.id}
                                    value={a.id}
                                >
                                    {a.name}
                                </option>
                            ))}
                        </select>
                    </Field>
                    <Field label="图片路径">
                        <CommitInput
                            field="src"
                            testId="designer-prop-src"
                            value={isNil(props.src) ? '' : String(props.src)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="替代文本">
                        <CommitInput
                            field="alt"
                            testId="designer-prop-alt"
                            value={isNil(props.alt) ? '' : String(props.alt)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="适配模式">
                        <select
                            data-field="fit"
                            data-testid="designer-prop-fit"
                            style={inputStyle}
                            value={props.fit || 'contain'}
                            onChange={this.handleWidgetSelectChange}
                        >
                            <option value="contain">{'包含 (contain)'}</option>
                            <option value="cover">{'铺满 (cover)'}</option>
                            <option value="fill">{'拉伸 (fill)'}</option>
                        </select>
                    </Field>
                    <Field label="背景颜色">
                        <ColorInput
                            field="backgroundColor"
                            testId="designer-prop-bg-color"
                            value={style.backgroundColor || '#1E293B'}
                            onCommit={commit}
                        />
                    </Field>
                </React.Fragment>
            );
        }

        if (type === 'chart') {
            return (
                <React.Fragment>
                    <Field label="图表类型">
                        <select
                            data-field="chartType"
                            data-testid="designer-prop-chart-type"
                            style={inputStyle}
                            value={props.chartType || 'line'}
                            onChange={this.handleWidgetSelectChange}
                        >
                            <option value="line">{'折线图 (line)'}</option>
                            <option value="bar">{'柱状图 (bar)'}</option>
                        </select>
                    </Field>
                    <Field label="当前值">
                        <CommitInput
                            field="value"
                            testId="designer-prop-value"
                            type="number"
                            value={isNil(props.value) ? 50 : Number(props.value)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="最小值">
                        <CommitInput
                            field="min"
                            testId="designer-prop-min"
                            type="number"
                            value={isNil(props.min) ? 0 : Number(props.min)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="最大值">
                        <CommitInput
                            field="max"
                            testId="designer-prop-max"
                            type="number"
                            value={isNil(props.max) ? 100 : Number(props.max)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="点数">
                        <CommitInput
                            field="pointCount"
                            min={2}
                            testId="designer-prop-point-count"
                            type="number"
                            value={isNil(props.pointCount) ? 12 : Number(props.pointCount)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="序列数据">
                        <CommitInput
                            field="data"
                            testId="designer-prop-data"
                            value={isNil(props.data) ? '' : String(props.data)}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="曲线颜色">
                        <ColorInput
                            field="textColor"
                            testId="designer-prop-text-color"
                            value={style.textColor || '#38BDF8'}
                            onCommit={commit}
                        />
                    </Field>
                    <Field label="背景颜色">
                        <ColorInput
                            field="backgroundColor"
                            testId="designer-prop-bg-color"
                            value={style.backgroundColor || '#0F172A'}
                            onCommit={commit}
                        />
                    </Field>
                </React.Fragment>
            );
        }

        return (
            <Field label="背景颜色">
                <ColorInput
                    field="backgroundColor"
                    testId="designer-prop-bg-color"
                    value={style.backgroundColor}
                    onCommit={commit}
                />
            </Field>
        );
    }

    renderProperties (page, selected, pages) {
        if (!selected) {
            return (
                <React.Fragment>
                    <div style={{fontSize: 12, marginBottom: 8}}>{'未选中控件，显示页面属性'}</div>
                    <Field label="页面名称">
                        <CommitInput
                            field="name"
                            testId="designer-page-name"
                            value={page.name}
                            onCommit={this.handlePageFieldCommit}
                        />
                    </Field>
                    <Field label="背景颜色">
                        <ColorInput
                            field="backgroundColor"
                            testId="designer-page-bg-color"
                            value={page.backgroundColor}
                            onCommit={this.handlePageFieldCommit}
                        />
                    </Field>
                    <Field label="尺寸">
                        <span style={{fontSize: 12}}>{ `${page.width} × ${page.height}` }</span>
                    </Field>
                </React.Fragment>
            );
        }
        const commit = this.handleWidgetFieldCommit;
        const variables = (this.props.project && this.props.project.logic && this.props.project.logic.variables) || [];
        return (
            <React.Fragment>
                <div
                    data-testid="designer-prop-type"
                    style={{fontSize: 12, fontWeight: 'bold', marginBottom: 8, color: C.purple}}
                >
                    {`${WIDGET_LABELS[selected.type] || selected.type} · ${selected.name}`}
                </div>
                <Field label="名称">
                    <CommitInput
                        field="name"
                        testId="designer-prop-name"
                        value={selected.name}
                        onCommit={commit}
                    />
                </Field>
                <Field label="X">
                    <CommitInput
                        field="x"
                        testId="designer-prop-x"
                        type="number"
                        value={selected.x}
                        onCommit={commit}
                    />
                </Field>
                <Field label="Y">
                    <CommitInput
                        field="y"
                        testId="designer-prop-y"
                        type="number"
                        value={selected.y}
                        onCommit={commit}
                    />
                </Field>
                <Field label="宽">
                    <CommitInput
                        field="width"
                        min={1}
                        testId="designer-prop-width"
                        type="number"
                        value={selected.width}
                        onCommit={commit}
                    />
                </Field>
                <Field label="高">
                    <CommitInput
                        field="height"
                        min={1}
                        testId="designer-prop-height"
                        type="number"
                        value={selected.height}
                        onCommit={commit}
                    />
                </Field>
                {this.renderTypeSpecificFields(selected, pages)}
                <BindingEditor
                    variables={variables}
                    widget={selected}
                    onSetBinding={this.handleSetBinding}
                />
                <button
                    data-testid="designer-widget-delete"
                    style={Object.assign({}, buttonStyle('default'), {marginTop: 10, width: '100%'})}
                    onClick={this.handleDeleteWidget}
                >
                    {'删除控件'}
                </button>
            </React.Fragment>
        );
    }

    render () {
        const {project} = this.props;
        const pages = sortedPages(project);
        const page = this.getPage();
        const selected = this.getSelected();
        const {zoom, drag, showAssets} = this.state;
        const assetEntries = (project && project.assets && project.assets.entries) || [];
        const extraFiles = (project && project.extraFiles) || null;

        if (!page) {
            return <div data-testid="designer-screen-designer">{'没有页面'}</div>;
        }

        // 拖动中的预览位置
        let previewWidget = selected;
        if (drag && selected && drag.id === selected.id) {
            const moved = buildMoveWidgetActions(selected, drag.origX + drag.dx, drag.origY + drag.dy, page);
            const pos = moved.length ? moved[0].patch : {x: selected.x, y: selected.y};
            previewWidget = Object.assign({}, selected, pos);
        }
        const displayPage = previewWidget && previewWidget !== selected ? Object.assign({}, page, {
            widgets: page.widgets.map(w => (w.id === selected.id ? previewWidget : w))
        }) : page;

        return (
            <div
                data-testid="designer-screen-designer"
                style={{
                    display: 'flex',
                    width: '100%',
                    height: '100%',
                    minHeight: 520,
                    boxSizing: 'border-box',
                    fontFamily: FONT,
                    color: C.text,
                    backgroundColor: C.primary,
                    padding: 8
                }}
            >
                {/* 左侧：页面（幻灯片）缩略图 */}
                <div
                    data-testid="designer-page-list"
                    style={Object.assign({}, panelStyle, {width: 150, flexShrink: 0, marginRight: 8})}
                >
                    <SectionTitle>{`页面 (${pages.length})`}</SectionTitle>
                    <div style={{display: 'flex', padding: 6, flexWrap: 'wrap'}}>
                        <button
                            data-testid="designer-page-add"
                            style={Object.assign({}, buttonStyle('primary'), {marginRight: 4, marginBottom: 4})}
                            title="新建页面"
                            onClick={this.handleAddPage}
                        >
                            {'+ 新建'}
                        </button>
                        <button
                            data-testid="designer-page-duplicate"
                            style={Object.assign({}, buttonStyle('default'), {marginRight: 4, marginBottom: 4})}
                            title="复制当前页面"
                            onClick={this.handleDuplicatePage}
                        >
                            {'复制'}
                        </button>
                        <button
                            data-testid="designer-page-delete"
                            disabled={pages.length <= 1}
                            style={Object.assign({}, buttonStyle('default', pages.length <= 1), {marginBottom: 4})}
                            title={pages.length <= 1 ? '最后一页不可删除' : '删除当前页面'}
                            onClick={this.handleDeletePage}
                        >
                            {'删除'}
                        </button>
                    </div>
                    <div style={{overflowY: 'auto', flex: 1, padding: '4px 6px 8px'}}>
                        {pages.map((p, i) => {
                            const active = p.id === page.id;
                            return (
                                <div
                                    key={p.id}
                                    data-active={active ? 'true' : 'false'}
                                    data-page-id={p.id}
                                    data-testid={`designer-page-thumb-${p.id}`}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'flex-start',
                                        padding: 4,
                                        marginBottom: 6,
                                        borderRadius: 8,
                                        cursor: 'pointer',
                                        backgroundColor: active ? C.primary : 'transparent',
                                        border: `2px solid ${active ? C.blue : 'transparent'}`
                                    }}
                                    onClick={this.handleThumbClick}
                                >
                                    <span
                                        style={{
                                            width: 16,
                                            fontSize: 11,
                                            fontWeight: 'bold',
                                            color: active ? C.blue : C.text,
                                            paddingTop: 2
                                        }}
                                    >
                                        {i + 1}
                                    </span>
                                    <div
                                        style={{
                                            display: 'flex',
                                            flexDirection: 'column',
                                            alignItems: 'center',
                                            pointerEvents: 'none'
                                        }}
                                    >
                                        <div
                                            style={{
                                                border: `1px solid ${C.border}`,
                                                borderRadius: 4,
                                                overflow: 'hidden',
                                                lineHeight: 0
                                            }}
                                        >
                                            <ScreenRenderer
                                                assets={assetEntries}
                                                extraFiles={extraFiles}
                                                mode="design"
                                                page={p}
                                                scale={THUMB_WIDTH / (p.width || 240)}
                                            />
                                        </div>
                                        <span
                                            style={{
                                                fontSize: 11,
                                                marginTop: 3,
                                                lineHeight: '14px',
                                                maxWidth: THUMB_WIDTH + 8,
                                                overflow: 'hidden',
                                                textOverflow: 'ellipsis',
                                                whiteSpace: 'nowrap'
                                            }}
                                        >
                                            {p.name}
                                        </span>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>

                {showAssets ? (
                    <AssetDrawer
                        entries={assetEntries}
                        extraFiles={extraFiles}
                    />
                ) : null}

                {/* 中间：画布编辑区 */}
                <div
                    data-testid="designer-canvas-area"
                    style={Object.assign({}, panelStyle, {flex: 1, minWidth: 0, marginRight: 8})}
                >
                    <div
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            padding: '6px 10px',
                            backgroundColor: C.secondary,
                            borderBottom: `1px solid ${C.tertiary}`,
                            flexWrap: 'wrap',
                            rowGap: 4
                        }}
                    >
                        <span style={{fontSize: 12, fontWeight: 'bold', marginRight: 8}}>{'添加控件'}</span>
                        {COMMON_WIDGET_TYPES.map(type => (
                            <button
                                key={type}
                                data-testid={`designer-add-${type}`}
                                data-widget-type={type}
                                style={Object.assign({}, buttonStyle('default'), {marginRight: 6, marginBottom: 2})}
                                onClick={this.handleAddWidgetClick}
                            >
                                {`+ ${WIDGET_LABELS[type]}`}
                            </button>
                        ))}
                        <span style={{flex: 1}} />
                        <button
                            data-active={showAssets ? 'true' : 'false'}
                            data-testid="designer-assets-toggle"
                            style={Object.assign({}, buttonStyle(showAssets ? 'primary' : 'default'), {marginRight: 8})}
                            onClick={this.handleToggleAssets}
                        >
                            {`资源 (${assetEntries.length})`}
                        </button>
                        <span style={{fontSize: 12, marginRight: 6}}>{'缩放'}</span>
                        <select
                            data-testid="designer-zoom"
                            style={Object.assign({}, inputStyle, {width: 72})}
                            value={zoom}
                            onChange={this.handleZoomChange}
                        >
                            {ZOOM_PRESETS.map(z => (
                                <option
                                    key={z}
                                    value={z}
                                >
                                    {`${Math.round(z * 100)}%`}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div
                        data-canvas-bg="true"
                        data-testid="designer-canvas-workspace"
                        style={{
                            flex: 1,
                            overflow: 'auto',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            padding: 24,
                            backgroundColor: C.workspace,
                            backgroundImage: 'radial-gradient(#D9E3F2 1px, transparent 1px)',
                            backgroundSize: '16px 16px'
                        }}
                        onMouseDown={this.handleCanvasMouseDown}
                    >
                        <div
                            data-canvas-bg="true"
                            style={{
                                padding: 10,
                                backgroundColor: '#3B3F4A',
                                borderRadius: 14,
                                boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
                                lineHeight: 0
                            }}
                        >
                            <ScreenRenderer
                                assets={assetEntries}
                                extraFiles={extraFiles}
                                mode="design"
                                overlay={this.renderOverlay(page, previewWidget)}
                                page={displayPage}
                                scale={zoom}
                            />
                        </div>
                    </div>
                    <div
                        data-testid="designer-status-bar"
                        style={{
                            fontSize: 11,
                            padding: '4px 10px',
                            borderTop: `1px solid ${C.tertiary}`,
                            backgroundColor: C.white,
                            display: 'flex'
                        }}
                    >
                        <span style={{marginRight: 12}}>{`页面：${page.name}`}</span>
                        <span style={{marginRight: 12}}>{`分辨率：${page.width} × ${page.height}`}</span>
                        <span style={{marginRight: 12}}>{`控件：${page.widgets.length}`}</span>
                        {selected ? <span>{`选中：${selected.name}`}</span> : null}
                    </div>
                </div>

                {/* 右侧：属性栏 */}
                <div
                    data-testid="designer-property-panel"
                    style={Object.assign({}, panelStyle, {width: 240, flexShrink: 0})}
                >
                    <SectionTitle>{'属性'}</SectionTitle>
                    <div style={{padding: 10, overflowY: 'auto', flex: 1}}>
                        {this.renderProperties(page, selected, pages)}
                    </div>
                </div>
            </div>
        );
    }
}

ScreenDesigner.propTypes = {
    project: PropTypes.shape({
        assets: PropTypes.shape({
            entries: PropTypes.arrayOf(PropTypes.shape({}))
        }),
        extraFiles: PropTypes.objectOf(PropTypes.string),
        logic: PropTypes.shape({
            variables: PropTypes.arrayOf(PropTypes.shape({}))
        })
    }).isRequired,
    activePageId: PropTypes.string,
    selectedWidgetIds: PropTypes.arrayOf(PropTypes.string).isRequired
};

// 挂载组件：props 仅 {vm}，状态来自 core 公共 store
const ScreenDesignerMount = ({vm}) => {
    const project = useProject(s => s.project);
    const activePageId = useProject(s => s.activePageId);
    const selectedWidgetIds = useProject(s => s.selectedWidgetIds);
    return (
        <ScreenDesigner
            activePageId={activePageId}
            project={project}
            selectedWidgetIds={selectedWidgetIds}
            vm={vm}
        />
    );
};
ScreenDesignerMount.propTypes = {vm: PropTypes.shape({})};

export {ScreenDesigner};
export default ScreenDesignerMount;
