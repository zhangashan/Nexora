import classNames from 'classnames';
import PropTypes from 'prop-types';
import React, {useCallback, useMemo, useState} from 'react';
import {useProject} from '../core';
import styles from './code-mode.css';
import {buildFileGroups} from './files';
import {leaveCodeMode, useCodeModeT} from './nav';

const GROUP_LABEL = {logic: 'groupLogic', user: 'groupUser', generated: 'groupGenerated'};
const GROUP_EMPTY = {user: 'emptyUser', generated: 'emptyGenerated'};

const FileItem = ({file, selected, onSelect}) => {
    const handleClick = useCallback(() => onSelect(file.id), [file.id, onSelect]);
    return (
        <button
            className={classNames(styles.file, {[styles.fileSelected]: selected})}
            data-testid="code-mode-file"
            title={file.id}
            type="button"
            onClick={handleClick}
        >{file.name}</button>
    );
};
FileItem.propTypes = {
    file: PropTypes.shape({id: PropTypes.string, name: PropTypes.string}).isRequired,
    selected: PropTypes.bool,
    onSelect: PropTypes.func.isRequired
};

// 只读的代码模式占位页。
const CodeModeView = ({vm}) => {
    const t = useCodeModeT();
    const project = useProject(s => s.project);
    const groups = useMemo(() => buildFileGroups(project), [project]);
    const [selectedId, setSelectedId] = useState('logic/nx_logic.c');
    const all = groups.reduce((acc, g) => acc.concat(g.files), []);
    const file = all.find(f => f.id === selectedId) || all[0];
    const lines = file.content === null ? [] : file.content.split('\n');

    return (
        <div
            className={styles.view}
            data-has-vm={vm ? 'true' : 'false'}
            data-testid="code-mode-code-mode-view"
        >
            <div className={styles.header}>
                <span className={styles.title}>{t('codeModeView')}</span>
                <span className={styles.badge}>{t('readonly')}</span>
                <button
                    className={styles.back}
                    data-testid="code-mode-back"
                    type="button"
                    onClick={leaveCodeMode}
                >{t('back')}</button>
            </div>
            <div
                className={styles.notice}
                data-testid="code-mode-notice"
            >{t('notice')}</div>
            <div className={styles.body}>
                <nav className={styles.tree}>
                    {groups.map(g => (
                        <div
                            className={styles.group}
                            data-testid={`code-mode-group-${g.id}`}
                            key={g.id}
                        >
                            <div className={styles.groupLabel}>{t(GROUP_LABEL[g.id])}</div>
                            {g.files.length ? g.files.map(f => (
                                <FileItem
                                    file={f}
                                    key={f.id}
                                    selected={f.id === file.id}
                                    onSelect={setSelectedId}
                                />
                            )) : <div className={styles.empty}>{t(GROUP_EMPTY[g.id])}</div>}
                        </div>
                    ))}
                </nav>
                <div className={styles.editor}>
                    <div className={styles.tabBar}>
                        <span className={styles.tab}>{file.name}</span>
                    </div>
                    {file.content === null ? (
                        <div className={styles.empty}>{t('noContent')}</div>
                    ) : (
                        <pre
                            aria-readonly="true"
                            className={styles.code}
                            data-testid="code-mode-source"
                        >
                            {lines.map((line, i) => (
                                <div
                                    className={styles.line}
                                    key={i}
                                >
                                    <span className={styles.lineNo}>{i + 1}</span>
                                    <code>{line || ' '}</code>
                                </div>
                            ))}
                        </pre>
                    )}
                    <div className={styles.status}>
                        {file.id}{lines.length ? ` · ${lines.length} ${t('lines')}` : ''}
                    </div>
                </div>
            </div>
        </div>
    );
};

CodeModeView.propTypes = {
    vm: PropTypes.shape({})
};

export default CodeModeView;
