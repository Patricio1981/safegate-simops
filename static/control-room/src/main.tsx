import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/base.css';
import './styles/command-and-kpis.css';
import './styles/topology.css';
import './styles/matrix.css';
import './styles/collisions-and-drawer.css';
import './styles/states.css';
import './styles/custom-facility-modal.css';
import './styles/evidence-and-print.css';

const rootEl = document.getElementById('root');
if (rootEl) {
  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
