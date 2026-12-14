const CODEC_8 = 0x08;
const CODEC_8_EXT = 0x8e;

/**
 * Parses a Teltonika IO element block into a `{ [ioId]: value }` map
 * and returns `{ io, eventIoId, nextOffset }`.
 * Supports both Codec 8 (1-byte IDs/counts) and Codec 8 Extended (2-byte IDs/counts + NX).
 */
function parseIoBlock(buf, offset, isExtended) {
  const step = isExtended ? 2 : 1;
  const readVal = isExtended ? (o) => buf.readUInt16BE(o) : (o) => buf.readUInt8(o);

  const eventIoId = readVal(offset);
  offset += step;
  offset += step; // skip total IO count

  const io = {};
  const readers = [
    [1, (o) => buf.readUInt8(o)],
    [2, (o) => buf.readUInt16BE(o)],
    [4, (o) => buf.readUInt32BE(o)],
    [8, (o) => {
      const big = buf.readBigUInt64BE(o);
      return big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : big.toString();
    }],
  ];

  for (const [valSize, readIoValue] of readers) {
    const count = readVal(offset);
    offset += step;
    for (let i = 0; i < count; i++) {
      const id = readVal(offset);
      offset += step;
      io[id] = readIoValue(offset);
      offset += valSize;
    }
  }

  // Codec 8 Extended variable-length NX IO elements
  if (isExtended) {
    const nxCount = buf.readUInt16BE(offset);
    offset += 2;
    for (let i = 0; i < nxCount; i++) {
      const id = buf.readUInt16BE(offset);
      offset += 2;
      const len = buf.readUInt16BE(offset);
      offset += 2;
      io[id] = buf.slice(offset, offset + len).toString('hex');
      offset += len;
    }
  }

  return { io, eventIoId, nextOffset: offset };
}

/**
 * Extracts common human-readable telemetry fields from raw Teltonika IO IDs.
 */
function extractTelemetry(io, satellites, priority, eventIoId) {
  const telemetry = {
    satellites,
    priority,
    eventIoId,
    io,
  };

  if (io[239] !== undefined) telemetry.ignition = io[239] === 1;
  if (io[240] !== undefined) telemetry.movement = io[240] === 1;
  if (io[21] !== undefined) telemetry.gsmSignal = io[21];
  if (io[66] !== undefined) telemetry.externalVoltageMv = io[66];
  if (io[67] !== undefined) telemetry.batteryVoltageMv = io[67];
  if (io[68] !== undefined) telemetry.batteryCurrentMa = io[68];
  if (io[16] !== undefined) telemetry.odometerMeters = io[16];
  if (io[1] !== undefined) telemetry.digitalInput1 = io[1] === 1;
  if (io[200] !== undefined) telemetry.sleepMode = io[200];

  return telemetry;
}

/**
 * Parses a complete Teltonika Codec 8 / Codec 8 Extended AVL TCP packet.
 * Returns { codecId, recordCount, records } or throws on unsupported/malformed data.
 */
function parseAvlPacket(packet) {
  if (packet.length < 15) {
    throw new Error('AVL packet too short');
  }

  const preamble = packet.readUInt32BE(0);
  if (preamble !== 0) {
    throw new Error(`Invalid Teltonika preamble: 0x${preamble.toString(16)}`);
  }

  const dataLength = packet.readUInt32BE(4);
  const expectedTotalLength = 8 + dataLength + 4; // preamble(4) + len(4) + data + crc(4)
  if (packet.length < expectedTotalLength) {
    throw new Error('Incomplete AVL packet');
  }

  let offset = 8;
  const codecId = packet.readUInt8(offset++);
  if (codecId !== CODEC_8 && codecId !== CODEC_8_EXT) {
    throw new Error(`Unsupported Teltonika codec: 0x${codecId.toString(16)}`);
  }

  const isExtended = codecId === CODEC_8_EXT;
  const recordCount = packet.readUInt8(offset++);
  const records = [];

  for (let i = 0; i < recordCount; i++) {
    const timestampMs = Number(packet.readBigUInt64BE(offset));
    offset += 8;

    const priority = packet.readUInt8(offset++);

    // GPS Element (15 bytes)
    const lng = packet.readInt32BE(offset) / 1e7;
    offset += 4;
    const lat = packet.readInt32BE(offset) / 1e7;
    offset += 4;
    const altitude = packet.readInt16BE(offset);
    offset += 2;
    const heading = packet.readUInt16BE(offset);
    offset += 2;
    const satellites = packet.readUInt8(offset++);
    const speed = packet.readUInt16BE(offset);
    offset += 2;

    const { io, eventIoId, nextOffset } = parseIoBlock(packet, offset, isExtended);
    offset = nextOffset;

    records.push({
      recordedAt: new Date(timestampMs).toISOString(),
      priority,
      lat,
      lng,
      altitude,
      heading,
      satellites,
      speed,
      telemetry: extractTelemetry(io, satellites, priority, eventIoId),
    });
  }

  return {
    codecId,
    recordCount,
    records,
  };
}

module.exports = {
  CODEC_8,
  CODEC_8_EXT,
  parseAvlPacket,
};
