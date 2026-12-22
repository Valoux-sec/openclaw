import { expect, it } from "vitest";
import { projectProviderMessages } from "./provider-transcript-transform.js";
import type { ProviderModel, ToolResultMessage } from "./provider-types.js";

const model: ProviderModel = {
  api: "openai-responses",
  provider: "openai",
  id: "test",
  name: "test",
  baseUrl: "https://example.invalid",
  reasoning: false,
  input: ["text", "audio"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 8192,
  maxTokens: 512,
};

it("omits tool audio on a model switch without rewriting the recorded result", () => {
  const result: ToolResultMessage = {
    role: "toolResult",
    toolName: "read",
    toolCallId: "a",
    isError: false,
    timestamp: 1,
    content: [
      { type: "text", text: "clip" },
      { type: "audio", data: "UklGRg==", mimeType: "audio/wav" },
    ],
  };
  for (const target of [
    { ...model, input: ["text"] } satisfies ProviderModel,
    { ...model, api: "anthropic-messages" },
  ]) {
    const [projected] = projectProviderMessages([result], target);
    expect(projected?.content).toEqual([
      result.content[0],
      { type: "text", text: expect.stringContaining("audio omitted") },
    ]);
  }
  expect(projectProviderMessages([result], model)[0]?.content).toEqual(result.content);
  expect(result.content[1]?.type).toBe("audio");
});

it("omits replayed audio whose payload has been removed", () => {
  const result: ToolResultMessage = {
    role: "toolResult",
    toolName: "read",
    toolCallId: "a",
    isError: false,
    timestamp: 1,
    content: [{ type: "audio", mimeType: "audio/wav", data: "YXVkaW8=" }],
  };
  const [clip] = result.content;
  if (!clip) {
    throw new Error("Missing audio fixture");
  }
  Reflect.deleteProperty(clip, "data");
  expect(projectProviderMessages([result], model)[0]?.content).toEqual([
    { type: "text", text: expect.stringContaining("audio omitted") },
  ]);
});

it("keeps valid tool content beside null history entries", () => {
  const result: ToolResultMessage = {
    role: "toolResult",
    toolName: "read",
    toolCallId: "a",
    isError: false,
    timestamp: 1,
    content: [{ type: "text", text: "ok" }],
  };
  Reflect.set(result.content, 1, null);
  expect(projectProviderMessages([result], model)[0]?.content).toEqual([
    { type: "text", text: "ok" },
  ]);
});
