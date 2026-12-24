# Visual proof for openclaw/openclaw#231234

Evidence captured on 2026-12-24 for the next-turn model cue in the Control UI:

- `before/`: Control UI built from parent `1479addf289c1aed7efd0449430328652a63bee3` and served by a real isolated Gateway (`createOpenClawTestInstance` with built `dist/index.js`, plus a local OpenAI Responses SSE fixture that holds one reply open). The session model is switched from GPT-5.5 to GPT-5.6 while the reply is active. The trigger shows only `GPT-5.6`, and the reopened picker has no timing note. The base UI build was served through `gateway.controlUi.root` because the unchanged runtime bundle was built from head and only `ui/` differs.
- `after/`: the same scenario with the Control UI built from head `1e4212803fc0d5930885497167df991ab80afe23` (bundled root). The trigger shows `Next turn` and the picker shows `This reply is using GPT-5.5. Applies from the next turn.` at 400, 820 and 1280 px.

Each folder contains:

- `*-layout-results.json`: PerformanceObserver `layout-shift` results (0 entries and value 0 at every width), element boxes, horizontal overflow, trigger/cue text and ARIA labels, `sessions.patch` RPC frames, and the active session row before and after the switch.
- `*-browser-trace.zip`: Playwright trace with screenshots and DOM snapshots.
- PNG screenshots: `*-running.png`, `*-model-control.png`, `*-picker.png`, `*-picker-menu.png` for each of 400, 820 and 1280 px.

The real Gateway row after the switch reports `model: "gpt-5.6"`, `modelProvider: "proof"`, `modelOverrideSource: "user"`, `hasActiveRun: true`, `activeModel: "gpt-5.5"`, `activeModelProvider: "proof"`, and the provider stream stays open (`POST /v1/responses`).

`capture-model-switch-cue-proof.mts` is the capture script used from the repository root. Browser: Playwright Chromium 160.0.8195.19 headless on Windows 11 (`win32`), Node v24.24.0, DPR 1, dark color scheme, reduced motion, service workers blocked.
