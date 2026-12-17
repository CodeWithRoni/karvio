import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { watchHashLinks } from './lib/routing';
import '@fontsource/manrope/latin-400.css';
import '@fontsource/manrope/latin-600.css';
import '@fontsource/manrope/latin-700.css';
import '@fontsource/manrope/latin-800.css';
import '@fontsource/hind-siliguri/bengali-400.css';
import '@fontsource/hind-siliguri/bengali-600.css';
import './fonts/fonts.css';
import './styles.css';
import { startMobileTables } from './lib/mobileTables';
import { watchChunkErrors } from './lib/chunkReload';
import { useStore } from './lib/store';
import { initPosTab } from './lib/posTab';

// An update while this page was open: reload once for the new files instead of failing.
watchChunkErrors((text) => useStore.getState().toast(text, 'ok'));

watchHashLinks(); // "#/page" → "/page" before the first render (plain-address build only)
initPosTab().then(() => {
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
  startMobileTables(); // phones: table columns become labelled lines in each card
});
