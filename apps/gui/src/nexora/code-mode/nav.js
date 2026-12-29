// 代码模式切换状态。往返视图由 core 的 toggleCodeMode 记录。
import {useEffect, useState} from 'react';
import {bus, getCurrentView, toggleCodeMode, useT} from '../core';

export {toggleCodeMode};

export const leaveCodeMode = () => {
    if (getCurrentView() === 'code') toggleCodeMode();
};

export const useIsCodeMode = () => {
    const [view, setView] = useState(getCurrentView());
    useEffect(() => {
        const off = bus.on('nav.changed', () => setView(getCurrentView()));
        setView(getCurrentView());
        return off;
    }, []);
    return view === 'code';
};

export const useCodeModeT = () => {
    const t = useT();
    return key => t(`nexora.code-mode.${key}`);
};
