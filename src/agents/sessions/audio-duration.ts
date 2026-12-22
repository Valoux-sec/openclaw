function wavSeconds(source: Buffer | string, bytes: number) {
  const header = audioHeader(source, 0);
  if (header.toString("latin1", 0, 4) !== "RIFF" || header.toString("latin1", 8, 12) !== "WAVE") {
    return undefined;
  }
  let byteRate = 0;
  let blockAlign = 0;
  for (let offset = 12; offset + 8 <= bytes;) {
    const chunkHeader = audioHeader(source, offset);
    if (chunkHeader.length < 8) {
      return undefined;
    }
    const chunk = chunkHeader.toString("latin1", 0, 4);
    const size = chunkHeader.readUInt32LE(4);
    offset += 8;
    if (chunk === "fmt " && size >= 16 && chunkHeader.length >= 24) {
      byteRate = chunkHeader.readUInt32LE(16);
      blockAlign = chunkHeader.readUInt16LE(20);
    }
    if (
      chunk === "data" &&
      byteRate &&
      blockAlign &&
      size >= blockAlign &&
      size <= bytes - offset
    ) {
      return size / byteRate;
    }
    offset += size + (size % 2);
  }
  return undefined;
}

const MPEG1_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG2_KBPS = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

function id3TagLength(buffer: Buffer): number | undefined {
  if (buffer.toString("latin1", 0, 3) !== "ID3") {
    return 0;
  }
  if (
    buffer.length < 10 ||
    ![2, 3, 4].includes(buffer.readUInt8(3)) ||
    buffer[4] === 0xff ||
    (buffer.readUInt32BE(6) & 0x80808080) !== 0
  ) {
    return undefined;
  }
  let size = 0;
  for (const byte of buffer.subarray(6, 10)) {
    size = (size << 7) | byte;
  }
  const footer = buffer[3] === 4 && (buffer.readUInt8(5) & 0x10) !== 0;
  return 10 + size + (footer ? 10 : 0);
}

const AUDIO_HEADER_BYTES = 4 + 32 + 12;

function audioHeader(source: Buffer | string, start: number) {
  if (typeof source !== "string") {
    return source.subarray(start, start + AUDIO_HEADER_BYTES);
  }
  const offset = Math.floor(start / 3) * 4;
  const end = Math.ceil((start + AUDIO_HEADER_BYTES) / 3) * 4;
  return Buffer.from(source.slice(offset, end), "base64").subarray(start % 3);
}

function mp3Seconds(source: Buffer | string, bytes: number) {
  let start = 0;
  let header = audioHeader(source, start);
  for (;;) {
    const length = id3TagLength(header);
    if (length === undefined || start + length >= bytes) {
      return undefined;
    }
    if (!length) {
      break;
    }
    start += length;
    header = audioHeader(source, start);
  }
  if (header.length < 4) {
    return undefined;
  }
  const frame = header.readUInt32BE(0);
  const version = (frame >>> 19) & 3;
  const layer = (frame >>> 17) & 3;
  const mpeg1 = version === 3;
  const kbps = (mpeg1 ? MPEG1_KBPS : MPEG2_KBPS)[(frame >>> 12) & 15];
  const sampleRate = [44_100, 48_000, 32_000][(frame >>> 10) & 3];
  if (frame >>> 21 !== 0x7ff || version === 1 || layer !== 1 || !kbps || !sampleRate) {
    return undefined;
  }
  const hz = sampleRate / (mpeg1 ? 1 : version === 2 ? 2 : 4);
  const padding = (frame >>> 9) & 1;
  const frameBytes = Math.floor(((mpeg1 ? 144_000 : 72_000) * kbps) / hz) + padding;
  if (bytes - start < frameBytes) {
    return undefined;
  }
  const mono = ((frame >>> 6) & 3) === 3;
  const sideInfo = mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17;
  const offset = 4 + sideInfo;
  const tag = header.toString("latin1", offset, offset + 4);
  if (
    (tag === "Xing" || tag === "Info") &&
    offset + 12 <= header.length &&
    header.readUInt32BE(offset + 4) & 1
  ) {
    const frames = header.readUInt32BE(offset + 8);
    if (frames) {
      return (frames * (mpeg1 ? 1152 : 576)) / hz;
    }
  }
  return (bytes - start) / (kbps * 125);
}

export function hasAudioPayload(buffer: Buffer, mime: "audio/wav" | "audio/mpeg") {
  return (mime === "audio/wav" ? wavSeconds : mp3Seconds)(buffer, buffer.length) !== undefined;
}

export function estimateAudioSeconds(data: string, mimeType: unknown, bytes: number): number {
  if (mimeType === "audio/wav") {
    return wavSeconds(data, bytes) ?? bytes / 16_000;
  }
  const seconds = mimeType === "audio/mpeg" ? mp3Seconds(data, bytes) : undefined;
  return seconds ?? bytes / 4_000;
}
