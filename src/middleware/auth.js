const config = require('../config/env');

/**
 * Enforces API key authentication when API_KEY is configured in the environment.
 * Accepts either `x-api-key` header or `Authorization: Bearer <key>`.
 */
function requireApiKey(req, res, next) {
  if (!config.apiKey) {
    return next();
  }

  const headerKey = req.get('x-api-key');
  const authHeader = req.get('authorization');
  const bearerKey =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : null;

  if (headerKey === config.apiKey || bearerKey === config.apiKey) {
    return next();
  }

  return res.status(401).json({ error: 'Unauthorized: invalid or missing API key' });
}

module.exports = { requireApiKey };
