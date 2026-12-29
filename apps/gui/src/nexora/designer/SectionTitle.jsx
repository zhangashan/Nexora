import PropTypes from 'prop-types';
import React from 'react';

const C = {tertiary: '#D9E3F2', secondary: '#E9F1FC', text: '#575E75'};

const SectionTitle = ({children}) => (
    <div
        style={{
            fontSize: 12,
            fontWeight: 'bold',
            color: C.text,
            padding: '6px 10px',
            backgroundColor: C.secondary,
            borderBottom: `1px solid ${C.tertiary}`
        }}
    >
        {children}
    </div>
);
SectionTitle.propTypes = {children: PropTypes.node};

/** 失焦或回车时提交的输入框，编辑过程中不写入项目。 */

export default SectionTitle;
