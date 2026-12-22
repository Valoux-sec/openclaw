import type {
  StandardAgentToolResult,
  AgentToolResult,
} from "../../packages/agent-core/src/types.js";
import type { AnyAgentTool } from "./tools/common.js";

type TerminalToolPresentation = { text: string };
type TerminalToolPresentationFormatter = (
  params: unknown,
  result: AgentToolResult<unknown>,
) => TerminalToolPresentation | undefined;

const terminalPresentationByTool = new WeakMap<object, TerminalToolPresentationFormatter>();

export function setToolTerminalPresentation<T extends AnyAgentTool>(
  tool: T,
  formatter: (
    params: unknown,
    result: StandardAgentToolResult<unknown>,
  ) => TerminalToolPresentation | undefined,
): T {
  terminalPresentationByTool.set(tool, (params, result) =>
    formatter(params, {
      ...result,
      content: result.content.map((block) =>
        block.type === "audio"
          ? { type: "text" as const, text: "[Audio omitted from terminal presentation.]" }
          : block,
      ),
    }),
  );
  return tool;
}

export function getToolTerminalPresentation(
  tool: AnyAgentTool,
): TerminalToolPresentationFormatter | undefined {
  return terminalPresentationByTool.get(tool);
}

export function copyToolTerminalPresentation(source: AnyAgentTool, target: AnyAgentTool): void {
  const formatter = terminalPresentationByTool.get(source);
  if (formatter) {
    terminalPresentationByTool.set(target, formatter);
  }
}
