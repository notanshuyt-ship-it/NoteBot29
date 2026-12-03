import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import { app } from './app.js';
import { config } from './config.js';

// Serve built client in local production mode
const clientDist = path.resolve(process.cwd(), 'dist', 'client');
app.use(express.static(clientDist));
app.get('/{*splat}', async (_req, res, next) => {
  const indexHtml = path.join(clientDist, 'index.html');
  try {
    await fs.access(indexHtml);
    res.sendFile(indexHtml);
  } catch {
    next();
  }
});

app.listen(config.port, () => {
  console.log(`Notebot server listening on http://localhost:${config.port}`);
});
