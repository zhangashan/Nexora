import PropTypes from 'prop-types';
import React from 'react';
import styles from './console-panel.css';
import {
    DEFAULT_ESP32S3_PARTITIONS,
    Esp32WebSerialFlasher,
    parseFlasherArgsManifest,
    parseHexAddress
} from './esp32WebFlasher';
import {isWebSerialSupported} from './webSerial';

const PHASE_LABELS = {
    idle: '就绪',
    releasing_port: '释放串口中',
    connecting: '打开串口',
    syncing: 'ROM 握手中',
    erasing: '擦除分区',
    flashing: '写入固件',
    verifying: 'MD5 校验',
    rebooting: '重启设备',
    done: '烧录完成',
    error: '烧录失败',
    cancelled: '已取消'
};

const readFileAsUint8Array = file => {
    if (file && typeof file.arrayBuffer === 'function') {
        return file.arrayBuffer().then(buf => new Uint8Array(buf));
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(new Uint8Array(reader.result));
        reader.onerror = () => reject(new Error('读取固件文件失败'));
        reader.readAsArrayBuffer(file);
    });
};

const readFileAsText = file => {
    if (file && typeof file.text === 'function') {
        return file.text();
    }
    return readFileAsUint8Array(file).then(bytes => new TextDecoder('utf-8').decode(bytes));
};

class WebFlashPanel extends React.Component {
    constructor (props) {
        super(props);
        this.state = {
            slots: DEFAULT_ESP32S3_PARTITIONS.map(p => ({
                ...p,
                fileName: '',
                data: null
            })),
            verifyMd5: true,
            rebootAfter: true,
            flashing: false,
            phase: 'idle',
            percent: 0,
            statusMessage: '',
            error: null
        };
        this.flasher = null;
        this.mounted = false;

        this.handleAddressChange = this.handleAddressChange.bind(this);
        this.handleFileChange = this.handleFileChange.bind(this);
        this.handleManifestChange = this.handleManifestChange.bind(this);
        this.handleVerifyToggle = this.handleVerifyToggle.bind(this);
        this.handleStartFlash = this.handleStartFlash.bind(this);
        this.handleCancelFlash = this.handleCancelFlash.bind(this);
    }

    componentDidMount () {
        this.mounted = true;
    }

    componentWillUnmount () {
        this.mounted = false;
        if (this.flasher) {
            this.flasher.cancel();
            this.flasher = null;
        }
    }

    handleAddressChange (e) {
        const id = e.currentTarget.getAttribute('data-slot-id');
        const value = e.target.value;
        this.setState(prev => ({
            slots: prev.slots.map(s => (s.id === id ? {...s, addressHex: value} : s)),
            error: null
        }));
    }

    handleFileChange (e) {
        const id = e.currentTarget.getAttribute('data-slot-id');
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        readFileAsUint8Array(file).then(bytes => {
            if (!this.mounted) return;
            this.setState(prev => ({
                slots: prev.slots.map(s => (s.id === id ? {...s, fileName: file.name, data: bytes} : s)),
                error: null
            }));
        })
            .catch(err => {
                if (!this.mounted) return;
                this.setState({error: err && err.message ? err.message : '读取固件失败'});
            });
    }

    handleManifestChange (e) {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        readFileAsText(file).then(text => {
            if (!this.mounted) return;
            const parsed = parseFlasherArgsManifest(text);
            if (parsed.length === 0) return;
            this.setState(prev => ({
                slots: parsed.map(entry => {
                    const existing = prev.slots.find(s => s.id === entry.id || s.address === entry.address);
                    return {
                        ...entry,
                        fileName: existing && existing.data ? existing.fileName : entry.fileName,
                        data: existing ? existing.data : null
                    };
                }),
                error: null
            }));
        })
            .catch(err => {
                if (!this.mounted) return;
                this.setState({error: err && err.message ? err.message : '解析 flasher_args.json 失败'});
            });
    }

    handleVerifyToggle (e) {
        this.setState({verifyMd5: e.target.checked});
    }

    handleCancelFlash () {
        if (this.flasher) {
            this.flasher.cancel();
        }
    }

    async handleStartFlash () {
        const {slots, verifyMd5, rebootAfter} = this.state;
        const {
            serial,
            createFlasher,
            onBeforeFlash,
            onProgress,
            onLog
        } = this.props;

        const readySlots = slots.filter(s => s.data && s.data.length > 0);
        if (readySlots.length === 0) {
            this.setState({error: '请至少为一个分区选择 .bin 固件文件'});
            return;
        }

        let partitions;
        try {
            partitions = readySlots.map(s => ({
                name: s.name,
                address: parseHexAddress(s.addressHex),
                data: s.data
            }));
        } catch (err) {
            this.setState({error: err.message});
            return;
        }

        const webSerial = serial || (typeof navigator === 'undefined' ? null : navigator.serial);
        if (!webSerial || typeof webSerial.requestPort !== 'function') {
            this.setState({error: '当前浏览器不支持 WebSerial API，请使用 Chrome / Edge 桌面版'});
            return;
        }

        this.setState({
            flashing: true,
            error: null,
            phase: 'releasing_port',
            percent: 0,
            statusMessage: '请选择 ESP32-S3 USB 串口...'
        });

        let port;
        try {
            port = await webSerial.requestPort();
        } catch (err) {
            if (!this.mounted) return;
            this.setState({
                flashing: false,
                phase: 'cancelled',
                statusMessage: '已取消选择串口'
            });
            return;
        }

        const flasher = typeof createFlasher === 'function' ? createFlasher() : new Esp32WebSerialFlasher();
        this.flasher = flasher;

        try {
            await flasher.flash({
                port,
                partitions,
                verifyMd5,
                rebootAfter,
                releaseSerialPort: onBeforeFlash,
                onProgress: prog => {
                    if (this.mounted) {
                        this.setState({
                            phase: prog.phase,
                            percent: prog.percent,
                            statusMessage: prog.message
                        });
                    }
                    if (typeof onProgress === 'function') onProgress(prog);
                },
                onLog: entry => {
                    if (typeof onLog === 'function') onLog(entry);
                }
            });
            if (this.mounted) {
                this.setState({flashing: false});
            }
        } catch (err) {
            if (this.mounted) {
                this.setState({
                    flashing: false,
                    error: err && err.message ? err.message : 'WebSerial 烧录失败'
                });
            }
        } finally {
            if (this.flasher === flasher) {
                this.flasher = null;
            }
        }
    }

    render () {
        const {slots, verifyMd5, flashing, phase, percent, statusMessage, error} = this.state;
        const supported = Boolean(this.props.serial) || isWebSerialSupported();
        const readyCount = slots.filter(s => s.data && s.data.length > 0).length;

        return (
            <div
                className={styles.webFlashBox}
                data-testid="webflash-panel"
            >
                <div className={styles.webFlashHeader}>
                    <span className={styles.webFlashTitle}>{'WebSerial 直连烧录 (ESP32-S3)'}</span>
                    <span
                        className={styles.webFlashPhase}
                        data-testid="webflash-phase"
                    >
                        {PHASE_LABELS[phase] || phase}
                    </span>
                    <label className={styles.checkbox}>
                        <input
                            type="checkbox"
                            checked={verifyMd5}
                            disabled={flashing}
                            onChange={this.handleVerifyToggle}
                        />
                        {'MD5 校验'}
                    </label>
                    <label className={`${styles.button} ${styles.buttonSecondary} ${styles.fileButton}`}>
                        {'导入 flasher_args.json'}
                        <input
                            type="file"
                            accept=".json,application/json"
                            disabled={flashing}
                            onChange={this.handleManifestChange}
                        />
                    </label>
                    <span className={styles.spacer} />
                    {flashing ? (
                        <button
                            className={`${styles.button} ${styles.buttonDanger}`}
                            data-testid="webflash-cancel-button"
                            onClick={this.handleCancelFlash}
                        >
                            {'取消烧录'}
                        </button>
                    ) : (
                        <button
                            className={styles.button}
                            data-testid="webflash-start-button"
                            disabled={!supported || readyCount === 0}
                            onClick={this.handleStartFlash}
                        >
                            {'WebSerial 直接烧录'}
                        </button>
                    )}
                </div>

                {supported ? null : (
                    <div
                        className={styles.webFlashHint}
                        data-testid="webflash-unsupported"
                    >
                        {'当前浏览器不支持 WebSerial API（建议使用桌面版 Chrome / Edge）'}
                    </div>
                )}

                <div className={styles.webFlashSlots}>
                    {slots.map(slot => (
                        <div
                            key={slot.id}
                            className={styles.webFlashSlot}
                            data-testid={`webflash-slot-${slot.id}`}
                        >
                            <span className={styles.webFlashSlotName}>{slot.name}</span>
                            <input
                                className={`${styles.input} ${styles.webFlashAddr}`}
                                data-slot-id={slot.id}
                                data-testid={`webflash-addr-${slot.id}`}
                                value={slot.addressHex}
                                disabled={flashing}
                                onChange={this.handleAddressChange}
                            />
                            <label className={`${styles.button} ${styles.buttonSecondary} ${styles.fileButton}`}>
                                {slot.data ? `已选 (${slot.data.length} B)` : '选择 .bin'}
                                <input
                                    type="file"
                                    accept=".bin,application/octet-stream"
                                    data-slot-id={slot.id}
                                    data-testid={`webflash-file-${slot.id}`}
                                    disabled={flashing}
                                    onChange={this.handleFileChange}
                                />
                            </label>
                            <span className={styles.webFlashFileName}>
                                {slot.fileName || '未选择固件'}
                            </span>
                        </div>
                    ))}
                </div>

                {(flashing || statusMessage || error) && (
                    <div
                        className={styles.webFlashStatus}
                        data-testid="webflash-progress"
                    >
                        <span>{error || `${statusMessage} (${percent}%)`}</span>
                    </div>
                )}
            </div>
        );
    }
}

WebFlashPanel.propTypes = {
    createFlasher: PropTypes.func,
    onBeforeFlash: PropTypes.func,
    onLog: PropTypes.func,
    onProgress: PropTypes.func,
    serial: PropTypes.shape({
        requestPort: PropTypes.func
    })
};

export default WebFlashPanel;
