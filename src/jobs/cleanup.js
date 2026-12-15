const cron = require('node-cron');
const { getDb } = require('../db/database');
const config = require('../config/env');

/**
 * Starts background cron jobs for device offline detection and log retention.
 */
function startScheduledJobs(io) {
  // Mark devices offline if no update received within OFFLINE_TIMEOUT_MINUTES
  const staleTask = cron.schedule('* * * * *', () => {
    try {
      const db = getDb();
      const cutoff = new Date(
        Date.now() - config.offlineTimeoutMinutes * 60 * 1000
      ).toISOString();
      const staleDevices = db
        .prepare(`SELECT id FROM devices WHERE status = 'online' AND last_seen_at < ?`)
        .all(cutoff);

      if (staleDevices.length > 0) {
        db.prepare(
          `UPDATE devices SET status = 'offline', updated_at = ? WHERE status = 'online' AND last_seen_at < ?`
        ).run(new Date().toISOString(), cutoff);

        for (const { id } of staleDevices) {
          io.emit('device:status', { id, status: 'offline' });
        }
      }
    } catch (err) {
      console.error('[cron:stale-check] Error:', err.message);
    }
  });

  // Prune location logs older than RETENTION_DAYS daily at 03:00
  const retentionTask = cron.schedule('0 3 * * *', () => {
    try {
      const db = getDb();
      const cutoff = new Date(
        Date.now() - config.retentionDays * 24 * 60 * 60 * 1000
      ).toISOString();
      const result = db
        .prepare('DELETE FROM location_logs WHERE recorded_at < ?')
        .run(cutoff);

      if (result.changes > 0) {
        console.log(`[cron:retention] Pruned ${result.changes} old location logs`);
      }
    } catch (err) {
      console.error('[cron:retention] Error:', err.message);
    }
  });

  return {
    stop: () => {
      staleTask.stop();
      retentionTask.stop();
    },
  };
}

module.exports = { startScheduledJobs };
