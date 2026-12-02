import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { installLabBridge } from './bridge';
import './styles.css';

installLabBridge();

const container = document.getElementById('root');
if (!container) {
  throw new Error('找不到 #root 挂载节点');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
