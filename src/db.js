// Keeps one Knex connection per process. Local development uses SQLite and deployment uses PostgreSQL.
const fs = require('node:fs');
const path = require('node:path');
const knex = require('knex');

let database;

function sqliteDriverAvailable() {
  try {
    require('sqlite3');
    return true;
  } catch {
    return false;
  }
}

function getDb() {
  if (database) return database;
  const required = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'];
  // No RDS env vars: use a local sqlite file so you can try the admin screens.
  if (required.some(key => !process.env[key])) {
    if (!sqliteDriverAvailable()) {
      throw new Error('Database configuration is incomplete');
    }
    database = knex({
      client: 'sqlite3',
      connection: { filename: path.resolve(process.env.SQLITE_DB_FILE || path.join(__dirname, '..', 'local.sqlite')) },
      useNullAsDefault: true,
    });
    return database;
  }
  database = knex({
    client: 'pg',
    connection: {
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT || 5432),
      database: process.env.DB_NAME,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      ssl: {
        rejectUnauthorized: true,
        ca: fs.readFileSync(path.join(__dirname, 'certs/rds-us-east-2-bundle.crt'), 'utf8'),
      },
      connectionTimeoutMillis: 5000,
      statement_timeout: 5000,
    },
    searchPath: ['app', 'public'],
    pool: { min: 0, max: 5 },
    acquireConnectionTimeout: 5000,
  });
  return database;
}

async function closeDb() {
  if (database) {
    await database.destroy();
    database = undefined;
  }
}

module.exports = { getDb, closeDb };
