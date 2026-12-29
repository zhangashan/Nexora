import PropTypes from 'prop-types';
import React from 'react';
import bindAll from 'lodash.bindall';

const C = {tertiary: '#D9E3F2', white: '#FFFFFF', text: '#575E75'};

class ColorInput extends React.Component {
    constructor (props) {
        super(props);
        bindAll(this, ['handleChange']);
    }
    handleChange (e) {
        this.props.onCommit(this.props.field, e.target.value.toUpperCase());
    }
    render () {
        const {value, testId} = this.props;
        return (
            <span style={{display: 'flex', alignItems: 'center', width: '100%'}}>
                <input
                    data-testid={testId}
                    type="color"
                    value={/^#[0-9a-fA-F]{6}$/.test(value || '') ? value : '#000000'}
                    onChange={this.handleChange}
                    style={{
                        width: 28,
                        height: 24,
                        padding: 0,
                        border: `1px solid ${C.tertiary}`,
                        borderRadius: 4,
                        background: C.white,
                        marginRight: 6,
                        cursor: 'pointer'
                    }}
                />
                <span style={{fontSize: 12, color: C.text}}>{value || '—'}</span>
            </span>
        );
    }
}
ColorInput.propTypes = {
    field: PropTypes.string.isRequired,
    value: PropTypes.string,
    testId: PropTypes.string,
    onCommit: PropTypes.func.isRequired
};

export default ColorInput;
