import { describe, expect, expectTypeOf, it, vi } from "vitest";

vi.mock("../agents/tools/common.js", () => {
  throw new Error("tool-results must not load the broad agent tool helpers");
});

import type { AgentToolResult as CoreResult } from "./agent-core.js";
import { jsonResult, textResult, type AgentToolResult } from "./tool-results.js";

describe("tool result helpers", () => {
  it("keeps both SDK result exports exhaustively readable as text or image", () => {
    expectTypeOf<CoreResult<number>>().toEqualTypeOf<AgentToolResult<number>>();
    function read(result: AgentToolResult<number>) {
      return result.content.map((block) => {
        if (block.type === "text") {
          return block.text;
        }
        expectTypeOf(block.type).toEqualTypeOf<"image">();
        return block.data;
      });
    }
    expect(read(textResult("ok", 1))).toEqual(["ok"]);
  });

  it("preserves typed JSON details", () => {
    const payload = { ok: true, messageId: "msg-1" };
    const result = jsonResult(payload);

    expectTypeOf(result).toEqualTypeOf<AgentToolResult<typeof payload>>();
    expect(result).toEqual({
      content: [{ type: "text", text: JSON.stringify(payload) }],
      details: payload,
    });
  });

  it("keeps model text separate from typed details", () => {
    const details = { ok: true, messageId: "msg-1" };
    const result = textResult("Message sent.", details);

    expectTypeOf(result).toEqualTypeOf<AgentToolResult<typeof details>>();
    expect(result).toEqual({
      content: [{ type: "text", text: "Message sent." }],
      details,
    });
  });
});
