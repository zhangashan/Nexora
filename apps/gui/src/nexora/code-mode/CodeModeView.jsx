import {blocksIr} from '@nexora/blocks-ir';
import {
    analyzeCodeToBlocksSync,
    computeContentHash,
    computeProjectBlocksHash
} from '@nexora/ir-sync';
import classNames from 'classnames';
import PropTypes from 'prop-types';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {dispatchPatch, flushBlocks, host, setBlocksSnapshot, useProject} from '../core';
import {loadBlocks} from '../core/vm-sync';
import styles from './code-mode.css';
import {buildFileGroups, pickInitialFile} from './files';
import {leaveCodeMode, useCodeModeT} from './nav';

const GROUP_LABEL = {logic: 'groupLogic', user: 'groupUser', generated: 'groupGenerated'};
const GROUP_EMPTY = {user: 'emptyUser', generated: 'emptyGenerated'};

const cloneValue = value => (typeof value === 'undefined' ? null : JSON.parse(JSON.stringify(value)));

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

// 真实 ESP-IDF C/C++ 代码模式：支持 logic/nx_logic.c 双向同步回积木、编辑 user/ 目录代码，并展示 generated/ 只读源码。
const CodeModeView = ({vm}) => {
    const t = useCodeModeT();
    const project = useProject(s => s.project);
    const revision = useProject(s => s.revision);
    const [generatedFiles, setGeneratedFiles] = useState([]);
    const [diagnostics, setDiagnostics] = useState([]);
    const [genError, setGenError] = useState(null);
    const [loading, setLoading] = useState(false);
    const [userDrafts, setUserDrafts] = useState({});
    const [logicDraft, setLogicDraft] = useState(null);
    const [selectedId, setSelectedId] = useState(null);
    const [syncPanel, setSyncPanel] = useState(null);
    const [undoRecord, setUndoRecord] = useState(null);
    const reqSeq = useRef(0);
    const tRef = useRef(t);
    const baselineRef = useRef({codeHash: null, blocksHash: null});
    const projectRef = useRef(project);
    tRef.current = t;
    projectRef.current = project;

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
                    const realLogic = files.find(
                        f => String(f.path || '').endsWith('nexora_logic.c') && typeof f.content === 'string'
                    );
                    if (realLogic && !baselineRef.current.codeHash) {
                        baselineRef.current = {
                            codeHash: computeContentHash(realLogic.content),
                            blocksHash: computeProjectBlocksHash(projectRef.current)
                        };
                    }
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
        () => buildFileGroups(project, generatedFiles, userDrafts, logicDraft),
        [project, generatedFiles, userDrafts, logicDraft]
    );
    const allFiles = useMemo(
        () => groups.reduce((acc, g) => acc.concat(g.files), []),
        [groups]
    );
    const logicFile = useMemo(
        () => allFiles.find(f => f.syncable) || null,
        [allFiles]
    );
    const file = allFiles.find(f => f.id === selectedId) || pickInitialFile(groups);
    const lines = file && typeof file.content === 'string' ? file.content.split('\n') : [];
    const isDirty = Boolean(file && file.editable && file.content !== file.savedContent);

    const handleEditorChange = useCallback(e => {
        if (!file || !file.editable) return;
        const nextVal = e.target.value;
        if (file.syncable) {
            if (!baselineRef.current.codeHash && typeof file.savedContent === 'string') {
                baselineRef.current = {
                    codeHash: computeContentHash(file.savedContent),
                    blocksHash: computeProjectBlocksHash(projectRef.current)
                };
            }
            setLogicDraft(nextVal);
            return;
        }
        setUserDrafts(prev => Object.assign({}, prev, {[file.id]: nextVal}));
    }, [file]);

    const handleSaveUser = useCallback(() => {
        if (!file || !file.editable || file.syncable) return;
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

    const runSyncToBlocks = useCallback(force => {
        const target = (file && file.syncable) ? file : logicFile;
        if (!target || typeof target.content !== 'string') return;

        const base = baselineRef.current || {};
        const syncOpts = {
            cCode: target.content,
            project,
            filePath: target.id
        };
        if (base.codeHash) syncOpts.baselineCodeHash = base.codeHash;
        if (base.blocksHash) syncOpts.baselineBlocksHash = base.blocksHash;
        const analysis = analyzeCodeToBlocksSync(syncOpts);

        if (!analysis.canForceSync) {
            setSyncPanel({
                kind: 'error',
                title: tRef.current('syncErrorTitle'),
                conflicts: analysis.conflicts,
                summary: analysis.summary,
                degradedStatements: []
            });
            return;
        }

        if (analysis.requiresConfirmation && !force) {
            setSyncPanel({
                kind: 'conflict',
                title: tRef.current('syncConflictTitle'),
                conflicts: analysis.conflicts,
                summary: analysis.summary,
                degradedStatements: analysis.degradedStatements
            });
            return;
        }

        const rebuilt = blocksIr.toBlocks(analysis.ir, project);
        if (!rebuilt.ok) {
            setSyncPanel({
                kind: 'error',
                title: tRef.current('syncErrorTitle'),
                conflicts: rebuilt.diagnostics.map((d, idx) => ({
                    id: `to_blocks_err_${idx}`,
                    titleZh: d.message,
                    detailZh: d.message
                })),
                summary: analysis.summary,
                degradedStatements: analysis.degradedStatements
            });
            return;
        }

        const prevVmProject = cloneValue(
            project && project.logic && project.logic.blocks && project.logic.blocks.vmProject
        );
        const prevIr = cloneValue(project && project.logic && project.logic.ir);
        setUndoRecord({
            vmProject: prevVmProject,
            ir: prevIr,
            logicDraft,
            baseline: Object.assign({}, baselineRef.current)
        });

        if (project && project.logic) {
            project.logic.ir = analysis.ir;
        }
        if (typeof setBlocksSnapshot === 'function') {
            setBlocksSnapshot(rebuilt.vmProject, true);
        }
        if (vm && typeof loadBlocks === 'function') {
            Promise.resolve(loadBlocks(rebuilt.vmProject)).catch(() => {});
        }

        const nextProjectLike = Object.assign({}, project, {
            logic: Object.assign({}, project && project.logic, {
                blocks: {format: 'scratch3', vmProject: rebuilt.vmProject},
                ir: analysis.ir
            })
        });
        baselineRef.current = {
            codeHash: analysis.codeHash,
            blocksHash: computeProjectBlocksHash(nextProjectLike)
        };

        setSyncPanel({
            kind: analysis.summary.rawCStatements > 0 ? 'warn' : 'ok',
            title: tRef.current('syncSuccess'),
            conflicts: [],
            summary: analysis.summary,
            degradedStatements: analysis.degradedStatements
        });
    }, [file, logicFile, logicDraft, project, vm]);

    const handleSyncClick = useCallback(() => runSyncToBlocks(false), [runSyncToBlocks]);
    const handleForceSync = useCallback(() => runSyncToBlocks(true), [runSyncToBlocks]);
    const handleCancelSync = useCallback(() => setSyncPanel(null), []);

    const handleUndoSync = useCallback(() => {
        if (!undoRecord) return;
        if (project && project.logic && undoRecord.ir) {
            project.logic.ir = undoRecord.ir;
        }
        if (undoRecord.vmProject && typeof setBlocksSnapshot === 'function') {
            setBlocksSnapshot(undoRecord.vmProject, true);
        }
        if (undoRecord.vmProject && vm && typeof loadBlocks === 'function') {
            Promise.resolve(loadBlocks(undoRecord.vmProject)).catch(() => {});
        }
        setLogicDraft(undoRecord.logicDraft);
        if (undoRecord.baseline) {
            baselineRef.current = undoRecord.baseline;
        }
        setUndoRecord(null);
        setSyncPanel({
            kind: 'ok',
            title: tRef.current('syncUndone'),
            conflicts: [],
            summary: null,
            degradedStatements: []
        });
    }, [project, undoRecord, vm]);

    let noticeText = t('notice');
    if (loading) noticeText = t('generating');
    else if (genError) noticeText = genError;
    else if (diagnostics.length > 0) {
        const first = diagnostics.find(d => d.severity === 'error') || diagnostics[0];
        noticeText = first.message || noticeText;
    }

    const modeTagKey = file ? (
        file.syncable ? 'syncableTag' : (file.editable ? 'editableTag' : 'readOnlyTag')
    ) : 'readOnlyTag';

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
            {syncPanel ? (
                <div
                    className={classNames(styles.syncPanel, {
                        [styles.syncPanelOk]: syncPanel.kind === 'ok',
                        [styles.syncPanelWarn]: syncPanel.kind === 'warn' || syncPanel.kind === 'conflict',
                        [styles.syncPanelError]: syncPanel.kind === 'error'
                    })}
                    data-testid="code-mode-sync-panel"
                >
                    <div className={styles.syncPanelTitle}>{syncPanel.title}</div>
                    {syncPanel.summary ? (
                        <div
                            className={styles.syncPanelMeta}
                            data-testid="code-mode-sync-summary"
                        >
                            <span>{`${t('syncSummaryHandlers')}: ${syncPanel.summary.handlerCount}`}</span>
                            <span>{`${t('syncSummaryConverted')}: ${syncPanel.summary.convertedStatements}`}</span>
                            <span>{`${t('syncSummaryRawC')}: ${syncPanel.summary.rawCStatements}`}</span>
                        </div>
                    ) : null}
                    {syncPanel.conflicts && syncPanel.conflicts.length > 0 ? (
                        <ul className={styles.syncConflictList}>
                            {syncPanel.conflicts.map(c => (
                                <li
                                    data-testid="code-mode-conflict-item"
                                    key={c.id}
                                >{`${c.titleZh || c.titleEn}：${c.detailZh || c.detailEn}`}</li>
                            ))}
                        </ul>
                    ) : null}
                    {syncPanel.degradedStatements && syncPanel.degradedStatements.length > 0 ? (
                        <div data-testid="code-mode-rawc-notice">
                            <div>{t('syncRawCHint')}</div>
                            <ul className={styles.syncRawList}>
                                {syncPanel.degradedStatements.map(item => (
                                    <li key={item.nodeId}>{`L${item.line}: ${item.code}`}</li>
                                ))}
                            </ul>
                        </div>
                    ) : null}
                    {syncPanel.kind === 'conflict' ? (
                        <div className={styles.syncActions}>
                            <button
                                className={styles.syncBtn}
                                data-testid="code-mode-force-sync"
                                type="button"
                                onClick={handleForceSync}
                            >{t('forceSync')}</button>
                            <button
                                className={styles.undoBtn}
                                data-testid="code-mode-cancel-sync"
                                type="button"
                                onClick={handleCancelSync}
                            >{t('cancelSync')}</button>
                        </div>
                    ) : null}
                </div>
            ) : null}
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
                                {t(modeTagKey)}
                            </span>
                        ) : null}
                        {file && file.syncable ? (
                            <button
                                className={styles.syncBtn}
                                data-testid="code-mode-sync-to-blocks"
                                disabled={loading}
                                type="button"
                                onClick={handleSyncClick}
                            >{t('syncToBlocks')}</button>
                        ) : null}
                        {undoRecord ? (
                            <button
                                className={styles.undoBtn}
                                data-testid="code-mode-undo-sync"
                                type="button"
                                onClick={handleUndoSync}
                            >{t('undoSync')}</button>
                        ) : null}
                        {file && file.editable && !file.syncable ? (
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
                            onChange={handleEditorChange}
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
