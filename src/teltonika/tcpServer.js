const net = require('net');
const { parseAvlPacket } = require('./codec8');
const trackingService = require('../services/trackingService');

/**
 * Starts a raw TCP server for Teltonika GPS trackers (Codec 8 & Codec 8 Extended).
 */
function startTeltonikaServer({ port, host, io }) {
  const server = net.createServer((socket) => {
    let imei = null;
    let buffer = Buffer.alloc(0);

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);

      try {
        // Step 1: IMEI Handshake ([2-byte length][IMEI ASCII])
        if (!imei) {
          if (buffer.length < 2) return;
          const imeiLen = buffer.readUInt16BE(0);
          if (imeiLen < 10 || imeiLen > 20) {
            socket.write(Buffer.from([0x00]));
            socket.destroy();
            return;
          }
          if (buffer.length < 2 + imeiLen) return;

          imei = buffer.slice(2, 2 + imeiLen).toString('ascii').trim();
          buffer = buffer.slice(2 + imeiLen);

          // Accept IMEI
          socket.write(Buffer.from([0x01]));
          console.log(`[teltonika] Tracker connected: ${imei}`);

          const device = trackingService.recordHeartbeat({
            deviceId: imei,
            name: `Teltonika ${imei}`,
            type: 'teltonika',
          });
          io.emit('device:status', { id: imei, status: 'online' });
          io.emit('device:updated', device);
        }

        // Step 2: Process one or more complete AVL packets in buffer
        while (buffer.length >= 12) {
          const dataLength = buffer.readUInt32BE(4);
          const packetLength = 8 + dataLength + 4;
          if (buffer.length < packetLength) break;

          const packet = buffer.slice(0, packetLength);
          buffer = buffer.slice(packetLength);

          const { recordCount, records } = parseAvlPacket(packet);
          const orderedRecords = [...records].sort(
            (a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt)
          );

          for (const rec of orderedRecords) {
            // Keep connected/unfixed trackers online with refreshed telemetry without logging (0, 0)
            if (rec.lat === 0 && rec.lng === 0 && rec.satellites === 0) {
              const device = trackingService.recordHeartbeat({
                deviceId: imei,
                name: `Teltonika ${imei}`,
                type: 'teltonika',
                telemetry: rec.telemetry,
              });
              io.emit('device:status', { id: imei, status: 'online' });
              io.emit('device:updated', device);
              continue;
            }

            const update = trackingService.recordLocation({
              deviceId: imei,
              lat: rec.lat,
              lng: rec.lng,
              speed: rec.speed,
              heading: rec.heading,
              altitude: rec.altitude,
              recordedAt: rec.recordedAt,
              name: `Teltonika ${imei}`,
              type: 'teltonika',
              telemetry: rec.telemetry,
            });

            io.emit('device:location', update);
            io.to(`device:${update.deviceId}`).emit('location', update);
          }

          // Acknowledge with 4-byte record count so tracker clears its buffer
          const ack = Buffer.alloc(4);
          ack.writeUInt32BE(recordCount, 0);
          socket.write(ack);
        }
      } catch (err) {
        console.error(`[teltonika] Packet error (${imei || 'unknown'}):`, err.message);
        socket.destroy();
      }
    });

    socket.on('error', (err) => {
      if (err.code !== 'ECONNRESET') {
        console.error(`[teltonika] Socket error (${imei || 'unknown'}):`, err.message);
      }
    });
  });

  server.listen(port, host, () => {
    console.log(`Teltonika TCP server listening on ${host}:${port}`);
  });

  return server;
}

module.exports = { startTeltonikaServer };
