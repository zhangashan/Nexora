import React from 'react';
import ReactDOM from 'react-dom';
import AppStateHOC from '../lib/app-state-hoc.jsx';
import GUI from '../containers/gui.jsx';

export default appTarget => {
    GUI.setAppElement(appTarget);
    const WrappedGui = AppStateHOC(GUI);
    ReactDOM.render(
        <WrappedGui
            canEditTitle
            canSave={false}
        />,
        appTarget);
};
