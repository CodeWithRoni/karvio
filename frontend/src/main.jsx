import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import '@fontsource/manrope/latin-400.css';
import '@fontsource/manrope/latin-600.css';
import '@fontsource/manrope/latin-700.css';
import '@fontsource/manrope/latin-800.css';
import '@fontsource/hind-siliguri/bengali-400.css';
import '@fontsource/hind-siliguri/bengali-600.css';
import './fonts/fonts.css';
import './styles.css';
import { startMobileTables } from './lib/mobileTables';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

startMobileTables(); // phones: table columns become labelled lines in each card
