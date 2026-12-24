# Visual proof for openclaw/openclaw#231234

Evidence captured on 2026-12-24 for the pending model-switch cue in the Control UI:

- `before/`: Control UI built from parent `1479addf289c1aed7efd0449430328652a63bee3` and served by a real isolated Gateway (`createOpenClawTestInstance` with built `dist/index.js`, plus a local OpenAI Responses SSE fixture that holds one reply open). The session model is switched from GPT-5.5 to GPT-5.6 while the reply is active. The trigger shows only `GPT-5.6`, and the reopened picker has no timing note. The base UI build was served through `gateway.controlUi.root` because the unchanged runtime bundle was built from head and only `ui/` differs.
- `after/`: the same scenario with the Control UI built from head `3c6a00a64219f85c5af13bb7afe62d57506b415e` (bundled root). While the `sessions.patch` frame is held open, the trigger reports `aria-busy="true"` and shows `Saving…` at 820 and 1280 px. Under 480 px, the trigger cue is hidden by design to keep the composer compact; the busy indicator stays visible and the status region announces `Saving…: Saving the model choice…`. After the held patch is released and succeeds, the trigger shows `Next turn` at 820 and 1280 px (hidden under 480 px), and the opened picker shows `This reply is using GPT-5.5. Applies from the next turn.` at 400, 820 and 1280 px.

Each folder contains:

- `*-layout-results.json`: PerformanceObserver `layout-shift` results (0 entries and value 0 at every width), element boxes, horizontal overflow, trigger/cue text and ARIA labels, `sessions.patch` RPC frames, and the active session row before and after the switch.
- `*-browser-trace.zip`: Playwright trace with screenshots and DOM snapshots.
- PNG screenshots: `*-saving.png`, `*-saving-composer.png`, `*-running.png`, `*-model-control.png`, `*-picker.png`, `*-picker-menu.png` for each of 400, 820 and 1280 px.

The real Gateway row after the switch reports `model: "gpt-5.6"`, `modelProvider: "proof"`, `modelOverrideSource: "user"`, `hasActiveRun: true`, `activeModel: "gpt-5.5"`, `activeModelProvider: "proof"`. The held `sessions.patch` request succeeds after release, the provider stream stays open (`POST /v1/responses`), and the Stop button stays visible. `after/after-layout-results.json` records one held and released `sessions.patch` frame per width, zero layout shifts at every captured state, and no horizontal overflow.

`capture-model-switch-cue-proof.mts` is the capture script. Run it from the repository root:

```bash
node --import ./scripts/tsx.mjs proof/231234/capture-model-switch-cue-proof.mts --label after --output-dir proof/231234/after
```

Browser: Playwright Chromium 160.0.8195.19 headless on Windows 11 (`win32`), Node v24.24.0, DPR 1, dark color scheme, reduced motion, service workers blocked.
