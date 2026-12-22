import { expect, it } from "vitest";
import { estimateAudioTokenPressure } from "./context-token-pressure.js";

function pressure(mimeType: string, bytes: Buffer) {
  return estimateAudioTokenPressure({ mimeType, data: bytes.toString("base64") });
}

it.each([1, 8193])(
  "charges stereo PCM by playback time with %i bytes of padded metadata",
  (size) => {
    const dataOffset = 44 + size + 1;
    const wav = Buffer.alloc(dataOffset + 8 + 192_000);
    wav.write("RIFF");
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(2, 22);
    wav.writeUInt32LE(48_000, 24);
    wav.writeUInt32LE(192_000, 28);
    wav.writeUInt16LE(4, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("JUNK", 36);
    wav.writeUInt32LE(size, 40);
    wav.write("data", dataOffset);
    wav.writeUInt32LE(192_000, dataOffset + 4);
    expect(pressure("audio/wav", wav)).toBe(38);
  },
);

it.each([
  [0xfb, 0xe0, 40_000],
  [0xe3, 0x18, 1_000],
])("uses Layer III bitrate for header %i/%i after ID3", (version, rate, bytes) => {
  const mp3 = Buffer.alloc(15 + bytes);
  mp3.write("ID3\x04");
  mp3[9] = 5;
  mp3.set([0xff, version, rate, 0xc0], 15);
  expect(pressure("audio/mpeg", mp3)).toBe(38);
});

it("uses Xing frame count instead of the first bitrate for variable-rate MP3", () => {
  const mp3 = Buffer.alloc(18_000);
  mp3.set([0xff, 0xfb, 0x94, 0]);
  mp3.write("Xing", 36);
  mp3.writeUInt32BE(1, 40);
  mp3.writeUInt32BE(125, 44);
  expect(pressure("audio/mpeg", mp3)).toBe(102);
});

it("falls back to byte pressure for incomplete headers", () => {
  expect(pressure("audio/wav", Buffer.from("RIFF1234WAVEfmt "))).toBe(7);
  expect(pressure("audio/mpeg", Buffer.from("ID3"))).toBe(7);
});

it("skips large ID3 artwork before estimating MP3 playback time", () => {
  const start = 10 + 3 * 1024 * 1024;
  const mp3 = Buffer.alloc(start + 160_000);
  mp3.write("ID3\x04");
  mp3.set([1, 64, 0, 0], 6);
  mp3.set([0xff, 0xfb, 0x90, 0], start);
  expect(pressure("audio/mpeg", mp3)).toBe(326);
});

it("skips an ID3v2.4 footer before constant-rate MPEG frames", () => {
  const tag = Buffer.from([4, 0, 0x10, 0, 0, 0, 16]);
  const title = Buffer.from("TIT2\x00\x00\x00\x06\x00\x00\x03Audio");
  const frame = Buffer.alloc(384);
  frame.set([0xff, 0xfb, 0x94, 0]);
  const mp3 = Buffer.concat([
    Buffer.from("ID3"),
    tag,
    title,
    Buffer.from("3DI"),
    tag,
    ...Array<Buffer>(125).fill(frame),
  ]);
  expect(pressure("audio/mpeg", mp3)).toBe(102);
});
