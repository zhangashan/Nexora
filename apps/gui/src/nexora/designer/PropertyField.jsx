import PropTypes from 'prop-types';
import React from 'react';

const labelStyle = {fontSize: 12, color: '#575E75', width: 56, flexShrink: 0};

const Field = ({label, children}) => (
    <label style={{display: 'flex', alignItems: 'center', marginBottom: 6}}>
        <span style={labelStyle}>{label}</span>
        {children}
    </label>
);
Field.propTypes = {label: PropTypes.string, children: PropTypes.node};

export default Field;
