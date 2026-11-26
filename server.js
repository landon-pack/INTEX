const express = require('express');
const path = require('node:path');
const app = express();
app.disable('x-powered-by');
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.get('/health/live', (_req, res) => res.json({ status: 'live' }));
app.get('/', (_req, res) => res.render('index', { title: 'INTEX' }));
if (require.main === module) {
  const server = app.listen(process.env.PORT || 3000, '0.0.0.0', () => console.log('INTEX listening'));
  process.on('SIGTERM', () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10000).unref();
  });
}
module.exports = app;
