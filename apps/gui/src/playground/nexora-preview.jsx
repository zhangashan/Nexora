import 'es6-object-assign/auto';
import React from 'react';
import ReactDOM from 'react-dom';
import AppStateHOC from '../lib/app-state-hoc.jsx';
import {vmInitialState} from '../reducers/vm';
import Preview from '../nexora/core/Preview.jsx';
import '../nexora/core/modules';
import {attachVm, ensureBlocksLoaded} from '../nexora/core/vm-sync';

const Wrapped = AppStateHOC(Preview);
const target = document.createElement('div');
document.body.appendChild(target);
attachVm(vmInitialState);
vmInitialState.start();
ensureBlocksLoaded().catch(() => [])
    .then(() => {
        ReactDOM.render(
            <Wrapped
                vm={vmInitialState}
                only={new URLSearchParams(window.location.search).get('mount')}
            />,
            target
        );
    });
