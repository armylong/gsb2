import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionProvider } from './motion/MotionContext';
import { seedMatrix } from './lib/matrix';
import { App } from './App';
import './styles.css';

seedMatrix();

const container = document.getElementById('root');
if (!container) throw new Error('找不到 #root 挂载点');

createRoot(container).render(
  <StrictMode>
    <MotionProvider>
      <App />
    </MotionProvider>
  </StrictMode>,
);
