require('dotenv').config();

const path = require('path');

/**
 * Parses CORS_ORIGIN into '*', a single origin string, or an array of origins,
 * stripping trailing slashes so browser Origin headers match cleanly.
 */
function parseCorsOrigin(raw) {
  if (!raw || raw.trim() === '*') {
    return '*';
  }
  const origins = raw
    .split(',')
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (origins.length === 0) return '*';
  return origins.length === 1 ? origins[0] : origins;
}

module.exports = {
  port: Number(process.env.PORT) || 5999,
  host: process.env.HOST || '0.0.0.0',
  teltonikaPort: Number(process.env.TELTONIKA_PORT) || 5027,
  dbPath: path.resolve(process.cwd(), process.env.DB_PATH || './data/tracking.db'),
  corsOrigin: parseCorsOrigin(process.env.CORS_ORIGIN),
  retentionDays: Math.max(1, Number(process.env.RETENTION_DAYS) || 30),
  offlineTimeoutMinutes: Math.max(1, Number(process.env.OFFLINE_TIMEOUT_MINUTES) || 15),
  apiKey: process.env.API_KEY || '',
};
