require('dotenv').config();

const path = require('path');

module.exports = {
  port: Number(process.env.PORT) || 5999,
  host: process.env.HOST || '0.0.0.0',
  teltonikaPort: Number(process.env.TELTONIKA_PORT) || 5027,
  dbPath: path.resolve(process.cwd(), process.env.DB_PATH || './data/tracking.db'),
  corsOrigin: process.env.CORS_ORIGIN || '*',
  retentionDays: Math.max(1, Number(process.env.RETENTION_DAYS) || 30),
  apiKey: process.env.API_KEY || '',
};
