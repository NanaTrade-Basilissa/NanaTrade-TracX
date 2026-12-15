const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { Server } = require('socket.io');

const config = require('./src/config/env');
const { getDb, closeDb } = require('./src/db/database');
const { requireApiKey } = require('./src/middleware/auth');
const { createTrackingRouter } = require('./src/routes/tracking');
const { startScheduledJobs } = require('./src/jobs/cleanup');
const { startTeltonikaServer } = require('./src/teltonika/tcpServer');
const trackingService = require('./src/services/trackingService');

// Initialize SQLite database
getDb();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: config.corsOrigin,
    methods: ['GET', 'POST', 'DELETE'],
  },
});

app.use(helmet());
app.use(cors({ origin: config.corsOrigin }));
app.use(express.json());

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// Tracking REST API
app.use('/api', requireApiKey, createTrackingRouter(io));

// Socket.IO real-time tracking handlers
io.on('connection', (socket) => {
  socket.on('subscribe:device', (deviceId) => {
    if (typeof deviceId === 'string' && deviceId.trim()) {
      socket.join(`device:${deviceId.trim()}`);
    }
  });

  socket.on('unsubscribe:device', (deviceId) => {
    if (typeof deviceId === 'string' && deviceId.trim()) {
      socket.leave(`device:${deviceId.trim()}`);
    }
  });

  socket.on('location:update', (payload, ack) => {
    try {
      const { deviceId, lat, lng, speed, heading, accuracy, altitude, recordedAt } =
        payload || {};
      if (!deviceId || typeof lat !== 'number' || typeof lng !== 'number') {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'deviceId, numeric lat, and numeric lng are required' });
        }
        return;
      }

      const update = trackingService.recordLocation({
        deviceId: String(deviceId).trim(),
        lat,
        lng,
        speed: speed ?? null,
        heading: heading ?? null,
        accuracy: accuracy ?? null,
        altitude: altitude ?? null,
        recordedAt,
      });

      io.emit('device:location', update);
      io.to(`device:${update.deviceId}`).emit('location', update);

      if (typeof ack === 'function') {
        ack({ ok: true, location: update });
      }
    } catch (err) {
      if (typeof ack === 'function') {
        ack({ ok: false, error: err.message });
      }
    }
  });
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('[server:error]', err);
  res.status(500).json({ error: 'Internal server error' });
});

if (config.port === config.teltonikaPort) {
  console.error(
    `[config:error] PORT (${config.port}) and TELTONIKA_PORT (${config.teltonikaPort}) cannot be the same. Set PORT=5999 and TELTONIKA_PORT=5027 in your environment variables.`
  );
  process.exit(1);
}

const jobs = startScheduledJobs(io);
const teltonikaServer = startTeltonikaServer({
  port: config.teltonikaPort,
  host: config.host,
  io,
});

teltonikaServer.on('error', (err) => {
  console.error(`[teltonika:error] Failed to bind ${config.host}:${config.teltonikaPort}: ${err.message}`);
  process.exit(1);
});

server.on('error', (err) => {
  console.error(`[server:error] Failed to bind ${config.host}:${config.port}: ${err.message}`);
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  console.log(`Tracking server running on http://${config.host}:${config.port}`);
});

function shutdown(signal) {
  console.log(`\nReceived ${signal}, shutting down gracefully...`);
  jobs.stop();
  teltonikaServer.close();
  io.close(() => {
    server.close(() => {
      closeDb();
      process.exit(0);
    });
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
