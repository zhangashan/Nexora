import PropTypes from 'prop-types';
import React from 'react';
import bindAll from 'lodash.bindall';

import {closeModal, dispatchPatch, useModal, useProject} from '../core';

const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

// 屏幕设备库：只保留屏幕类设备，默认 2.0 寸 TFT ST7789 240×320。
export const SCREEN_DEVICES = [
    {
        profileId: 'disp_st7789_240x320_spi_2in',
        name: '2.0 寸 TFT ST7789',
        description: '240×320 · SPI · RGB565',
        driverIc: 'ST7789',
        sizeInch: 2,
        width: 240,
        height: 320,
        interface: 'SPI',
        colorFormat: 'RGB565',
        mono: false
    },
    {
        profileId: 'disp_ili9341_240x320_spi_2_4in',
        name: '2.4 寸 TFT ILI9341',
        description: '240×320 · SPI · RGB565',
        driverIc: 'ILI9341',
        sizeInch: 2.4,
        width: 240,
        height: 320,
        interface: 'SPI',
        colorFormat: 'RGB565',
        mono: false
    },
    {
        profileId: 'disp_st7796_320x480_spi_3_5in',
        name: '3.5 寸 TFT ST7796',
        description: '320×480 · SPI · RGB565',
        driverIc: 'ST7796',
        sizeInch: 3.5,
        width: 320,
        height: 480,
        interface: 'SPI',
        colorFormat: 'RGB565',
        mono: false
    },
    {
        profileId: 'disp_ssd1306_128x64_i2c_0_96in',
        name: '0.96 寸 OLED SSD1306',
        description: '128×64 · I2C · 单色',
        driverIc: 'SSD1306',
        sizeInch: 0.96,
        width: 128,
        height: 64,
        interface: 'I2C',
        colorFormat: 'MONO',
        mono: true
    }
];

export const DEFAULT_SCREEN_PROFILE_ID = SCREEN_DEVICES[0].profileId;

const initialSelection = current =>
    (SCREEN_DEVICES.some(d => d.profileId === current) ? current : DEFAULT_SCREEN_PROFILE_ID);

const ScreenIcon = ({device}) => {
    const maxW = 84;
    const maxH = 96;
    const ratio = device.width / device.height;
    let w = maxW;
    let h = w / ratio;
    if (h > maxH) {
        h = maxH;
        w = h * ratio;
    }
    return (
        <div
            style={{
                width: w + 12,
                height: h + 12,
                padding: 6,
                borderRadius: 8,
                backgroundColor: '#3B3F4A',
                boxSizing: 'border-box',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
            }}
        >
            <div
                style={{
                    width: w,
                    height: h,
                    background: device.mono ? '#0B1A2B' : 'linear-gradient(160deg, #1E293B, #0F172A)',
                    borderRadius: 2,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: device.mono ? '#7DD3FC' : '#F8FAFC',
                    fontSize: 10,
                    fontWeight: 'bold'
                }}
            >
                {`${device.width}×${device.height}`}
            </div>
        </div>
    );
};
ScreenIcon.propTypes = {
    device: PropTypes.shape({
        width: PropTypes.number,
        height: PropTypes.number,
        mono: PropTypes.bool
    })
};

class DeviceLibraryModal extends React.Component {
    static getDerivedStateFromProps (props, state) {
        if (props.open && !state.wasOpen) {
            return {wasOpen: true, selected: initialSelection(props.currentProfileId), error: ''};
        }
        if (!props.open && state.wasOpen) return {wasOpen: false};
        return null;
    }
    constructor (props) {
        super(props);
        bindAll(this, [
            'handleClose',
            'handleOverlayMouseDown',
            'handleCardClick',
            'handleCardKeyDown',
            'handleConfirm'
        ]);
        this.state = {selected: initialSelection(props.currentProfileId), error: '', wasOpen: props.open};
    }

    handleClose () {
        closeModal('deviceLibrary');
    }
    handleOverlayMouseDown (e) {
        if (e.target === e.currentTarget) this.handleClose();
    }
    handleCardClick (e) {
        this.setState({selected: e.currentTarget.getAttribute('data-profile-id')});
    }
    handleCardKeyDown (e) {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            this.setState({selected: e.currentTarget.getAttribute('data-profile-id')});
        }
    }
    handleConfirm () {
        const device = SCREEN_DEVICES.find(d => d.profileId === this.state.selected) || SCREEN_DEVICES[0];
        const result = dispatchPatch([{
            type: 'hardware.update_display',
            patch: {
                profileId: device.profileId,
                model: device.name,
                sizeInch: device.sizeInch,
                width: device.width,
                height: device.height,
                driverIc: device.driverIc,
                interface: device.interface,
                colorFormat: device.colorFormat
            }
        }]);
        if (!result.applied) {
            this.setState({error: result.errors.join('；') || '保存失败'});
            return;
        }
        this.handleClose();
    }
    render () {
        if (!this.props.open) return null;
        const {selected, error} = this.state;
        return (
            <div
                data-testid="device-library-device-library-modal"
                style={{
                    position: 'fixed',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    zIndex: 500,
                    backgroundColor: 'rgba(77, 151, 255, 0.9)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontFamily: FONT,
                    color: '#575E75'
                }}
                onMouseDown={this.handleOverlayMouseDown}
            >
                <div
                    role="dialog"
                    aria-label="添加屏幕"
                    style={{
                        width: 720,
                        maxWidth: '92vw',
                        backgroundColor: '#FFFFFF',
                        borderRadius: 8,
                        border: '4px solid rgba(255, 255, 255, 0.25)',
                        overflow: 'hidden',
                        display: 'flex',
                        flexDirection: 'column',
                        boxShadow: '0 8px 24px rgba(0,0,0,0.2)'
                    }}
                >
                    <div
                        style={{
                            height: 48,
                            backgroundColor: '#855CD6',
                            color: '#FFFFFF',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            position: 'relative',
                            fontWeight: 'bold',
                            fontSize: 14
                        }}
                    >
                        {'添加屏幕'}
                        <button
                            data-testid="device-library-close"
                            onClick={this.handleClose}
                            aria-label="关闭"
                            style={{
                                position: 'absolute',
                                right: 12,
                                top: 12,
                                width: 24,
                                height: 24,
                                borderRadius: '50%',
                                border: 'none',
                                backgroundColor: 'rgba(255,255,255,0.25)',
                                color: '#FFFFFF',
                                fontSize: 16,
                                lineHeight: '24px',
                                cursor: 'pointer',
                                padding: 0
                            }}
                        >
                            {'×'}
                        </button>
                    </div>
                    <div
                        style={{
                            padding: '10px 16px',
                            backgroundColor: 'rgba(133, 92, 214, 0.15)',
                            fontSize: 12
                        }}
                    >
                        {'选择要添加到项目的屏幕设备。默认使用 2.0 寸 TFT ST7789（240×320）。'}
                    </div>
                    <div
                        data-testid="device-library-grid"
                        style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            padding: 16,
                            backgroundColor: '#E9F1FC',
                            justifyContent: 'center'
                        }}
                    >
                        {SCREEN_DEVICES.map(device => {
                            const active = device.profileId === selected;
                            return (
                                <div
                                    key={device.profileId}
                                    data-testid={`device-library-card-${device.driverIc.toLowerCase()}`}
                                    data-profile-id={device.profileId}
                                    data-selected={active ? 'true' : 'false'}
                                    role="button"
                                    tabIndex={0}
                                    onClick={this.handleCardClick}
                                    onKeyDown={this.handleCardKeyDown}
                                    style={{
                                        width: 150,
                                        margin: 6,
                                        backgroundColor: '#FFFFFF',
                                        borderRadius: 8,
                                        border: `2px solid ${active ? '#4C97FF' : 'transparent'}`,
                                        boxShadow: active ? '0 0 0 3px rgba(76,151,255,0.3)' :
                                            '0 1px 3px rgba(0,0,0,0.1)',
                                        padding: 10,
                                        boxSizing: 'border-box',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        alignItems: 'center',
                                        cursor: 'pointer',
                                        position: 'relative',
                                        outline: 'none'
                                    }}
                                >
                                    {device.profileId === DEFAULT_SCREEN_PROFILE_ID ? (
                                        <span
                                            style={{
                                                position: 'absolute',
                                                top: 6,
                                                left: 6,
                                                fontSize: 10,
                                                backgroundColor: '#FFAB19',
                                                color: '#FFFFFF',
                                                borderRadius: 8,
                                                padding: '1px 6px'
                                            }}
                                        >
                                            {'默认'}
                                        </span>
                                    ) : null}
                                    <div
                                        style={{
                                            height: 112,
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center'
                                        }}
                                    >
                                        <ScreenIcon device={device} />
                                    </div>
                                    <div style={{fontSize: 13, fontWeight: 'bold', marginTop: 6, textAlign: 'center'}}>
                                        {device.name}
                                    </div>
                                    <div style={{fontSize: 11, marginTop: 2, opacity: 0.8}}>{device.description}</div>
                                </div>
                            );
                        })}
                    </div>
                    <div
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'flex-end',
                            padding: '10px 16px',
                            borderTop: '1px solid #D9E3F2'
                        }}
                    >
                        {error ? (
                            <span
                                data-testid="device-library-error"
                                style={{color: '#FF661A', fontSize: 12, marginRight: 'auto'}}
                            >
                                {error}
                            </span>
                        ) : null}
                        <button
                            data-testid="device-library-cancel"
                            onClick={this.handleClose}
                            style={{
                                fontFamily: FONT,
                                fontSize: 13,
                                fontWeight: 'bold',
                                padding: '6px 16px',
                                borderRadius: 16,
                                border: '1px solid rgba(0,0,0,0.15)',
                                backgroundColor: '#FFFFFF',
                                color: '#575E75',
                                cursor: 'pointer',
                                marginRight: 8
                            }}
                        >
                            {'取消'}
                        </button>
                        <button
                            data-testid="device-library-confirm"
                            onClick={this.handleConfirm}
                            style={{
                                fontFamily: FONT,
                                fontSize: 13,
                                fontWeight: 'bold',
                                padding: '6px 16px',
                                borderRadius: 16,
                                border: 'none',
                                backgroundColor: '#4C97FF',
                                color: '#FFFFFF',
                                cursor: 'pointer'
                            }}
                        >
                            {'确定'}
                        </button>
                    </div>
                </div>
            </div>
        );
    }
}

DeviceLibraryModal.propTypes = {
    open: PropTypes.bool,
    currentProfileId: PropTypes.string
};

const DeviceLibraryModalMount = () => {
    const modal = useModal('deviceLibrary');
    const currentProfileId = useProject(s => (s.project.hardware && s.project.hardware.display ?
        s.project.hardware.display.profileId : null));
    return (
        <DeviceLibraryModal
            open={modal.open}
            currentProfileId={currentProfileId}
        />
    );
};
DeviceLibraryModalMount.propTypes = {vm: PropTypes.shape({})};

export {DeviceLibraryModal};
export default DeviceLibraryModalMount;
