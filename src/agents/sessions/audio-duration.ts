function wavSeconds(header: Buffer, bytes: number) {
  if (header.toString("latin1", 0, 4) !== "RIFF" || header.toString("latin1", 8, 12) !== "WAVE") {
    return undefined;
  }
  let byteRate = 0;
  for (let offset = 12; offset + 8 <= header.length;) {
    const chunk = header.toString("latin1", offset, offset + 4);
    const size = header.readUInt32LE(offset + 4);
    offset += 8;
    if (chunk === "fmt " && size >= 16 && offset + 16 <= header.length) {
      byteRate = header.readUInt32LE(offset + 8);
    }
    if (chunk === "data" && byteRate && size && size <= bytes - offset) {
      return size / byteRate;
    }
    offset += size + (size % 2);
  }
  return undefined;
}

const MPEG1_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG2_KBPS = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

function mp3Seconds(header: Buffer, bytes: number) {
  let start = 0;
  if (header.toString("latin1", 0, 3) === "ID3") {
    start = 10 + header.subarray(6, 10).reduce((size, byte) => size * 128 + byte, 0);
  }
  if (start + 4 > header.length) {
    return undefined;
  }
  const frame = header.readUInt32BE(start);
  const version = (frame >>> 19) & 3;
  const layer = (frame >>> 17) & 3;
  const mpeg1 = version === 3;
  const kbps = (mpeg1 ? MPEG1_KBPS : MPEG2_KBPS)[(frame >>> 12) & 15];
  const sampleRate = [44_100, 48_000, 32_000][(frame >>> 10) & 3];
  if (frame >>> 21 !== 0x7ff || version === 1 || layer !== 1 || !kbps || !sampleRate) {
    return undefined;
  }
  const mono = ((frame >>> 6) & 3) === 3;
  const sideInfo = mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17;
  const offset = start + 4 + sideInfo;
  const tag = header.toString("latin1", offset, offset + 4);
  if (
    (tag === "Xing" || tag === "Info") &&
    offset + 12 <= header.length &&
    header.readUInt32BE(offset + 4) & 1
  ) {
    const frames = header.readUInt32BE(offset + 8);
    if (frames) {
      const hz = sampleRate / (mpeg1 ? 1 : version === 2 ? 2 : 4);
      return (frames * (mpeg1 ? 1152 : 576)) / hz;
    }
  }
  return (bytes - start) / (kbps * 125);
}

export function estimateAudioSeconds(data: string, mimeType: unknown, bytes: number): number {
  const header = Buffer.from(data.slice(0, 4096), "base64");
  if (mimeType === "audio/wav") {
    return wavSeconds(header, bytes) ?? bytes / 16_000;
  }
  const seconds = mimeType === "audio/mpeg" ? mp3Seconds(header, bytes) : undefined;
  return seconds ?? bytes / 4_000;
}
