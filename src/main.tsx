import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';

const mount = document.getElementById('app-root');
if (!mount) throw new Error('app-root missing');

createRoot(mount).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
