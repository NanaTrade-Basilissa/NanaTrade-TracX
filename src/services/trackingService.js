const { getDb } = require('../db/database');

/**
 * Parses a JSON string safely, returning null on invalid input.
 */
function parseJson(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Formats a device database row into an API-friendly object.
 */
function formatDevice(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    status: row.status,
    lastSeenAt: row.last_seen_at,
    lastLocation:
      row.last_lat !== null && row.last_lng !== null
        ? {
            lat: row.last_lat,
            lng: row.last_lng,
            speed: row.last_speed,
            heading: row.last_heading,
            seenAt: row.last_seen_at,
          }
        : null,
    telemetry: parseJson(row.telemetry),
    metadata: parseJson(row.metadata),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Creates or updates a tracked device/asset.
 */
function upsertDevice({ id, name, type = 'vehicle', metadata = null }) {
  const db = getDb();
  const now = new Date().toISOString();
  const serializedMeta = metadata ? JSON.stringify(metadata) : null;

  db.prepare(`
    INSERT INTO devices (id, name, type, status, metadata, created_at, updated_at)
    VALUES (?, ?, ?, 'offline', ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      type = excluded.type,
      metadata = COALESCE(excluded.metadata, devices.metadata),
      updated_at = excluded.updated_at
  `).run(id, name, type, serializedMeta, now, now);

  return getDeviceById(id);
}

/**
 * Lists all tracked devices with optional status or type filters.
 */
function listDevices({ status, type } = {}) {
  const db = getDb();
  const clauses = [];
  const params = [];

  if (status) {
    clauses.push('status = ?');
    params.push(status);
  }
  if (type) {
    clauses.push('type = ?');
    params.push(type);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.prepare(`SELECT * FROM devices ${where} ORDER BY updated_at DESC`).all(...params);
  return rows.map(formatDevice);
}

/**
 * Fetches a single device by ID.
 */
function getDeviceById(id) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
  return formatDevice(row);
}

/**
 * Deletes a device and its location history. Returns true if deleted.
 */
function deleteDevice(id) {
  const db = getDb();
  const result = db.prepare('DELETE FROM devices WHERE id = ?').run(id);
  return result.changes > 0;
}

/**
 * Records a new location point for a device (auto-registering if new)
 * and updates the device's latest known position.
 */
function recordLocation({
  deviceId,
  lat,
  lng,
  speed = null,
  heading = null,
  accuracy = null,
  altitude = null,
  recordedAt,
  name,
  type,
  telemetry = null,
}) {
  const db = getDb();
  const now = new Date().toISOString();
  const timestamp = recordedAt ? new Date(recordedAt).toISOString() : now;
  const serializedTelemetry = telemetry ? JSON.stringify(telemetry) : null;

  const latestLog = db
    .prepare('SELECT recorded_at FROM location_logs WHERE device_id = ? ORDER BY recorded_at DESC LIMIT 1')
    .get(deviceId);
  const isLatestPosition = !latestLog || timestamp >= latestLog.recorded_at;

  const existing = db.prepare('SELECT id FROM devices WHERE id = ?').get(deviceId);
  if (!existing) {
    db.prepare(`
      INSERT INTO devices (
        id, name, type, status, last_lat, last_lng, last_speed, last_heading,
        last_seen_at, telemetry, created_at, updated_at
      ) VALUES (?, ?, ?, 'online', ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      deviceId,
      name || deviceId,
      type || 'vehicle',
      lat,
      lng,
      speed,
      heading,
      now,
      serializedTelemetry,
      now,
      now
    );
  } else if (isLatestPosition) {
    db.prepare(`
      UPDATE devices SET
        status = 'online',
        last_lat = ?,
        last_lng = ?,
        last_speed = ?,
        last_heading = ?,
        last_seen_at = ?,
        telemetry = COALESCE(?, telemetry),
        updated_at = ?
      WHERE id = ?
    `).run(lat, lng, speed, heading, now, serializedTelemetry, now, deviceId);
  } else {
    // Older buffered record arrived out of order: keep newer coordinates/telemetry
    db.prepare(`
      UPDATE devices SET
        status = 'online',
        last_seen_at = ?,
        updated_at = ?
      WHERE id = ?
    `).run(now, now, deviceId);
  }

  const insertResult = db.prepare(`
    INSERT INTO location_logs (
      device_id, lat, lng, speed, heading, accuracy, altitude, telemetry, recorded_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(deviceId, lat, lng, speed, heading, accuracy, altitude, serializedTelemetry, timestamp, now);

  return {
    logId: Number(insertResult.lastInsertRowid),
    deviceId,
    lat,
    lng,
    speed,
    heading,
    accuracy,
    altitude,
    telemetry,
    recordedAt: timestamp,
  };
}

/**
 * Marks a device online and refreshes its last_seen_at (and optional telemetry)
 * without overwriting its last known valid GPS coordinates.
 */
function recordHeartbeat({ deviceId, name, type = 'teltonika', telemetry = null }) {
  const db = getDb();
  const now = new Date().toISOString();
  const serializedTelemetry = telemetry ? JSON.stringify(telemetry) : null;

  const existing = db.prepare('SELECT id FROM devices WHERE id = ?').get(deviceId);
  if (!existing) {
    db.prepare(`
      INSERT INTO devices (id, name, type, status, last_seen_at, telemetry, created_at, updated_at)
      VALUES (?, ?, ?, 'online', ?, ?, ?, ?)
    `).run(deviceId, name || deviceId, type, now, serializedTelemetry, now, now);
  } else {
    db.prepare(`
      UPDATE devices SET
        status = 'online',
        last_seen_at = ?,
        telemetry = COALESCE(?, telemetry),
        updated_at = ?
      WHERE id = ?
    `).run(now, serializedTelemetry, now, deviceId);
  }

  return getDeviceById(deviceId);
}

/**
 * Queries historical location logs for a device.
 */
function getLocationHistory(deviceId, { from, to, limit = 100 } = {}) {
  const db = getDb();
  const safeLimit = Math.min(Math.max(1, Number(limit) || 100), 1000);
  const clauses = ['device_id = ?'];
  const params = [deviceId];

  if (from) {
    clauses.push('recorded_at >= ?');
    params.push(new Date(from).toISOString());
  }
  if (to) {
    clauses.push('recorded_at <= ?');
    params.push(new Date(to).toISOString());
  }

  params.push(safeLimit);

  const rows = db.prepare(`
    SELECT id, device_id AS deviceId, lat, lng, speed, heading, accuracy, altitude, telemetry, recorded_at AS recordedAt
    FROM location_logs
    WHERE ${clauses.join(' AND ')}
    ORDER BY recorded_at DESC
    LIMIT ?
  `).all(...params);

  return rows.map((row) => ({
    ...row,
    telemetry: parseJson(row.telemetry),
  }));
}

module.exports = {
  upsertDevice,
  listDevices,
  getDeviceById,
  deleteDevice,
  recordLocation,
  recordHeartbeat,
  getLocationHistory,
};
