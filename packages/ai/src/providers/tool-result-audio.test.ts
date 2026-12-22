import { expect, it } from "vitest";
import { convertMessages } from "../openai-completions-messages.js";
import { assistantMessage } from "../provider-transport-parity.test-support.js";
import { PROVIDER_MODEL_INPUT, type AudioContent } from "../provider-types.js";
import { buildAnthropicRequest } from "../transports/anthropic-messages.js";
import { resolveOpenAICompletionsCompat } from "../transports/openai-completions-compat.js";
import { convertProviderResponsesMessages } from "../transports/openai-responses-replay-messages-internal.js";
import type { Context, Model } from "../types.js";
import { buildGoogleInteractionsParams } from "./google-interactions-request.js";
import { projectGoogleMessages } from "./google-messages.js";
import { buildGoogleGenerateContentParams } from "./google-shared.js";
import { makeProviderModel } from "./provider-model.test-support.js";

const wav: AudioContent = { type: "audio", mimeType: "audio/wav", data: "UklGRgQAAABXQVZF" };
const mp3: AudioContent = { type: "audio", mimeType: "audio/mpeg", data: "SUQzBAAAAAAAFA==" };
const labels = ["Audio from tool result #1 (listen):", "Audio from tool result #2 (listen):"];
const wireWav = { type: "input_audio", input_audio: { format: "wav", data: wav.data } };
const wireMp3 = { type: "input_audio", input_audio: { format: "mp3", data: mp3.data } };
function context(model: Model): Context {
  const calls = ["call_one", "call_two"].map((id) => ({
    type: "toolCall" as const,
    id,
    name: "listen",
    arguments: {},
  }));
  return {
    tools: [{ name: "listen", description: "listen", parameters: { type: "object" } }],
    messages: [
      assistantMessage(model, calls, { stopReason: "toolUse" }),
      ...calls.map(({ id }, i) => ({
        role: "toolResult" as const,
        toolCallId: id,
        toolName: "listen",
        isError: false,
        timestamp: i + 2,
        content: i === 0 ? [{ type: "text" as const, text: "first" }, wav] : [mp3],
      })),
    ],
  };
}

it("keeps Responses function outputs adjacent before labelled tool audio", () => {
  const model = makeProviderModel("openai-responses", "openai", "test");
  const input = convertProviderResponsesMessages(model, context(model), new Set(["openai"]), {
    providerInput: ["text", "audio"],
  });
  expect(input.slice(-3)).toEqual([
    { type: "function_call_output", call_id: "call_one", output: "first" },
    { type: "function_call_output", call_id: "call_two", output: "(see attached audio)" },
    {
      type: "message",
      role: "user",
      content: [
        { type: "input_text", text: labels[0] },
        wireWav,
        { type: "input_text", text: labels[1] },
        wireMp3,
      ],
    },
  ]);
});

it("keeps Chat Completions tool replies adjacent and never sends undeclared audio", () => {
  const model = makeProviderModel("openai-completions", "openai", "test");
  const source = context(model);
  const compat = resolveOpenAICompletionsCompat(model);
  const omitted = convertMessages(model, source, compat);
  expect(omitted.at(-1)).toMatchObject({
    role: "tool",
    content: "(audio omitted: provider does not support audio input)",
  });
  expect(JSON.stringify(omitted)).not.toContain(wav.data);
  const input = convertMessages({ ...model, input: ["text", "audio"] }, source, compat);
  expect(input.slice(-3)).toMatchObject([
    { role: "tool", tool_call_id: "call_one", content: "first" },
    { role: "tool", tool_call_id: "call_two", content: "(see attached audio)" },
    {
      role: "user",
      content: [
        { type: "text", text: labels[0] },
        wireWav,
        { type: "text", text: labels[1] },
        wireMp3,
      ],
    },
  ]);
});

it("places Gemini tool audio after the grouped function responses", () => {
  const model = makeProviderModel("google-generative-ai", "google", "gemini-3");
  const { contents: input } = buildGoogleGenerateContentParams(model, context(model), {
    [PROVIDER_MODEL_INPUT]: ["text", "audio"],
  });
  expect(input.slice(-2)).toMatchObject([
    {
      role: "user",
      parts: [
        { functionResponse: { response: { output: "first" } } },
        { functionResponse: { response: { output: "(see attached audio)" } } },
      ],
    },
    {
      role: "user",
      parts: [
        { text: labels[0] },
        { inlineData: { mimeType: wav.mimeType, data: wav.data } },
        { text: labels[1] },
        { inlineData: { mimeType: mp3.mimeType, data: mp3.data } },
      ],
    },
  ]);
});

it("marks only earlier tool recordings as removable in managed Gemini requests", () => {
  const model = makeProviderModel("google-generative-ai", "google", "gemini-3");
  const historicalAudio = new WeakSet<object>();
  const contents = projectGoogleMessages({
    model: { ...model, input: ["text", "audio"] },
    replay: "managed",
    requiresToolCallSignature: false,
    historicalAudio,
    messages: [
      { role: "user", content: "first", timestamp: 1 },
      ...context(model).messages,
      { role: "user", content: "second", timestamp: 4 },
      ...context(model).messages,
    ],
  });
  const audio = contents.flatMap((turn) => turn.parts).filter((part) => part.inlineData);
  expect(audio.map((part) => historicalAudio.has(part))).toEqual([true, true, false, false]);
});

it("projects Google Interactions tool audio as a labelled user input", () => {
  const model = makeProviderModel("google-interactions", "google", "gemini-3");
  const { input } = buildGoogleInteractionsParams(model, context(model), {
    [PROVIDER_MODEL_INPUT]: ["text", "audio"],
  });
  expect(input.slice(-3)).toMatchObject([
    { type: "function_result", result: [{ type: "text", text: "first" }] },
    { type: "function_result", result: [{ type: "text", text: "(see attached audio)" }] },
    {
      type: "user_input",
      content: [
        { type: "text", text: labels[0] },
        { type: "audio", mime_type: "audio/wav", data: wav.data },
        { type: "text", text: labels[1] },
        { type: "audio", mime_type: "audio/mp3", data: mp3.data },
      ],
    },
  ]);
});

it("explicitly omits tool audio on managed Anthropic requests", async () => {
  const model = makeProviderModel("anthropic-messages", "anthropic", "test");
  const { params } = await buildAnthropicRequest(
    model,
    context(model),
    undefined,
    "transport",
    false,
    false,
  );
  const body = JSON.stringify(params.messages);
  expect(body).toContain("(audio omitted: provider does not support audio input)");
  expect(body).not.toContain(wav.data);
  expect(body).not.toContain(mp3.data);
});
