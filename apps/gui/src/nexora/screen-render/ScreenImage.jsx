import PropTypes from 'prop-types';
import React from 'react';
import bindAll from 'lodash.bindall';

export const isValidImageSrc = src => (
    typeof src === 'string' &&
    /^(https?:\/\/|data:image\/|\/|\.\/)/.test(src.trim())
);

class ScreenImage extends React.Component {
    static getDerivedStateFromProps (props, state) {
        if (props.src !== state.prevSrc) {
            return {prevSrc: props.src, failed: false};
        }
        return null;
    }

    constructor (props) {
        super(props);
        this.state = {prevSrc: props.src, failed: false};
        bindAll(this, ['handleError']);
    }

    handleError () {
        this.setState({failed: true});
    }

    render () {
        const {src, alt, fit, boxStyle} = this.props;
        const valid = !this.state.failed && isValidImageSrc(src);
        return (
            <div
                data-image-placeholder={valid ? 'false' : 'true'}
                style={boxStyle}
            >
                {valid ? (
                    <img
                        alt={String(alt)}
                        src={String(src).trim()}
                        style={{
                            width: '100%',
                            height: '100%',
                            objectFit: fit,
                            display: 'block'
                        }}
                        onError={this.handleError}
                    />
                ) : (
                    <React.Fragment>
                        <svg
                            height="28"
                            viewBox="0 0 24 24"
                            width="28"
                        >
                            <rect
                                fill="none"
                                height="18"
                                rx="2"
                                stroke="#64748B"
                                strokeWidth="1.5"
                                width="20"
                                x="2"
                                y="3"
                            />
                            <circle
                                cx="8.5"
                                cy="8.5"
                                fill="#64748B"
                                r="1.8"
                            />
                            <path
                                d="M3 18 L9 12 L13 16 L16 13 L21 18"
                                fill="none"
                                stroke="#64748B"
                                strokeWidth="1.5"
                            />
                        </svg>
                        <span style={{fontSize: 10, marginTop: 2, color: '#94A3B8'}}>{String(alt)}</span>
                    </React.Fragment>
                )}
            </div>
        );
    }
}

ScreenImage.propTypes = {
    src: PropTypes.string,
    alt: PropTypes.string,
    fit: PropTypes.string,
    boxStyle: PropTypes.shape({})
};

export default ScreenImage;
