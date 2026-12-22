import {
  PROVIDER_CONTEXT_HANDOFF,
  type ProviderContext,
  type ProviderStreamOptions,
} from "@openclaw/ai/provider-types";
import { standardStreamContext, type Context } from "@openclaw/llm-core/types";
import type { StreamFn } from "openclaw/plugin-sdk/agent-core";
import type { AgentMessage } from "../../runtime/index.js";

type MessageTransform = (
  messages: AgentMessage[],
  model: Parameters<StreamFn>[0],
) => AgentMessage[];
type ProviderContextMaterializer = (input: {
  context: Context;
  signal?: AbortSignal;
}) => Promise<ProviderContext>;

export function wrapStreamFnWithMessageTransform(
  streamFn: StreamFn,
  transform: MessageTransform,
  materializeProviderContext?: ProviderContextMaterializer,
): (
  model: Parameters<StreamFn>[0],
  context: Context,
  options?: ProviderStreamOptions,
) => ReturnType<StreamFn> {
  return (model, context, options) => {
    const messages = context.messages;
    const nextMessages = transform(messages, model);
    const nextContext =
      nextMessages !== messages
        ? {
            ...context,
            messages: nextMessages as typeof context.messages,
          }
        : context;
    if (!materializeProviderContext) {
      return streamFn(model, standardStreamContext(nextContext), options);
    }
    let providerContext: Promise<ProviderContext> | undefined;
    const materialize = async () => {
      const incoming = options?.[PROVIDER_CONTEXT_HANDOFF];
      let source = nextContext;
      if (incoming) {
        const original = await incoming();
        const results = new Map(
          original.messages.flatMap((message, index) => {
            const projected = messages[index];
            return message.role === "toolResult" &&
              projected?.role === "toolResult" &&
              projected.toolCallId === message.toolCallId &&
              Array.isArray(message.content) &&
              message.content.some((block) => block?.type === "audio")
              ? [[projected, message] as const]
              : [];
          }),
        );
        if (results.size) {
          source = {
            ...nextContext,
            messages: nextContext.messages.map((message) =>
              message.role === "toolResult" ? (results.get(message) ?? message) : message,
            ),
          };
        }
      }
      return materializeProviderContext({ context: source, signal: options?.signal });
    };
    const handoff = async (): Promise<ProviderContext> => {
      options?.signal?.throwIfAborted();
      return (providerContext ??= materialize());
    };
    return streamFn(model, standardStreamContext(nextContext), {
      ...options,
      [PROVIDER_CONTEXT_HANDOFF]: handoff,
    } as ProviderStreamOptions & NonNullable<Parameters<StreamFn>[2]>);
  };
}
