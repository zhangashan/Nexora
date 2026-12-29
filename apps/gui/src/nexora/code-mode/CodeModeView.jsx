import classNames from 'classnames';
import PropTypes from 'prop-types';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {dispatchPatch, flushBlocks, host, useProject} from '../core';
import styles from './code-mode.css';
import {buildFileGroups, pickInitialFile} from './files';
import {leaveCodeMode, useCodeModeT} from './nav';

const GROUP_LABEL = {logic: 'groupLogic', user: 'groupUser', generated: 'groupGenerated'};
const GROUP_EMPTY = {user: 'emptyUser', generated: 'emptyGenerated'};

const FileItem = ({file, selected, dirty, onSelect}) => {
    const handleClick = useCallback(() => onSelect(file.id), [file.id, onSelect]);
    return (
        <button
            className={classNames(styles.file, {[styles.fileSelected]: selected})}
            data-testid="code-mode-file"
            title={file.id}
            type="button"
            onClick={handleClick}
        >{dirty ? `${file.name} *` : file.name}</button>
    );
};
FileItem.propTypes = {
    dirty: PropTypes.bool,
    file: PropTypes.shape({id: PropTypes.string, name: PropTypes.string}).isRequired,
    selected: PropTypes.bool,
    onSelect: PropTypes.func.isRequired
};

// 真实 ESP-IDF C/C++ 代码模式：展示 @nexora/codegen-espidf 生成文件，并支持编辑 user/ 目录代码。
const CodeModeView = ({vm}) => {
    const t = useCodeModeT();
    const project = useProject(s => s.project);
    const revision = useProject(s => s.revision);
    const [generatedFiles, setGeneratedFiles] = useState([]);
    const [diagnostics, setDiagnostics] = useState([]);
    const [genError, setGenError] = useState(null);
    const [loading, setLoading] = useState(false);
    const [userDrafts, setUserDrafts] = useState({});
    const [selectedId, setSelectedId] = useState(null);
    const reqSeq = useRef(0);
    const tRef = useRef(t);
    tRef.current = t;

    const runGenerate = useCallback(() => {
        const seq = ++reqSeq.current;
        if (!host || !host.toolchain || typeof host.toolchain.generate !== 'function') {
            setGeneratedFiles([]);
            setDiagnostics([]);
            setGenError(tRef.current('errHost'));
            setLoading(false);
            return;
        }
        setLoading(true);
        setGenError(null);
        Promise.resolve()
            .then(() => flushBlocks())
            .then(() => host.toolchain.generate({project}))
            .then(
                res => {
                    if (reqSeq.current !== seq) return;
                    const files = (res && Array.isArray(res.files)) ? res.files : [];
                    const diags = (res && Array.isArray(res.diagnostics)) ? res.diagnostics : [];
                    setGeneratedFiles(files);
                    setDiagnostics(diags);
                    if (res && res.ok === false && diags.length > 0) {
                        const firstErr = diags.find(d => d.severity === 'error') || diags[0];
                        setGenError(`${tRef.current('errGenerate')}：${firstErr.message}`);
                    }
                    setLoading(false);
                },
                err => {
                    if (reqSeq.current !== seq) return;
                    setGeneratedFiles([]);
                    setDiagnostics([]);
                    setGenError(`${tRef.current('errGenerate')}：${(err && err.message) || tRef.current('errHost')}`);
                    setLoading(false);
                }
            );
    }, [project]);

    useEffect(() => {
        runGenerate();
    }, [runGenerate, revision]);

    const groups = useMemo(
        () => buildFileGroups(project, generatedFiles, userDrafts),
        [project, generatedFiles, userDrafts]
    );
    const allFiles = useMemo(
        () => groups.reduce((acc, g) => acc.concat(g.files), []),
        [groups]
    );
    const file = allFiles.find(f => f.id === selectedId) || pickInitialFile(groups);
    const lines = file && typeof file.content === 'string' ? file.content.split('\n') : [];
    const isDirty = Boolean(file && file.editable && file.content !== file.savedContent);

    const handleUserChange = useCallback(e => {
        if (!file || !file.editable) return;
        const nextVal = e.target.value;
        setUserDrafts(prev => Object.assign({}, prev, {[file.id]: nextVal}));
    }, [file]);

    const handleSaveUser = useCallback(() => {
        if (!file || !file.editable) return;
        const content = typeof file.content === 'string' ? file.content : '';
        dispatchPatch({
            id: `code_mode_save_${file.relPath}`,
            actions: [{
                type: 'user.upsert_custom_code_node',
                node: {
                    id: file.nodeId || `user_${file.relPath.replace(/[^a-zA-Z0-9_]/g, '_')}`,
                    filePath: file.relPath,
                    content
                }
            }]
        });
        setUserDrafts(prev => {
            const next = Object.assign({}, prev);
            delete next[file.id];
            return next;
        });
    }, [file]);

    let noticeText = t('notice');
    if (loading) noticeText = t('generating');
    else if (genError) noticeText = genError;
    else if (diagnostics.length > 0) {
        const first = diagnostics.find(d => d.severity === 'error') || diagnostics[0];
        noticeText = first.message || noticeText;
    }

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
                    className={styles.action}
                    data-testid="code-mode-regenerate"
                    disabled={loading}
                    type="button"
                    onClick={runGenerate}
                >{t('regenerate')}</button>
                <button
                    className={styles.back}
                    data-testid="code-mode-back"
                    type="button"
                    onClick={leaveCodeMode}
                >{t('back')}</button>
            </div>
            <div
                className={classNames(styles.notice, {[styles.noticeError]: Boolean(genError)})}
                data-testid="code-mode-notice"
            >{noticeText}</div>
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
                                    dirty={Boolean(f.editable && f.content !== f.savedContent)}
                                    file={f}
                                    key={f.id}
                                    selected={Boolean(file && f.id === file.id)}
                                    onSelect={setSelectedId}
                                />
                            )) : <div className={styles.empty}>{t(GROUP_EMPTY[g.id])}</div>}
                        </div>
                    ))}
                </nav>
                <div className={styles.editor}>
                    <div className={styles.tabBar}>
                        <span className={styles.tab}>{file ? file.name : ''}</span>
                        {file ? (
                            <span className={styles.modeTag}>
                                {t(file.editable ? 'editableTag' : 'readOnlyTag')}
                            </span>
                        ) : null}
                        {file && file.editable ? (
                            <button
                                className={styles.saveBtn}
                                data-testid="code-mode-save"
                                disabled={!isDirty}
                                type="button"
                                onClick={handleSaveUser}
                            >{isDirty ? t('save') : t('saved')}</button>
                        ) : null}
                    </div>
                    {!file || file.content === null ? (
                        <div className={styles.empty}>{t('noContent')}</div>
                    ) : file.editable ? (
                        <textarea
                            aria-label={file.id}
                            className={styles.textarea}
                            data-testid="code-mode-editor"
                            spellCheck={false}
                            value={file.content}
                            onChange={handleUserChange}
                        />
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
                        {file ? file.id : ''}
                        {lines.length ? ` · ${lines.length} ${t('lines')}` : ''}
                        {isDirty ? ` · ${t('unsaved')}` : ''}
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
