const express = require('express');
const trackingService = require('../services/trackingService');

/**
 * Validates numeric latitude and longitude coordinates.
 */
function isValidCoordinates(lat, lng) {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/***
 * Creates the tracking API router with access to the Socket.IO server instance.
 */
function createTrackingRouter(io) {
  const router = express.Router();

  router.get('/devices', (req, res) => {
    const { status, type } = req.query;
    const devices = trackingService.listDevices({ status, type });
    res.json({ count: devices.length, devices });
  });

  router.post('/devices', (req, res) => {
    const { id, name, type, metadata } = req.body || {};
    if (!id || typeof id !== 'string') {
      return res.status(400).json({ error: 'Device "id" (string) is required' });
    }
    const device = trackingService.upsertDevice({
      id: id.trim(),
      name: (name && String(name).trim()) || id.trim(),
      type,
      metadata,
    });
    io.emit('device:updated', device);
    res.status(201).json({ device });
  });

  router.get('/devices/:id', (req, res) => {
    const device = trackingService.getDeviceById(req.params.id);
    if (!device) {
      return res.status(404).json({ error: 'Device not found' });
    }
    res.json({ device });
  });

  router.delete('/devices/:id', (req, res) => {
    const deleted = trackingService.deleteDevice(req.params.id);
    if (!deleted) {
      return res.status(404).json({ error: 'Device not found' });
    }
    io.emit('device:deleted', { id: req.params.id });
    res.json({ deleted: true, id: req.params.id });
  });

  const handleIngest = (req, res) => {
    const deviceId = req.params.deviceId || req.body?.deviceId;
    if (!deviceId || typeof deviceId !== 'string') {
      return res.status(400).json({ error: '"deviceId" is required' });
    }

    const lat = Number(req.body?.lat);
    const lng = Number(req.body?.lng);
    if (!isValidCoordinates(lat, lng)) {
      return res.status(400).json({
        error: 'Valid numeric "lat" (-90..90) and "lng" (-180..180) are required',
      });
    }

    const { speed, heading, accuracy, altitude, recordedAt, name, type } = req.body || {};
    const update = trackingService.recordLocation({
      deviceId: deviceId.trim(),
      lat,
      lng,
      speed: speed !== undefined ? Number(speed) : null,
      heading: heading !== undefined ? Number(heading) : null,
      accuracy: accuracy !== undefined ? Number(accuracy) : null,
      altitude: altitude !== undefined ? Number(altitude) : null,
      recordedAt,
      name,
      type,
    });

    io.emit('device:location', update);
    io.to(`device:${update.deviceId}`).emit('location', update);

    res.status(201).json({ location: update });
  };

  router.post('/tracking', handleIngest);
  router.post('/tracking/:deviceId', handleIngest);

  router.get('/tracking/:deviceId/history', (req, res) => {
    const device = trackingService.getDeviceById(req.params.deviceId);
    if (!device) {
      return res.status(404).json({ error: 'Device not found' });
    }
    const { from, to, limit } = req.query;
    const history = trackingService.getLocationHistory(req.params.deviceId, {
      from,
      to,
      limit,
    });
    res.json({ deviceId: req.params.deviceId, count: history.length, history });
  });

  return router;
}

module.exports = { createTrackingRouter };
