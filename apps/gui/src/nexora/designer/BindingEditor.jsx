import PropTypes from 'prop-types';
import React from 'react';
import bindAll from 'lodash.bindall';

import CommitInput from './CommitInput.jsx';
import Field from './PropertyField.jsx';
import {getBindableProperties} from './page-ops';

const C = {
    primary: '#E5F0FF',
    secondary: '#E9F1FC',
    tertiary: '#D9E3F2',
    white: '#FFFFFF',
    text: '#575E75',
    blue: '#4C97FF',
    border: 'rgba(0, 0, 0, 0.15)'
};
const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

const selectStyle = {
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

const cardStyle = {
    border: `1px solid ${C.tertiary}`,
    borderRadius: 6,
    padding: 8,
    marginBottom: 8,
    backgroundColor: C.secondary
};

const smallBtnStyle = primary => ({
    fontFamily: FONT,
    fontSize: 11,
    fontWeight: 'bold',
    padding: '4px 8px',
    borderRadius: 12,
    border: primary ? 'none' : `1px solid ${C.border}`,
    backgroundColor: primary ? C.blue : C.white,
    color: primary ? C.white : C.text,
    cursor: 'pointer',
    outline: 'none'
});

const PROP_LABELS = {
    text: '文本 (text)',
    value: '数值 (value)',
    on: '亮灭 (on)',
    checked: '开关 (checked)',
    backgroundColor: '背景色 (backgroundColor)',
    textColor: '文字色 (textColor)',
    src: '图片路径 (src)'
};

const DIRECTIONS = [
    {value: 'read', label: '读取 (变量→控件)'},
    {value: 'write', label: '写入 (控件→变量)'},
    {value: 'two_way', label: '双向同步'}
];

class BindingEditor extends React.Component {
    constructor (props) {
        super(props);
        bindAll(this, [
            'handleNewPropChange',
            'handleNewVarChange',
            'handleNewDirChange',
            'handleNewFormatChange',
            'handleAddBinding',
            'handleExistingVarChange',
            'handleExistingDirChange',
            'handleExistingFormatCommit',
            'handleRemoveBinding'
        ]);
        this.state = {
            newProp: '',
            newVarId: '',
            newDir: 'read',
            newFormat: ''
        };
    }

    getUnboundProperties () {
        const {widget} = this.props;
        const bound = new Set((widget.bindings || []).map(b => b.property));
        return getBindableProperties(widget.type).filter(p => !bound.has(p));
    }

    getSelectedNewProp () {
        const unbound = this.getUnboundProperties();
        if (!unbound.length) return '';
        if (this.state.newProp && unbound.indexOf(this.state.newProp) >= 0) {
            return this.state.newProp;
        }
        return unbound[0];
    }

    getSelectedNewVar () {
        const vars = this.props.variables || [];
        if (!vars.length) return '';
        if (this.state.newVarId && vars.some(v => v.id === this.state.newVarId)) {
            return this.state.newVarId;
        }
        return vars[0].id;
    }

    handleNewPropChange (e) {
        this.setState({newProp: e.target.value});
    }

    handleNewVarChange (e) {
        this.setState({newVarId: e.target.value});
    }

    handleNewDirChange (e) {
        this.setState({newDir: e.target.value});
    }

    handleNewFormatChange (e) {
        this.setState({newFormat: e.target.value});
    }

    handleAddBinding () {
        const property = this.getSelectedNewProp();
        const variableId = this.getSelectedNewVar();
        if (!property || !variableId) return;
        const binding = {
            widgetId: this.props.widget.id,
            property,
            variableId,
            direction: this.state.newDir || 'read'
        };
        if (this.state.newFormat && this.state.newFormat.trim()) {
            binding.format = this.state.newFormat.trim();
        }
        this.props.onSetBinding(property, binding);
        this.setState({newFormat: ''});
    }

    findBinding (property) {
        return (this.props.widget.bindings || []).find(b => b.property === property) || null;
    }

    handleExistingVarChange (e) {
        const property = e.currentTarget.getAttribute('data-property');
        const current = this.findBinding(property);
        if (!current) return;
        this.props.onSetBinding(property, Object.assign({}, current, {variableId: e.target.value}));
    }

    handleExistingDirChange (e) {
        const property = e.currentTarget.getAttribute('data-property');
        const current = this.findBinding(property);
        if (!current) return;
        this.props.onSetBinding(property, Object.assign({}, current, {direction: e.target.value}));
    }

    handleExistingFormatCommit (property, value) {
        const current = this.findBinding(property);
        if (!current) return;
        const next = Object.assign({}, current);
        const trimmed = String(value || '').trim();
        if (trimmed) next.format = trimmed;
        else delete next.format;
        this.props.onSetBinding(property, next);
    }

    handleRemoveBinding (e) {
        const property = e.currentTarget.getAttribute('data-property');
        this.props.onSetBinding(property, null);
    }

    render () {
        const {widget, variables} = this.props;
        const bindings = widget.bindings || [];
        const vars = variables || [];
        const unbound = this.getUnboundProperties();
        const newProp = this.getSelectedNewProp();
        const newVarId = this.getSelectedNewVar();

        return (
            <div
                data-testid="designer-binding-section"
                style={{
                    marginTop: 10,
                    paddingTop: 10,
                    borderTop: `1px solid ${C.tertiary}`
                }}
            >
                <div style={{fontSize: 12, fontWeight: 'bold', color: C.text, marginBottom: 8}}>
                    {'变量绑定'}
                </div>
                {bindings.map(b => (
                    <div
                        key={b.property}
                        data-testid={`designer-binding-item-${b.property}`}
                        style={cardStyle}
                    >
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                marginBottom: 6
                            }}
                        >
                            <span style={{fontSize: 11, fontWeight: 'bold', color: C.text}}>
                                {PROP_LABELS[b.property] || b.property}
                            </span>
                            <button
                                data-property={b.property}
                                data-testid={`designer-binding-remove-${b.property}`}
                                style={smallBtnStyle(false)}
                                onClick={this.handleRemoveBinding}
                            >
                                {'解绑'}
                            </button>
                        </div>
                        <Field label="变量">
                            <select
                                data-property={b.property}
                                data-testid={`designer-binding-var-${b.property}`}
                                style={selectStyle}
                                value={b.variableId}
                                onChange={this.handleExistingVarChange}
                            >
                                {vars.map(v => (
                                    <option
                                        key={v.id}
                                        value={v.id}
                                    >
                                        {v.name}
                                    </option>
                                ))}
                            </select>
                        </Field>
                        <Field label="方向">
                            <select
                                data-property={b.property}
                                data-testid={`designer-binding-dir-${b.property}`}
                                style={selectStyle}
                                value={b.direction || 'read'}
                                onChange={this.handleExistingDirChange}
                            >
                                {DIRECTIONS.map(d => (
                                    <option
                                        key={d.value}
                                        value={d.value}
                                    >
                                        {d.label}
                                    </option>
                                ))}
                            </select>
                        </Field>
                        <Field label="格式">
                            <CommitInput
                                field={b.property}
                                testId={`designer-binding-format-${b.property}`}
                                value={b.format || ''}
                                onCommit={this.handleExistingFormatCommit}
                            />
                        </Field>
                    </div>
                ))}
                {vars.length === 0 ? (
                    <div
                        data-testid="designer-binding-empty"
                        style={{fontSize: 11, color: C.text, opacity: 0.75, lineHeight: 1.4}}
                    >
                        {'暂无项目变量，请先在代码页创建变量'}
                    </div>
                ) : (unbound.length > 0 ? (
                    <div
                        data-testid="designer-binding-add-form"
                        style={Object.assign({}, cardStyle, {backgroundColor: C.white})}
                    >
                        <Field label="属性">
                            <select
                                data-testid="designer-binding-new-prop"
                                style={selectStyle}
                                value={newProp}
                                onChange={this.handleNewPropChange}
                            >
                                {unbound.map(p => (
                                    <option
                                        key={p}
                                        value={p}
                                    >
                                        {PROP_LABELS[p] || p}
                                    </option>
                                ))}
                            </select>
                        </Field>
                        <Field label="变量">
                            <select
                                data-testid="designer-binding-new-var"
                                style={selectStyle}
                                value={newVarId}
                                onChange={this.handleNewVarChange}
                            >
                                {vars.map(v => (
                                    <option
                                        key={v.id}
                                        value={v.id}
                                    >
                                        {v.name}
                                    </option>
                                ))}
                            </select>
                        </Field>
                        <Field label="方向">
                            <select
                                data-testid="designer-binding-new-dir"
                                style={selectStyle}
                                value={this.state.newDir}
                                onChange={this.handleNewDirChange}
                            >
                                {DIRECTIONS.map(d => (
                                    <option
                                        key={d.value}
                                        value={d.value}
                                    >
                                        {d.label}
                                    </option>
                                ))}
                            </select>
                        </Field>
                        <Field label="格式">
                            <input
                                data-testid="designer-binding-new-format"
                                placeholder="{value}% 或 %.1f"
                                style={selectStyle}
                                type="text"
                                value={this.state.newFormat}
                                onChange={this.handleNewFormatChange}
                            />
                        </Field>
                        <button
                            data-testid="designer-binding-add"
                            style={Object.assign({}, smallBtnStyle(true), {width: '100%'})}
                            onClick={this.handleAddBinding}
                        >
                            {'+ 添加绑定'}
                        </button>
                    </div>
                ) : null)}
            </div>
        );
    }
}

BindingEditor.propTypes = {
    widget: PropTypes.shape({
        id: PropTypes.string.isRequired,
        type: PropTypes.string.isRequired,
        bindings: PropTypes.arrayOf(PropTypes.shape({}))
    }).isRequired,
    variables: PropTypes.arrayOf(PropTypes.shape({
        id: PropTypes.string.isRequired,
        name: PropTypes.string.isRequired
    })),
    onSetBinding: PropTypes.func.isRequired
};

export default BindingEditor;
