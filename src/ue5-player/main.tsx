import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Ue5PlayerApp } from './Ue5PlayerApp';
import './ue5-player.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Ue5PlayerApp />
  </StrictMode>,
);
