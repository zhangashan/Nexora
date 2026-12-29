import React from 'react';
import logo from './logo.svg';
import styles from './brand.css';

const BrandLogo = () => (
    <div
        className={styles.brand}
        data-testid="brand-brand-logo"
    >
        <img
            alt=""
            className={styles.logo}
            draggable={false}
            src={logo}
        />
        <span>{'Nexora'}</span>
    </div>
);

export default BrandLogo;
