import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { bootLang } from '../shared/langSwitch.js';
import { App } from './App.jsx';
import './styles.css';

bootLang();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
