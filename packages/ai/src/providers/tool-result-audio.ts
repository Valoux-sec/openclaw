import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { AUDIO_OMISSION, invalidAudioReason } from "../provider-transcript-transform.js";
import type { ModelInputContent, ProviderMessage } from "../provider-types.js";
import type { ToolResultMessage } from "../types.js";
import { sanitizeSurrogates } from "../utils/sanitize-unicode.js";

export function splitToolAudio(
  message: ToolResultMessage,
  target?: { index: number; attachments: ModelInputContent[] },
) {
  if (!message.content.some((block) => block.type === "audio")) {
    return message;
  }
  const content: ToolResultMessage["content"] = [];
  let labelled = false;
  for (const block of message.content) {
    if (block.type !== "audio") {
      content.push(block);
      continue;
    }
    const reason = target && invalidAudioReason(block);
    if (!target || reason) {
      content.push({ type: "text", text: reason ?? AUDIO_OMISSION });
      continue;
    }
    if (!labelled) {
      const name = sanitizeSurrogates(truncateUtf16Safe(message.toolName ?? "", 64));
      target.attachments.push({
        type: "text",
        text: `Audio from tool result #${target.index}${name ? ` (${name})` : ""}:`,
      });
      labelled = true;
    }
    target.attachments.push(block);
  }
  if (!content.length) {
    content.push({ type: "text", text: "(see attached audio)" });
  }
  return { ...message, content };
}

export function projectToolAudio(
  messages: ProviderMessage[],
  supported: boolean,
  projectedTurns?: WeakSet<object>,
): ProviderMessage[] {
  let projected: ProviderMessage[] | undefined;
  let attachments: ModelInputContent[] = [];
  let index = 0;
  for (const [i, message] of messages.entries()) {
    if (message.role !== "toolResult") {
      projected?.push(message);
      index = 0;
      continue;
    }
    index++;
    const result = splitToolAudio(message, supported ? { index, attachments } : undefined);
    if (result !== message) {
      projected ??= messages.slice(0, i);
    }
    projected?.push(result);
    if (attachments.length && messages[i + 1]?.role !== "toolResult") {
      const turn: ProviderMessage = {
        role: "user",
        content: attachments,
        timestamp: message.timestamp,
        synthetic: true,
      };
      projectedTurns?.add(turn);
      projected?.push(turn);
      attachments = [];
    }
  }
  return projected ?? messages;
}
