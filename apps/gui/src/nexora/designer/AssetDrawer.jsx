import PropTypes from 'prop-types';
import React from 'react';
import bindAll from 'lodash.bindall';

import CommitInput from './CommitInput.jsx';
import SectionTitle from './SectionTitle.jsx';
import {
    addAssetToProject,
    createAssetEntry,
    formatFileSize,
    parseDataUrl,
    removeAssetFromProject,
    renameAssetInProject,
    resolveAssetDataUrl,
    validateAssetFile
} from './asset-ops';

const C = {
    primary: '#E5F0FF',
    secondary: '#E9F1FC',
    tertiary: '#D9E3F2',
    white: '#FFFFFF',
    text: '#575E75',
    blue: '#4C97FF',
    danger: '#EF4444',
    dangerBg: '#FEF2F2',
    border: 'rgba(0, 0, 0, 0.15)'
};
const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

const ACCEPT_FILES = '.png,.jpg,.jpeg,.svg,.wav,.mp3,image/png,image/jpeg,image/svg+xml,audio/wav,audio/mpeg';

const btnStyle = (active, small) => ({
    fontFamily: FONT,
    fontSize: small ? 11 : 12,
    fontWeight: 'bold',
    padding: small ? '3px 8px' : '5px 10px',
    borderRadius: 14,
    border: active ? 'none' : `1px solid ${C.border}`,
    backgroundColor: active ? C.blue : C.white,
    color: active ? C.white : C.text,
    cursor: 'pointer',
    outline: 'none',
    whiteSpace: 'nowrap'
});

const readFileAsDataUrl = file => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
});

const probeImageSize = dataUrl => new Promise(resolve => {
    if (typeof window === 'undefined' || typeof window.Image !== 'function') {
        resolve(null);
        return;
    }
    let settled = false;
    const finish = val => {
        if (settled) return;
        settled = true;
        resolve(val);
    };
    const timer = setTimeout(() => finish(null), 200);
    const img = new window.Image();
    img.onload = () => {
        clearTimeout(timer);
        finish(img.naturalWidth > 0 && img.naturalHeight > 0 ?
            {width: img.naturalWidth, height: img.naturalHeight} : null);
    };
    img.onerror = () => {
        clearTimeout(timer);
        finish(null);
    };
    img.src = dataUrl;
});

class AssetDrawer extends React.Component {
    constructor (props) {
        super(props);
        bindAll(this, [
            'setFileInputRef',
            'handleImportClick',
            'handleFileChange',
            'handleFilterClick',
            'handleRenameCommit',
            'handleDeleteClick'
        ]);
        this.fileInput = null;
        this.state = {
            filter: 'all',
            error: ''
        };
    }

    setFileInputRef (el) {
        this.fileInput = el;
    }

    handleImportClick () {
        if (this.fileInput) this.fileInput.click();
    }

    handleFilterClick (e) {
        this.setState({filter: e.currentTarget.getAttribute('data-filter') || 'all'});
    }

    async handleFileChange (e) {
        const input = e.target;
        const files = input && input.files ? Array.from(input.files) : [];
        if (input) input.value = '';
        if (!files.length) return;

        this.setState({error: ''});
        for (let i = 0; i < files.length; i += 1) {
            const file = files[i];
            const check = validateAssetFile(file);
            if (!check.ok) {
                this.setState({error: check.error});
                return;
            }
            try {
                const dataUrl = await readFileAsDataUrl(file);
                const parsed = parseDataUrl(dataUrl);
                if (!parsed) {
                    this.setState({error: '无法解析文件内容'});
                    return;
                }
                const dims = check.kind === 'image' ? await probeImageSize(dataUrl) : null;
                const entry = createAssetEntry({
                    name: file.name,
                    kind: check.kind,
                    mimeType: check.mimeType,
                    ext: check.ext,
                    sizeBytes: file.size,
                    width: dims ? dims.width : void 0,
                    height: dims ? dims.height : void 0,
                    dataUrl
                });
                const added = addAssetToProject(entry, parsed.base64);
                if (!added.ok) {
                    this.setState({error: added.error || '导入失败'});
                    return;
                }
            } catch (err) {
                this.setState({error: (err && err.message) || '读取文件失败'});
                return;
            }
        }
    }

    handleRenameCommit (assetId, nextName) {
        const res = renameAssetInProject(assetId, nextName);
        if (!res.ok) {
            this.setState({error: res.error || '重命名失败'});
        } else if (this.state.error) {
            this.setState({error: ''});
        }
    }

    handleDeleteClick (e) {
        const assetId = e.currentTarget.getAttribute('data-asset-id');
        const res = removeAssetFromProject(assetId);
        if (!res.ok) {
            this.setState({error: res.error || '删除失败'});
        } else if (this.state.error) {
            this.setState({error: ''});
        }
    }

    render () {
        const {entries, extraFiles} = this.props;
        const {filter, error} = this.state;
        const all = entries || [];
        const images = all.filter(a => a.kind === 'image');
        const audios = all.filter(a => a.kind === 'audio');
        const shown = filter === 'all' ? all : all.filter(a => a.kind === filter);

        return (
            <div
                data-testid="designer-asset-drawer"
                style={{
                    width: 240,
                    flexShrink: 0,
                    marginRight: 8,
                    backgroundColor: C.white,
                    borderRadius: 8,
                    border: `1px solid ${C.tertiary}`,
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                    fontFamily: FONT,
                    color: C.text
                }}
            >
                <SectionTitle>{`资源抽屉 (${all.length})`}</SectionTitle>
                <div style={{padding: 8, borderBottom: `1px solid ${C.tertiary}`}}>
                    <input
                        ref={this.setFileInputRef}
                        accept={ACCEPT_FILES}
                        data-testid="designer-asset-file-input"
                        multiple
                        style={{display: 'none'}}
                        type="file"
                        onChange={this.handleFileChange}
                    />
                    <button
                        data-testid="designer-asset-import-btn"
                        style={Object.assign({}, btnStyle(true, false), {width: '100%', marginBottom: 6})}
                        onClick={this.handleImportClick}
                    >
                        {'+ 导入图片 / 音频'}
                    </button>
                    <div style={{display: 'flex', gap: 4}}>
                        <button
                            data-filter="all"
                            data-testid="designer-asset-filter-all"
                            style={btnStyle(filter === 'all', true)}
                            onClick={this.handleFilterClick}
                        >
                            {`全部 (${all.length})`}
                        </button>
                        <button
                            data-filter="image"
                            data-testid="designer-asset-filter-image"
                            style={btnStyle(filter === 'image', true)}
                            onClick={this.handleFilterClick}
                        >
                            {`图片 (${images.length})`}
                        </button>
                        <button
                            data-filter="audio"
                            data-testid="designer-asset-filter-audio"
                            style={btnStyle(filter === 'audio', true)}
                            onClick={this.handleFilterClick}
                        >
                            {`音频 (${audios.length})`}
                        </button>
                    </div>
                    {error ? (
                        <div
                            data-testid="designer-asset-error"
                            style={{
                                marginTop: 6,
                                padding: '4px 6px',
                                borderRadius: 4,
                                backgroundColor: C.dangerBg,
                                color: C.danger,
                                fontSize: 11,
                                lineHeight: 1.4
                            }}
                        >
                            {error}
                        </div>
                    ) : null}
                </div>
                <div
                    data-testid="designer-asset-list"
                    style={{flex: 1, overflowY: 'auto', padding: 8}}
                >
                    {shown.length === 0 ? (
                        <div
                            data-testid="designer-asset-empty"
                            style={{fontSize: 11, opacity: 0.75, lineHeight: 1.5, textAlign: 'center', padding: 12}}
                        >
                            {'暂无资源，支持导入 PNG/JPG/SVG 图片与 WAV/MP3 音频'}
                        </div>
                    ) : shown.map(item => {
                        const url = resolveAssetDataUrl(item, extraFiles);
                        const metaParts = [
                            item.mimeType || item.kind,
                            formatFileSize(item.sizeBytes)
                        ];
                        if (item.width && item.height) {
                            metaParts.push(`${item.width}×${item.height}`);
                        }
                        return (
                            <div
                                key={item.id}
                                data-asset-kind={item.kind}
                                data-testid={`designer-asset-item-${item.id}`}
                                style={{
                                    border: `1px solid ${C.tertiary}`,
                                    borderRadius: 6,
                                    padding: 6,
                                    marginBottom: 8,
                                    backgroundColor: C.secondary
                                }}
                            >
                                {item.kind === 'image' ? (
                                    <div
                                        style={{
                                            width: '100%',
                                            height: 64,
                                            borderRadius: 4,
                                            backgroundColor: '#0F172A',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            overflow: 'hidden',
                                            marginBottom: 6
                                        }}
                                    >
                                        {url ? (
                                            <img
                                                alt={item.name}
                                                data-testid={`designer-asset-thumb-${item.id}`}
                                                src={url}
                                                style={{
                                                    maxWidth: '100%',
                                                    maxHeight: '100%',
                                                    objectFit: 'contain'
                                                }}
                                            />
                                        ) : (
                                            <span style={{fontSize: 10, color: '#94A3B8'}}>{'图片'}</span>
                                        )}
                                    </div>
                                ) : (
                                    <div
                                        style={{
                                            marginBottom: 6,
                                            padding: 4,
                                            borderRadius: 4,
                                            backgroundColor: C.white
                                        }}
                                    >
                                        {url ? (
                                            <audio
                                                controls
                                                data-testid={`designer-asset-audio-${item.id}`}
                                                src={url}
                                                style={{width: '100%', height: 28}}
                                            />
                                        ) : (
                                            <span style={{fontSize: 11}}>{'音频资源'}</span>
                                        )}
                                    </div>
                                )}
                                <div style={{marginBottom: 4}}>
                                    <CommitInput
                                        field={item.id}
                                        testId={`designer-asset-rename-${item.id}`}
                                        value={item.name}
                                        onCommit={this.handleRenameCommit}
                                    />
                                </div>
                                <div
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: 4
                                    }}
                                >
                                    <span
                                        data-testid={`designer-asset-meta-${item.id}`}
                                        style={{
                                            fontSize: 10,
                                            opacity: 0.8,
                                            overflow: 'hidden',
                                            textOverflow: 'ellipsis',
                                            whiteSpace: 'nowrap'
                                        }}
                                    >
                                        {metaParts.join(' · ')}
                                    </span>
                                    <button
                                        data-asset-id={item.id}
                                        data-testid={`designer-asset-delete-${item.id}`}
                                        style={btnStyle(false, true)}
                                        onClick={this.handleDeleteClick}
                                    >
                                        {'删除'}
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
        );
    }
}

AssetDrawer.propTypes = {
    entries: PropTypes.arrayOf(PropTypes.shape({
        id: PropTypes.string.isRequired,
        name: PropTypes.string.isRequired,
        kind: PropTypes.string.isRequired,
        mimeType: PropTypes.string,
        sizeBytes: PropTypes.number,
        width: PropTypes.number,
        height: PropTypes.number
    })),
    extraFiles: PropTypes.objectOf(PropTypes.string)
};

export default AssetDrawer;
