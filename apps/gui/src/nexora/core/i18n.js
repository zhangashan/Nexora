import {useEffect, useState} from 'react';
import {nexoraMessages} from './modules';

let current = 'zh-cn';
const listeners = new Set();

export const setI18nLocale = locale => {
    if (!locale || locale === current) return;
    current = locale;
    listeners.forEach(fn => fn(locale));
};

// 取文案：t('nexora.shell.save')
export const t = (id, locale) => {
    const l = locale || current;
    return (nexoraMessages[l] || nexoraMessages.en)[id] || nexoraMessages.en[id] || id;
};

export const useT = () => {
    const [locale, setLocale] = useState(current);
    useEffect(() => {
        listeners.add(setLocale);
        setLocale(current);
        return () => listeners.delete(setLocale);
    }, []);
    return id => t(id, locale);
};
