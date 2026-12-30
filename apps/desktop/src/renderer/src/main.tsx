import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { PartyChatPopout } from './components/PartyChatPopout';
import './index.css';

const windowMode = new URLSearchParams(window.location.search).get('window');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {windowMode === 'party-chat' ? <PartyChatPopout /> : <App />}
  </StrictMode>,
);
