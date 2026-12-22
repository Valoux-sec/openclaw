import { expectTypeOf, it } from "vitest";
import type { Context, ImageContent, Message, ToolResultMessage, TextContent } from "./llm.js";

it("keeps standard SDK contexts exhaustively readable as text and images for tool results", () => {
  type Block = TextContent | ImageContent;
  expectTypeOf<ToolResultMessage["content"]>().toEqualTypeOf<Block[]>();
  expectTypeOf<Extract<Message, { role: "toolResult" }>["content"]>().toEqualTypeOf<Block[]>();
  expectTypeOf<
    Extract<Context["messages"][number], { role: "toolResult" }>["content"]
  >().toEqualTypeOf<Block[]>();
});
