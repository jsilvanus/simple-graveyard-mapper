import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { bootLang } from '../shared/langSwitch.js';
import { initTheme } from '../shared/theme.js';
import '../shared/theme.css';
import { App } from './App.jsx';
import './styles.css';

initTheme();
bootLang();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
