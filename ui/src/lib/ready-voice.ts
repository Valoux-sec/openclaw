import type { TalkCatalogResult } from "@openclaw/gateway-protocol";
import type { GatewayBrowserClient, GatewayEventFrame } from "../api/gateway.ts";
import { modelAuthEventInvalidates } from "./model-auth-request-state.ts";

type ReadyVoice = Map<string, Promise<TalkCatalogResult>>;

const readyVoice = new WeakMap<GatewayBrowserClient, ReadyVoice>();

export function readyVoiceByAgent(client: GatewayBrowserClient): ReadyVoice {
  let agents = readyVoice.get(client);
  if (!agents) {
    agents = new Map();
    readyVoice.set(client, agents);
  }
  return agents;
}

export function clearReadyVoice(client: GatewayBrowserClient): void {
  readyVoice.delete(client);
}

export function receiveReadyVoiceEvent(
  client: GatewayBrowserClient,
  event: GatewayEventFrame,
): void {
  if (
    event.event === "config.changed" ||
    event.event === "plugins.changed" ||
    modelAuthEventInvalidates(event)
  ) {
    clearReadyVoice(client);
  }
}
