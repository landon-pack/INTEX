const express = require('express');
const path = require('node:path');
const { getDb, closeDb } = require('./src/db');
const app = express();
app.disable('x-powered-by');
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.get('/health/live', (_req, res) => res.json({ status: 'live' }));
app.get('/health/ready', async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    await getDb().raw('select 1');
    res.json({ status: 'ready' });
  } catch {
    // Never expose connection details or database errors to public clients.
    res.status(503).json({ status: 'not ready' });
  }
});
app.get('/', (_req, res) => res.render('index', { title: 'INTEX' }));
if (require.main === module) {
  const server = app.listen(process.env.PORT || 3000, '0.0.0.0', () => console.log('INTEX listening'));
  process.on('SIGTERM', () => {
    server.close(async () => {
      await closeDb();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  });
}
module.exports = app;
