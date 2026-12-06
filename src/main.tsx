import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

// 不用 StrictMode：本练习依赖微任务批处理与计时器的一次性语义，
// 避免开发模式下 effect 双调用给演示记录制造重复行。
createRoot(document.getElementById('root')!).render(<App />);
