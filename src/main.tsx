import React from 'react';
import ReactDOM from 'react-dom/client';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles/tokens.css';
import './styles/global.css';
import './styles/components.css';
import { App } from './App';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

const isProd = Boolean((import.meta as { env?: { PROD?: boolean } }).env?.PROD);

if (
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator &&
  (isProd ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1')
) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Service worker registration failed softly
    });
    // Fetch the offline engine once the page is idle so the service worker keeps it.
    const warm = () => {
      import('./lib/offlineEngine').then((m) => m.warmOfflineEngine()).catch(() => {});
      // Load the lazy screens too, so the map and pin picker open without signal.
      import('./components/LiveMapView').catch(() => {});
      import('./components/PinPickerModal').catch(() => {});
    };
    // Wait until the first screen has settled (15 s, or the first tap or key), then use idle time,
    // so caching the offline engine never competes with the first interaction.
    let started = false;
    const schedule = () => {
      if (started) return;
      started = true;
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void })
        .requestIdleCallback;
      if (ric) ric(warm, { timeout: 10000 });
      else setTimeout(warm, 2000);
    };
    window.setTimeout(schedule, 15000);
    window.addEventListener('pointerdown', () => window.setTimeout(schedule, 3000), { once: true });
  });
}
