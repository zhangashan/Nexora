import PropTypes from 'prop-types';
import React from 'react';
import bindAll from 'lodash.bindall';

const C = {tertiary: '#D9E3F2', primary: '#E5F0FF', text: '#575E75'};
const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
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
const isNil = v => typeof v === 'undefined' || v === null;

class CommitInput extends React.Component {
    constructor (props) {
        super(props);
        bindAll(this, ['handleChange', 'handleBlur', 'handleKeyDown']);
        this.state = {draft: null};
    }
    handleChange (e) {
        this.setState({draft: e.target.value});
    }
    handleBlur () {
        const {draft} = this.state;
        this.setState({draft: null});
        if (draft === null || draft === String(this.props.value)) return;
        if (this.props.type === 'number' && draft === '') return;
        this.props.onCommit(this.props.field, draft);
    }
    handleKeyDown (e) {
        if (e.key === 'Enter') e.target.blur();
    }
    render () {
        const {draft} = this.state;
        const {type, testId, min, value} = this.props;
        return (
            <input
                data-testid={testId}
                type={type}
                min={min}
                style={inputStyle}
                value={draft === null ? String(isNil(value) ? '' : value) : draft}
                onChange={this.handleChange}
                onBlur={this.handleBlur}
                onKeyDown={this.handleKeyDown}
            />
        );
    }
}
CommitInput.propTypes = {
    field: PropTypes.string.isRequired,
    type: PropTypes.oneOf(['text', 'number']),
    testId: PropTypes.string,
    min: PropTypes.number,
    value: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
    onCommit: PropTypes.func.isRequired
};
CommitInput.defaultProps = {type: 'text'};

export default CommitInput;
