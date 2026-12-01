import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import { ErrorBoundary } from './components/common/ErrorBoundary';

// Make the entire date input box open the browser's calendar picker on click (matching mobile UX)
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const input = e.target instanceof Element ? e.target.closest('input[type="date"]') : null;
    if (!input || input.disabled || input.readOnly) return;
    if (typeof input.showPicker === 'function') {
      try {
        input.showPicker();
      } catch {
        // Ignore if browser requires direct native handle focus
      }
    }
  });
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
