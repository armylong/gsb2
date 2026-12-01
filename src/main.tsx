import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './components/App';
import { StoreProvider } from './store/StoreContext';
import './styles.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <StoreProvider>
      <App />
    </StoreProvider>
  </React.StrictMode>
);
