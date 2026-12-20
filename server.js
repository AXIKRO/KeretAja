import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import app from './server/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const publicDir = path.join(__dirname, 'public');
const distDir = path.join(__dirname, 'dist');
const distIndexPath = path.join(distDir, 'index.html');

function setStaticHeaders(res, filePath) {
  if (path.basename(filePath) === 'sw.js') {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  }
}

if (fs.existsSync(distDir)) {
  app.use(express.static(distDir, { setHeaders: setStaticHeaders }));
}

if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir, { setHeaders: setStaticHeaders }));
}

// Express 5 SPA fallback middleware (avoid app.get('*') which is invalid in path-to-regexp v8)
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/')) {
    return next();
  }
  if (fs.existsSync(distIndexPath)) {
    return res.sendFile(distIndexPath);
  }
  return res.status(404).send('Build frontend belum tersedia. Jalankan "npm run build" terlebih dahulu.');
});

const port = Number(process.env.PORT) || 8080;
const host = process.env.HOST || '127.0.0.1';

app.listen(port, host, () => {
  console.log(`KeretAja running at http://localhost:${port}`);
});
