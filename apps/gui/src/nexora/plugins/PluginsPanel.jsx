import React from 'react';
import {useT} from '../core';

const PluginsPanel = () => {
    const t = useT();
    return <div data-testid="plugins-plugins-panel">{t('nexora.plugins.empty')}</div>;
};

export default PluginsPanel;
