import { classifyAttachmentBytes } from "@openclaw/media-core/attachment-classify";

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
  return 10 + size;
}

function hasTextHeader(buffer: Buffer): boolean {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, 4096), {
      stream: true,
    });
    return !/(?![\t\r\n])\p{Cc}/u.test(text);
  } catch {
    return false;
  }
}

export async function classifyReadAttachment(buffer: Buffer) {
  const attachment = await classifyAttachmentBytes({ buffer });
  return attachment.class === "audio" && hasTextHeader(buffer) ? undefined : attachment;
}

export async function isMp3(buffer: Buffer): Promise<boolean> {
  let frames = buffer;
  for (;;) {
    const length = id3TagLength(frames);
    if (length === undefined || length >= frames.length) {
      return false;
    }
    if (!length) {
      break;
    }
    frames = frames.subarray(length);
  }
  const { fileTypeFromBuffer } = await import("file-type");
  return (await fileTypeFromBuffer(frames))?.ext === "mp3";
}
