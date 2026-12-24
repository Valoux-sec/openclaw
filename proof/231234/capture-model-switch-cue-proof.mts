#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { createServer as createNetServer } from "node:net";
import path from "node:path";
import { chromium, type Page } from "playwright";
import { readControlUiProofOption } from "../../scripts/lib/control-ui-proof-args.mts";
import { reserveTestPortListener } from "../../src/test-utils/port-claims.ts";
import { acquireGatewayTestClient } from "../../test/helpers/gateway-client.ts";
import {
  createOpenClawTestInstance,
  type OpenClawTestInstance,
} from "../../test/helpers/openclaw-test-instance.ts";
import {
  canRunPlaywrightChromium,
  controlUiSessionUrl,
  resolvePlaywrightChromiumExecutablePath,
} from "../../ui/src/test-helpers/control-ui-e2e.ts";

type Label = "before" | "after";

const rawLabel = readControlUiProofOption(process.argv, "label") ?? "after";
if (rawLabel !== "before" && rawLabel !== "after") {
  throw new Error(`Expected --label before|after, received ${rawLabel}`);
}
const label: Label = rawLabel;
const outputDir = path.resolve(
  readControlUiProofOption(process.argv, "output-dir") ??
    `.artifacts/model-switch-cue-proof/${label}`,
);
await fs.mkdir(outputDir, { recursive: true });

const WIDTHS = [
  { width: 400, height: 860 },
  { width: 820, height: 900 },
  { width: 1280, height: 900 },
];
const SESSION_KEY = "agent:main:model-cue-proof";
const MODEL_A = "proof/gpt-5.5";
const MODEL_B = "proof/gpt-5.6";
const NAME_A = "GPT-5.5";
const NAME_B = "GPT-5.6";
const STREAM_TEXT = "The first reply is still running on GPT-5.5.";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function findOsFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => {
        if (port > 0) {
          resolve(port);
        } else {
          reject(new Error("OS returned no free TCP port"));
        }
      });
    });
  });
}

async function poll<T>(
  fn: () => Promise<T>,
  predicate: (value: T) => boolean,
  description: string,
  timeoutMs = 30_000,
  intervalMs = 150,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T | undefined;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (predicate(last)) {
        return last;
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Timed out waiting for ${description}; last=${JSON.stringify(last) ?? "undefined"}${
      lastError ? `; error=${String(lastError)}` : ""
    }`,
  );
}

function summarizeRow(row: Record<string, unknown> | undefined) {
  if (!row) {
    return null;
  }
  return {
    key: row.key ?? null,
    sessionId: row.sessionId ?? null,
    model: row.model ?? null,
    modelProvider: row.modelProvider ?? null,
    hasActiveRun: row.hasActiveRun ?? null,
    activeRunIds: row.activeRunIds ?? null,
    activeModel: row.activeModel ?? null,
    activeModelProvider: row.activeModelProvider ?? null,
    modelOverrideSource: row.modelOverrideSource ?? null,
  };
}

const rowModelId = (row: Record<string, unknown> | undefined) =>
  String(row?.model ?? "")
    .split("/")
    .pop();

async function main() {
  const executablePath = resolvePlaywrightChromiumExecutablePath(chromium.executablePath());
  if (!canRunPlaywrightChromium(executablePath)) {
    throw new Error(`Playwright Chromium is unavailable at ${executablePath}`);
  }

  const heldResponses: ServerResponse[] = [];
  let providerRequests = 0;
  const providerRequestPaths: string[] = [];
  let providerPort = await findOsFreePort();
  let gatewayPort = await findOsFreePort();
  while (gatewayPort === providerPort) {
    gatewayPort = await findOsFreePort();
  }
  const reservedProvider = await reserveTestPortListener({
    offsets: [0],
    port: providerPort,
    createListener: () =>
      createServer((request, response) => {
        void (async () => {
          const requestPath = `${request.method ?? "?"} ${request.url ?? ""}`;
          providerRequestPaths.push(requestPath);
          console.info(`[proof] provider request: ${requestPath}`);
          if (request.method !== "POST" || !(request.url ?? "").includes("/responses")) {
            request.resume();
            response.writeHead(404).end();
            return;
          }
          for await (const _chunk of request) {
            // Drain the request body before streaming the reply.
          }
          providerRequests += 1;
          const messageId = `msg_proof_${providerRequests}`;
          const responseId = `resp_proof_${providerRequests}`;
          response.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-store",
            connection: "keep-alive",
          });
          response.flushHeaders();
          const send = (event: Record<string, unknown>) => {
            response.write(`data: ${JSON.stringify(event)}\n\n`);
          };
          send({
            type: "response.created",
            response: { id: responseId, status: "in_progress", output: [] },
          });
          send({
            type: "response.in_progress",
            response: { id: responseId, status: "in_progress", output: [] },
          });
          send({
            type: "response.output_item.added",
            output_index: 0,
            item: {
              type: "message",
              id: messageId,
              role: "assistant",
              status: "in_progress",
              content: [],
            },
          });
          send({
            type: "response.content_part.added",
            item_id: messageId,
            output_index: 0,
            content_index: 0,
            part: { type: "output_text", text: "", annotations: [] },
          });
          send({
            type: "response.output_text.delta",
            item_id: messageId,
            output_index: 0,
            content_index: 0,
            delta: STREAM_TEXT,
          });
          const heartbeat = setInterval(() => {
            try {
              response.write(": keepalive\n\n");
            } catch {
              // The stream is already closed.
            }
          }, 5000);
          heldResponses.push(response);
          response.on("close", () => {
            clearInterval(heartbeat);
            console.info(`[proof] provider stream closed (requests=${providerRequests})`);
          });
        })().catch((error: unknown) => {
          console.info(`[proof] provider handler error: ${String(error)}`);
          try {
            response.destroy(error instanceof Error ? error : undefined);
          } catch {
            // Ignore teardown errors.
          }
        });
      }),
  });
  providerPort = reservedProvider.claim.port;

  let instance: OpenClawTestInstance | undefined;
  let client: Awaited<ReturnType<typeof acquireGatewayTestClient>> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let context:
    | Awaited<ReturnType<Awaited<ReturnType<typeof chromium.launch>>["newContext"]>>
    | undefined;
  let pageForDiagnostics: Page | undefined;
  let exitCode = 0;

  try {
    instance = await createOpenClawTestInstance({
      name: "model-cue-proof",
      port: gatewayPort,
      startTimeoutMs: 120_000,
      env: { OPENCLAW_TEST_MINIMAL_GATEWAY: undefined, VITEST: undefined },
      config: {
        update: { checkOnStart: false },
        gateway: {
          controlUi: {
            enabled: true,
            ...(label === "before" ? { root: path.join(process.cwd(), "dist", "control-ui") } : {}),
          },
        },
        cron: { enabled: false },
        agents: {
          ownership: "explicit",
          defaults: {
            workspace: "${OPENCLAW_WORKSPACE_DIR}",
            model: MODEL_A,
            modelPolicy: { allow: ["proof/*"] },
          },
          entries: { main: { identity: { name: "Proof Assistant" } } },
        },
        models: {
          catalogRefresh: { enabled: false },
          providers: {
            proof: {
              api: "openai-responses",
              apiKey: "synthetic-proof-key",
              baseUrl: `http://127.0.0.1:${providerPort}/v1`,
              models: [
                { id: "gpt-5.5", name: NAME_A },
                { id: "gpt-5.6", name: NAME_B },
              ],
            },
          },
        },
        plugins: { allow: [] },
      },
    });
    instance.env.OPENCLAW_WORKSPACE_DIR = instance.state.path("public-workspace");
    await fs.mkdir(instance.env.OPENCLAW_WORKSPACE_DIR, { recursive: true });
    console.info(`[proof] starting real gateway (${label}) on port ${instance.port}...`);
    await instance.startGateway();
    console.info(`[proof] real gateway ready pid=${instance.child?.pid ?? "unknown"}`);

    client = await acquireGatewayTestClient(
      {
        url: instance.url,
        token: instance.gatewayToken,
        env: instance.env,
        clientName: "cli",
        mode: "cli",
        scopes: ["operator.admin"],
        deviceIdentity: null,
        deviceAuthScope: instance.url,
        sharedStateMode: "read-only",
      },
      {
        timeoutMs: 15_000,
        timeoutMessage: "Proof client did not connect",
        closeMessage: "Proof client closed during connect",
      },
    );

    const created = (await client.request("sessions.create", {
      key: SESSION_KEY,
      agentId: "main",
      label: "Model cue proof",
    })) as Record<string, unknown>;
    console.info(`[proof] session created: ${JSON.stringify(created)}`);
    const sessionRow = async () => {
      const result = (await client!.request("sessions.list", {
        agentId: "main",
        limit: 50,
      })) as { sessions?: Record<string, unknown>[] };
      return result.sessions?.find((row) => row.key === SESSION_KEY);
    };

    console.info("[proof] requesting dashboard pairing handoff...");
    let handoffResult = await instance.cli(["dashboard", "--json"], { timeoutMs: 180_000 });
    for (let attempt = 1; handoffResult.code !== 0 && attempt <= 60; attempt += 1) {
      if (!/still preparing|starting|temporarily unavailable/i.test(handoffResult.stderr)) {
        break;
      }
      console.info(
        `[proof] gateway control UI not ready (attempt ${attempt}): ${handoffResult.stderr.trim().slice(0, 200)}`,
      );
      await sleep(2_000);
      handoffResult = await instance.cli(["dashboard", "--json"], { timeoutMs: 180_000 });
    }
    if (handoffResult.code !== 0) {
      throw new Error(`dashboard --json failed: ${handoffResult.stderr}`);
    }
    console.info("[proof] dashboard pairing handoff received");
    const handoff = JSON.parse(handoffResult.stdout) as { browserUrl?: string };
    if (!handoff.browserUrl) {
      throw new Error(`dashboard --json returned no browserUrl: ${handoffResult.stdout}`);
    }
    const baseUrl = `http://127.0.0.1:${instance.port}/`;

    browser = await chromium.launch({ executablePath });
    context = await browser.newContext({
      colorScheme: "dark",
      locale: "en-US",
      reducedMotion: "reduce",
      serviceWorkers: "block",
      viewport: { width: 1280, height: 900 },
    });
    await context.addInitScript("globalThis.__name = (value) => value;");
    await context.addInitScript(() => {
      type HoldState = {
        enabled: boolean;
        frames: Array<{ socket: WebSocket; data: string }>;
      };
      const state = globalThis as unknown as { __proofPatchHold?: HoldState };
      state.__proofPatchHold = { enabled: false, frames: [] };
      const proto = WebSocket.prototype as unknown as {
        send: (this: WebSocket, data: string | ArrayBufferLike | Blob | ArrayBufferView) => void;
      };
      const originalSend = proto.send;
      proto.send = function (this: WebSocket, data) {
        const hold = state.__proofPatchHold;
        if (hold?.enabled && typeof data === "string") {
          try {
            const frame = JSON.parse(data) as { type?: unknown; method?: unknown };
            if (frame.type === "req" && frame.method === "sessions.patch") {
              hold.frames.push({ socket: this, data });
              return;
            }
          } catch {
            // Ignore non-JSON frames.
          }
        }
        originalSend.call(this, data);
      };
    });
    await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
    const page = await context.newPage();
    pageForDiagnostics = page;
    page.setDefaultTimeout(45_000);
    page.on("pageerror", (error) => console.info(`[proof] pageerror: ${String(error)}`));
    page.on("console", (message) => {
      if (message.type() === "error") {
        console.info(`[proof] console.error: ${message.text().slice(0, 400)}`);
      }
    });
    page.on("response", (response) => {
      if (response.status() >= 400) {
        console.info(
          `[proof] http ${response.status()} ${response.request().method()} ${response.url()}`,
        );
      }
    });
    page.on("requestfailed", (request) => {
      console.info(
        `[proof] requestfailed ${request.method()} ${request.url()}: ${request.failure()?.errorText ?? "unknown"}`,
      );
    });

    const pendingPatchIds = new Map<string, Record<string, unknown>>();
    const patchResults: Array<Record<string, unknown>> = [];
    let chatSendFrames = 0;
    page.on("websocket", (socket) => {
      socket.on("framesent", ({ payload }) => {
        try {
          const frame = JSON.parse(String(payload)) as Record<string, unknown>;
          if (frame.type !== "req") {
            return;
          }
          if (frame.method === "sessions.patch") {
            if (typeof frame.id === "string" && frame.params && typeof frame.params === "object") {
              pendingPatchIds.set(frame.id, frame.params as Record<string, unknown>);
            }
          } else if (frame.method === "chat.send") {
            chatSendFrames += 1;
          }
        } catch {
          // Ignore non-JSON frames.
        }
      });
      socket.on("framereceived", ({ payload }) => {
        try {
          const frame = JSON.parse(String(payload)) as Record<string, unknown>;
          if (
            frame.type === "res" &&
            typeof frame.id === "string" &&
            pendingPatchIds.has(frame.id)
          ) {
            const params = pendingPatchIds.get(frame.id);
            pendingPatchIds.delete(frame.id);
            patchResults.push({
              ok: frame.ok === true,
              params: params ?? null,
              error: frame.error ?? null,
            });
          }
        } catch {
          // Ignore non-JSON frames.
        }
      });
    });

    const waitGatewayReady = async (target: Page) => {
      await target.waitForFunction(
        () =>
          (
            window as unknown as {
              openclawControlUi?: { snapshot?: () => { gatewayPhase?: string } };
            }
          ).openclawControlUi?.snapshot?.().gatewayPhase === "connected",
        undefined,
        { timeout: 90_000 },
      );
    };

    console.info("[proof] opening pairing URL...");
    await page.goto(handoff.browserUrl, { waitUntil: "domcontentloaded" });
    const login = page.getByRole("link", { name: "Log in", exact: true });
    if ((await login.count()) > 0 && (await login.isVisible().catch(() => false))) {
      console.info("[proof] clicking pairing login link...");
      await login.click();
      await page.waitForLoadState("domcontentloaded").catch(() => {});
    }
    console.info("[proof] waiting for Control UI gateway connection...");
    await waitGatewayReady(page);
    console.info(`[proof] connected on pairing page url=${page.url()}`);
    await page.goto(controlUiSessionUrl(baseUrl, SESSION_KEY), {
      waitUntil: "domcontentloaded",
    });
    await waitGatewayReady(page);
    console.info(`[proof] session page connected url=${page.url()}`);

    const composer = page.getByRole("textbox", { name: "Chat composer", exact: true });
    await composer.waitFor({ state: "visible", timeout: 60_000 });
    console.info("[proof] composer visible; sending prompt");
    await composer.fill("Hold this reply open while I change the model.");
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    console.info("[proof] send clicked; waiting for user bubble...");
    await page
      .getByText("Hold this reply open while I change the model.", { exact: false })
      .first()
      .waitFor({ state: "visible", timeout: 20_000 });
    console.info("[proof] user bubble visible; waiting for streaming reply...");
    await page
      .locator(".chat-bubble")
      .filter({ hasText: "The first reply is still running" })
      .first()
      .waitFor({ state: "visible", timeout: 30_000 });
    await page
      .getByRole("button", { name: "Stop", exact: true })
      .first()
      .waitFor({ state: "visible", timeout: 15_000 });
    console.info("[proof] streaming reply visible and Stop button shown");

    const activeResult = await poll(
      async () => {
        const row = await sessionRow();
        return row;
      },
      (row) =>
        Boolean(row && row.activeModel) &&
        (row?.hasActiveRun === true || Array.isArray(row?.activeRunIds)),
      "real Gateway active reply model",
      30_000,
    );
    const initialRow = summarizeRow(activeResult);
    console.info("[proof] active session row:", JSON.stringify(initialRow));

    const triggerLocator = () => page.locator('[data-chat-model-select="true"]:visible').first();
    const menuLocator = () => page.locator(".chat-controls__model-menu:visible").last();

    const settle = async () => {
      await page.evaluate(async () => {
        await document.fonts?.ready;
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
      });
      await sleep(250);
    };

    const openPicker = async () => {
      const menu = menuLocator();
      if (!(await menu.isVisible().catch(() => false))) {
        await triggerLocator().click();
        await menu.waitFor({ state: "visible", timeout: 10_000 });
      }
      await sleep(150);
    };
    const closePicker = async () => {
      const menu = menuLocator();
      if (await menu.isVisible().catch(() => false)) {
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {});
      }
      await sleep(100);
    };
    const pickModelOption = async (modelId: string) => {
      await openPicker();
      const menu = menuLocator();
      const option = menu.locator(`[data-chat-model-option="${modelId}"]`).first();
      if (!(await option.isVisible().catch(() => false))) {
        const search = menu.locator("[data-chat-model-search]");
        if ((await search.count()) > 0) {
          await search.fill(modelId.split("/").pop() ?? modelId);
          await sleep(300);
        }
        if (!(await option.isVisible().catch(() => false))) {
          const provider = modelId.split("/")[0];
          const toggle = menu.locator(`[data-chat-model-provider-toggle="${provider}"]`);
          if (
            (await toggle.count()) > 0 &&
            (await toggle.getAttribute("aria-selected")) === "false"
          ) {
            await toggle.click();
            await sleep(200);
          }
          const more = menu.locator("[data-chat-model-more-toggle]:visible").first();
          if (await more.isVisible().catch(() => false)) {
            await more.click();
            await sleep(200);
          }
        }
      }
      await option.waitFor({ state: "visible", timeout: 10_000 });
      await option.click();
      const confirmButton = page.getByRole("button", { name: "Switch model", exact: true });
      const targetModelId = modelId.split("/").pop() ?? modelId;
      const confirmDeadline = Date.now() + 10_000;
      while (Date.now() < confirmDeadline) {
        if (
          (await confirmButton.count()) > 0 &&
          (await confirmButton.isVisible().catch(() => false))
        ) {
          await confirmButton.click();
          return;
        }
        if (rowModelId(await sessionRow()) === targetModelId) {
          return;
        }
        await sleep(120);
      }
    };
    const waitSavedModel = async (modelId: string) => {
      await poll(
        async () => await sessionRow(),
        (row) => rowModelId(row) === modelId,
        `saved session model ${modelId}`,
        20_000,
      );
    };

    await page.evaluate(() => {
      const state = window as unknown as {
        __proofLayout?: { shifts: unknown[] };
        __proofLayoutObserver?: PerformanceObserver;
      };
      if (!state.__proofLayout) {
        state.__proofLayout = { shifts: [] };
        const shifts = state.__proofLayout.shifts;
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const layoutEntry = entry as unknown as {
              value: number;
              hadRecentInput: boolean;
              startTime: number;
              sources?: Array<{
                node?: Node | null;
                previousRect?: DOMRectReadOnly;
                currentRect?: DOMRectReadOnly;
              }>;
            };
            const sources = (layoutEntry.sources ?? []).map((source) => {
              const node = source.node as
                | (Element & { className?: unknown })
                | Text
                | null
                | undefined;
              let nodeLabel: string | null = null;
              if (node) {
                if (node.nodeType === 1) {
                  const element = node as Element & { className?: unknown };
                  const className = typeof element.className === "string" ? element.className : "";
                  nodeLabel = `${element.tagName.toLowerCase()}${
                    className.trim()
                      ? `.${className.trim().split(/\s+/).slice(0, 3).join(".")}`
                      : ""
                  }`;
                } else {
                  nodeLabel = node.nodeName.toLowerCase();
                }
              }
              const rect = (value?: DOMRectReadOnly) =>
                value
                  ? {
                      x: Number(value.x.toFixed(2)),
                      y: Number(value.y.toFixed(2)),
                      width: Number(value.width.toFixed(2)),
                      height: Number(value.height.toFixed(2)),
                    }
                  : null;
              return {
                node: nodeLabel,
                previousRect: rect(source.previousRect),
                currentRect: rect(source.currentRect),
              };
            });
            shifts.push({
              value: layoutEntry.value,
              hadRecentInput: layoutEntry.hadRecentInput,
              startTime: layoutEntry.startTime,
              sources,
            });
          }
        });
        observer.observe({ type: "layout-shift", buffered: true });
        state.__proofLayoutObserver = observer;
      }
    });

    const resetLayoutShifts = async () => {
      await page.evaluate(() => {
        const state = window as unknown as {
          __proofLayout: { shifts: unknown[] };
          __proofMarker?: number;
        };
        state.__proofLayout.shifts = [];
        state.__proofMarker = performance.now();
      });
    };

    const readMetrics = async () =>
      await page.evaluate(() => {
        const state = window as unknown as {
          __proofLayout?: { shifts: Array<Record<string, unknown>> };
        };
        const pickVisible = (root: ParentNode, selector: string): HTMLElement | null => {
          const nodes = Array.from(root.querySelectorAll(selector)) as HTMLElement[];
          return (
            nodes.find((element) => {
              const style = getComputedStyle(element);
              const rect = element.getBoundingClientRect();
              return (
                style.display !== "none" &&
                style.visibility !== "hidden" &&
                rect.width > 0 &&
                rect.height > 0
              );
            }) ?? null
          );
        };
        const rectOf = (element: Element | null) => {
          if (!element) {
            return null;
          }
          const rect = element.getBoundingClientRect();
          return {
            x: Number(rect.x.toFixed(2)),
            y: Number(rect.y.toFixed(2)),
            width: Number(rect.width.toFixed(2)),
            height: Number(rect.height.toFixed(2)),
            right: Number(rect.right.toFixed(2)),
            bottom: Number(rect.bottom.toFixed(2)),
          };
        };
        const pane =
          pickVisible(document, 'openclaw-chat-pane[aria-hidden="false"]') ??
          pickVisible(document, "openclaw-chat-pane.chat-pane-cache__pane--active");
        const trigger =
          pickVisible(document, '[data-chat-model-select="true"]') ??
          (pane ? pickVisible(pane, '[data-chat-model-select="true"]') : null);
        const labelElement = trigger?.querySelector(".chat-controls__inline-select-label") ?? null;
        const cue =
          pickVisible(document, "[data-chat-model-timing-cue]") ??
          (pane ? pickVisible(pane, "[data-chat-model-timing-cue]") : null);
        const attachedCue =
          cue ??
          (pane
            ? (pane.querySelector("[data-chat-model-timing-cue]") as HTMLElement | null)
            : (document.querySelector("[data-chat-model-timing-cue]") as HTMLElement | null));
        const note =
          pickVisible(document, "[data-chat-model-timing-note]") ??
          (pane ? pickVisible(pane, "[data-chat-model-timing-note]") : null);
        const menu =
          pickVisible(document, ".chat-controls__model-menu") ??
          (pane ? pickVisible(pane, ".chat-controls__model-menu") : null);
        const shell = pickVisible(document, ".agent-chat__composer-shell");
        const composer =
          pickVisible(document, ".agent-chat__input") ??
          pickVisible(document, ".agent-chat__composer") ??
          pickVisible(document, ".chat-composer");
        const shifts = state.__proofLayout?.shifts ?? [];
        const total = shifts.reduce(
          (sum, entry) => sum + (typeof entry.value === "number" ? entry.value : 0),
          0,
        );
        const inputExcluded = shifts
          .filter((entry) => entry.hadRecentInput !== true)
          .reduce((sum, entry) => sum + (typeof entry.value === "number" ? entry.value : 0), 0);
        const menuRect = rectOf(menu);
        const clean = (value: string | null | undefined) =>
          value ? value.replace(/\s+/gu, " ").trim() : null;
        return {
          viewport: {
            width: innerWidth,
            height: innerHeight,
            devicePixelRatio: devicePixelRatio,
          },
          document: {
            clientWidth: document.documentElement.clientWidth,
            scrollWidth: document.documentElement.scrollWidth,
            clientHeight: document.documentElement.clientHeight,
            scrollHeight: document.documentElement.scrollHeight,
            horizontalOverflow:
              document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
          },
          boxes: {
            pane: rectOf(pane),
            composer: rectOf(composer),
            trigger: rectOf(trigger),
            label: rectOf(labelElement),
            cue: rectOf(cue),
            menu: menuRect,
            note: rectOf(note),
          },
          menuInsideViewport: menuRect
            ? menuRect.x >= -0.5 &&
              menuRect.right <= innerWidth + 0.5 &&
              menuRect.y >= -0.5 &&
              menuRect.bottom <= innerHeight + 0.5
            : null,
          triggerText: clean(trigger?.textContent),
          triggerAriaLabel: trigger?.getAttribute("aria-label") ?? null,
          triggerAriaBusy: trigger?.getAttribute("aria-busy") ?? null,
          triggerSelectValue: trigger?.getAttribute("data-chat-select-value") ?? null,
          cueText: clean(cue?.textContent),
          cueTitle: cue?.getAttribute("title") ?? null,
          cueKind: cue?.getAttribute("data-chat-model-timing-cue") ?? null,
          cueAttachedKind: attachedCue?.getAttribute("data-chat-model-timing-cue") ?? null,
          cueDisplay: attachedCue ? getComputedStyle(attachedCue).display : null,
          noteText: clean(note?.textContent),
          noteKind: note?.getAttribute("data-chat-model-timing-note") ?? null,
          layoutShiftSupported: PerformanceObserver.supportedEntryTypes.includes("layout-shift"),
          composerShell: shell
            ? {
                mobileComposer: shell.getAttribute("data-mobile-composer"),
                editing: shell.getAttribute("data-composer-editing"),
                resting: shell.getAttribute("data-composer-resting"),
              }
            : null,
          layoutShifts: {
            count: shifts.length,
            totalValue: Number(total.toFixed(6)),
            inputExcludedValue: Number(inputExcluded.toFixed(6)),
            entries: shifts.slice(-50),
          },
        };
      });

    const focusComposer = async () => {
      if (
        (await page.locator('.agent-chat__composer-shell[data-composer-editing="true"]').count()) >
        0
      ) {
        return;
      }
      try {
        await composer.click({ timeout: 4000 });
      } catch {
        await page.evaluate(() => {
          const textarea =
            document.querySelector(".agent-chat__composer-combobox textarea") ??
            document.querySelector("textarea");
          if (textarea) {
            textarea.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
            textarea.focus();
          }
        });
      }
      await sleep(250);
    };

    const screenshot = async (
      name: string,
      clip?: { x: number; y: number; width: number; height: number },
    ) => {
      const filePath = path.join(outputDir, name);
      await page.screenshot({ path: filePath, animations: "disabled", ...(clip ? { clip } : {}) });
      return path.basename(filePath);
    };

    const viewportResults: Array<Record<string, unknown>> = [];
    const screenshots: string[] = [];

    for (const viewport of WIDTHS) {
      console.info(`[proof] capturing width=${viewport.width}...`);
      await page.setViewportSize(viewport);
      await closePicker();
      await settle();
      await focusComposer();
      await triggerLocator().waitFor({ state: "visible", timeout: 10_000 });

      const startingRow = await sessionRow();
      if (rowModelId(startingRow) !== "gpt-5.5") {
        await pickModelOption(MODEL_A);
        await waitSavedModel("gpt-5.5");
        await settle();
        await closePicker();
      }

      await resetLayoutShifts();
      const measuredStart = await page.evaluate(() => performance.now());
      const patchCountBefore = patchResults.length;
      if (label === "after") {
        await page.evaluate(() => {
          const state = window as unknown as {
            __proofPatchHold?: {
              enabled: boolean;
              frames: Array<{ socket: WebSocket; data: string }>;
            };
          };
          state.__proofPatchHold = { enabled: true, frames: [] };
        });
      }
      await pickModelOption(MODEL_B);
      let savingMetrics: Record<string, unknown> | null = null;
      let releasedPatchFrames = 0;
      if (label === "after") {
        const savingCue = page.locator('[data-chat-model-timing-cue="saving"]').first();
        await savingCue.waitFor({ state: "attached", timeout: 15_000 });
        const savingText = ((await savingCue.textContent()) ?? "").trim();
        if (!savingText.includes("Saving")) {
          throw new Error(`Unexpected saving cue text: ${savingText}`);
        }
        const savingCueVisible = await savingCue.isVisible();
        if (viewport.width > 480) {
          await savingCue.waitFor({ state: "visible", timeout: 5_000 });
        } else {
          const savingCueDisplay = await savingCue.evaluate(
            (element) => getComputedStyle(element).display,
          );
          if (savingCueVisible || savingCueDisplay !== "none") {
            throw new Error(
              `Saving cue must stay hidden under 480px: visible=${savingCueVisible} display=${savingCueDisplay}`,
            );
          }
          await page
            .locator('[data-chat-model-select="true"][aria-busy="true"]')
            .first()
            .waitFor({ state: "attached", timeout: 5_000 });
        }
        await settle();
        savingMetrics = {
          ...(await readMetrics()),
          savingCueVisible,
          savingCueText: savingText,
        };
        screenshots.push(await screenshot(`${label}-${viewport.width}-saving.png`));
        const composerBox = await page
          .locator(".agent-chat__composer-shell:visible")
          .first()
          .boundingBox();
        if (composerBox) {
          const pad = 14;
          screenshots.push(
            await screenshot(`${label}-${viewport.width}-saving-composer.png`, {
              x: Math.max(0, composerBox.x - pad),
              y: Math.max(0, composerBox.y - pad),
              width: Math.min(viewport.width, composerBox.width + pad * 2),
              height: Math.min(viewport.height, composerBox.height + pad * 2),
            }),
          );
        }
        releasedPatchFrames = await page.evaluate(() => {
          const state = window as unknown as {
            __proofPatchHold?: {
              enabled: boolean;
              frames: Array<{ socket: WebSocket; data: string }>;
            };
          };
          const hold = state.__proofPatchHold;
          if (!hold) {
            throw new Error("Patch hold state is missing");
          }
          hold.enabled = false;
          const frames = hold.frames.splice(0);
          for (const frame of frames) {
            WebSocket.prototype.send.call(frame.socket, frame.data);
          }
          return frames.length;
        });
        if (releasedPatchFrames === 0) {
          throw new Error("No sessions.patch frame was held for the saving capture");
        }
        await poll(
          () => Promise.resolve(patchResults.length),
          (count) => count > patchCountBefore,
          "sessions.patch response after releasing the held frame",
          20_000,
        );
      }
      await waitSavedModel("gpt-5.6");
      await focusComposer();
      if (label === "after") {
        const cue = page.locator('[data-chat-model-timing-cue="next-turn"]').first();
        await cue.waitFor({ state: "attached", timeout: 15_000 });
        const cueText = (await cue.textContent()) ?? "";
        if (!cueText.includes("Next turn")) {
          throw new Error(`Unexpected cue text: ${cueText}`);
        }
        if (viewport.width > 480) {
          await cue.waitFor({ state: "visible", timeout: 5_000 });
        } else {
          const cueVisible = await cue.isVisible();
          const cueDisplay = await cue.evaluate((element) => getComputedStyle(element).display);
          if (cueVisible || cueDisplay !== "none") {
            throw new Error(
              `Next turn cue must stay hidden under 480px: visible=${cueVisible} display=${cueDisplay}`,
            );
          }
        }
      } else {
        await poll(
          async () => (await triggerLocator().textContent()) ?? "",
          (text) => text.includes(NAME_B),
          `trigger label ${NAME_B}`,
          15_000,
        );
        await sleep(500);
      }
      await settle();

      const closedMetrics = await readMetrics();
      screenshots.push(await screenshot(`${label}-${viewport.width}-running.png`));
      const triggerBox = await triggerLocator().boundingBox();
      if (triggerBox) {
        const pad = 18;
        const x = Math.max(0, triggerBox.x - pad);
        const y = Math.max(0, triggerBox.y - pad);
        const width = Math.min(viewport.width - x, triggerBox.width + pad * 2);
        const height = Math.min(viewport.height - y, triggerBox.height + pad * 2);
        screenshots.push(
          await screenshot(`${label}-${viewport.width}-model-control.png`, {
            x,
            y,
            width,
            height,
          }),
        );
      }

      await openPicker();
      await settle();
      const pickerMetrics = await readMetrics();
      screenshots.push(await screenshot(`${label}-${viewport.width}-picker.png`));
      const menuBox = await menuLocator().boundingBox();
      const triggerBoxOpen = await triggerLocator().boundingBox();
      const boxes = [menuBox, triggerBoxOpen].filter(
        (box): box is NonNullable<typeof box> => box !== null,
      );
      if (boxes.length > 0) {
        const pad = 12;
        const left = Math.max(0, Math.min(...boxes.map((box) => box.x)) - pad);
        const top = Math.max(0, Math.min(...boxes.map((box) => box.y)) - pad);
        const right = Math.min(
          viewport.width,
          Math.max(...boxes.map((box) => box.x + box.width)) + pad,
        );
        const bottom = Math.min(
          viewport.height,
          Math.max(...boxes.map((box) => box.y + box.height)) + pad,
        );
        screenshots.push(
          await screenshot(`${label}-${viewport.width}-picker-menu.png`, {
            x: left,
            y: top,
            width: right - left,
            height: bottom - top,
          }),
        );
      }
      await closePicker();

      const afterRow = await sessionRow();
      const stopVisible =
        (await page
          .getByRole("button", { name: "Stop", exact: true })
          .first()
          .isVisible()
          .catch(() => false)) === true;
      viewportResults.push({
        width: viewport.width,
        height: viewport.height,
        measuredStart,
        saving: savingMetrics,
        releasedPatchFrames,
        closed: closedMetrics,
        pickerOpen: pickerMetrics,
        sessionRowAfterSwitch: summarizeRow(afterRow),
        stopButtonVisibleAfterSwitch: stopVisible,
      });
      console.info(
        `[proof] width=${viewport.width} cue=${JSON.stringify(
          (closedMetrics as { cueText?: string | null }).cueText,
        )} shifts=${JSON.stringify(
          (closedMetrics as { layoutShifts?: { count: number; totalValue: number } }).layoutShifts,
        )} overflow=${JSON.stringify(
          (closedMetrics as { document?: { horizontalOverflow: boolean } }).document
            ?.horizontalOverflow,
        )}`,
      );
    }

    const scriptSrc = await page.locator('script[type="module"][src]').first().getAttribute("src");
    if (!scriptSrc) {
      throw new Error("Served page has no module script");
    }
    const assetResponse = await context.request.get(new URL(scriptSrc, baseUrl).href);
    if (!assetResponse.ok()) {
      throw new Error(`Built asset fetch failed: ${assetResponse.status()} ${scriptSrc}`);
    }
    const servedBody = await assetResponse.body();
    const servedSha256 = createHash("sha256").update(servedBody).digest("hex");
    const distBytes = await fs.readFile(
      path.join(process.cwd(), "dist", "control-ui", scriptSrc.replace(/^\//, "")),
    );
    const distSha256 = createHash("sha256").update(distBytes).digest("hex");

    const traceName = `${label}-browser-trace.zip`;
    await context.tracing.stop({ path: path.join(outputDir, traceName) });

    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: process.cwd() })
      .toString("utf8")
      .trim();
    const results = {
      label,
      commit,
      generatedAt: new Date().toISOString(),
      platform: process.platform,
      node: process.version,
      browser: {
        version: await browser.version(),
        executablePath,
      },
      builtUi: {
        baseUrl,
        entryScript: scriptSrc,
        servedAssetSha256: servedSha256,
        distAssetSha256: distSha256,
        servedMatchesBuiltDist: servedSha256 === distSha256,
        distDir: path.join(process.cwd(), "dist", "control-ui"),
      },
      realGateway: {
        port: instance.port,
        pid: instance.child?.pid ?? null,
        entrypoint: "dist/index.js (built from HEAD)",
      },
      provider: {
        kind: "local OpenAI Responses SSE streaming fixture",
        requests: providerRequests,
        requestPaths: providerRequestPaths,
      },
      session: {
        key: SESSION_KEY,
        created,
        initialRow,
      },
      rpc: {
        sessionsPatchRequests: patchResults,
        chatSendFrames,
      },
      viewports: viewportResults,
      artifacts: {
        trace: traceName,
        screenshots,
      },
    };
    const resultsPath = path.join(outputDir, `${label}-layout-results.json`);
    await fs.writeFile(resultsPath, `${JSON.stringify(results, null, 2)}\n`, "utf8");
    console.info(
      JSON.stringify(
        {
          label,
          commit,
          resultsPath,
          trace: path.join(outputDir, traceName),
          screenshots: screenshots.length,
          servedMatchesBuiltDist: servedSha256 === distSha256,
          realGatewayPid: instance.child?.pid ?? null,
          patchResults,
          widths: viewportResults.map((entry) => {
            const record = entry as {
              width: number;
              closed: {
                document: { horizontalOverflow: boolean };
                cueText: string | null;
                layoutShifts: { count: number; totalValue: number };
              };
            };
            return {
              width: record.width,
              cueText: record.closed.cueText,
              horizontalOverflow: record.closed.document.horizontalOverflow,
              layoutShifts: record.closed.layoutShifts,
            };
          }),
        },
        null,
        2,
      ),
    );
  } catch (error) {
    console.error("[proof] capture failed:", error);
    exitCode = 1;
    if (pageForDiagnostics) {
      try {
        await pageForDiagnostics.screenshot({
          path: path.join(outputDir, "failure.png"),
          animations: "disabled",
        });
        const bodyText = await pageForDiagnostics.locator("body").innerText();
        console.info(`[proof] failure body text: ${bodyText.slice(0, 1600)}`);
      } catch (diagnosticError) {
        console.info(`[proof] failure screenshot error: ${String(diagnosticError)}`);
      }
    }
    if (client) {
      try {
        const rows = (await client.request("sessions.list", { agentId: "main", limit: 50 })) as {
          sessions?: Record<string, unknown>[];
        };
        const row = rows.sessions?.find((entry) => entry.key === SESSION_KEY);
        console.info(`[proof] failure session row: ${JSON.stringify(summarizeRow(row))}`);
      } catch (rowError) {
        console.info(`[proof] failure session row error: ${String(rowError)}`);
      }
    }
    if (instance) {
      console.info(`[proof] gateway logs tail: ${instance.logs().slice(-3000)}`);
    }
  } finally {
    try {
      await context?.tracing.stop().catch(() => {});
    } catch {
      // Ignore trace stop errors after a failed run.
    }
    try {
      await context?.close();
    } catch {
      // Ignore context close errors.
    }
    try {
      await browser?.close();
    } catch {
      // Ignore browser close errors.
    }
    try {
      await client?.stopAndWait?.({ timeoutMs: 2_000 });
    } catch {
      // Ignore client close errors.
    }
    try {
      await instance?.cleanup();
    } catch {
      // Ignore gateway cleanup errors.
    }
    try {
      for (const response of heldResponses) {
        response.destroy();
      }
      reservedProvider.listener.closeAllConnections();
      await reservedProvider.releaseListener();
      reservedProvider.claim.release();
    } catch {
      // Ignore provider cleanup errors.
    }
  }
  process.exit(exitCode);
}

await main();
