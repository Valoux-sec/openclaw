import { expect, it } from "vitest";
import { serializeGoogleRequest } from "./transport-request-body.js";

it("drops an earlier Google tool round before a larger newest recording", () => {
  const part = (size: number) => ({
    inlineData: { mimeType: "audio/wav", data: "A".repeat(size) },
  });
  const previous = part(8_000_000);
  const newest = part(12_000_000);
  const contents = [
    { role: "user", parts: [previous] },
    { role: "model", parts: [{ text: "next" }] },
    { role: "user", parts: [newest] },
  ];
  const body = serializeGoogleRequest({ contents }, [], undefined, new WeakSet([previous, newest]));
  expect(body.length).toBeLessThan(20_000_000);
  expect("inlineData" in previous).toBe(false);
  expect("inlineData" in newest).toBe(true);
});
