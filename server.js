const express = require('express');
const app = express();
app.disable('x-powered-by');
app.get('/health/live', (_req, res) => res.json({ status: 'live' }));
app.get('/', (_req, res) => res.type('html').send(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>INTEX</title><body><main><h1>INTEX</h1><p>Node.js + Express is running.</p>
<p>Deployment verification: GitHub auto-deploy is working.</p></main></body></html>`));
if (require.main === module) {
  const server = app.listen(process.env.PORT || 3000, '0.0.0.0', () => console.log('INTEX listening'));
  process.on('SIGTERM', () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10000).unref();
  });
}
module.exports = app;
