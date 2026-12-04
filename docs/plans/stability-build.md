# Stabilization implementation checkpoint

Scope approved from the product analysis: ideas 1 and 2 only. Do not implement message timelines, automatic startup/recovery, conversation search, automatic sends or new storage.

## Outcome 1: runtime identity and useful health

- Deterministic build metadata shared by content script, worker, native host and daemon. Source launch/build regenerates metadata; a running component retains its loaded identity.
- Read-only health reports distinguish API reachability, native connection, worker identity, page observation, editor observation and freshness. No message bodies, names, tokens or disk paths in health events.
- Unknown legacy metadata stays unknown, not falsely incompatible. Different builds are warnings. Only an explicitly unsupported wire protocol can reject mutating commands; existing DOM checks still decide whether an action is safe.
- `doctor` and chat `health` show observed/expected IDs and the relevant reload/restart action. They do not automatically reload tabs, activate windows, restart processes or send anything.
- TUI keeps its current layout and pinned input. Replace the decorative separator with one quiet health line and use the status row for actionable warnings; confirmation retains precedence. Reuse terminal blue/cyan/red/dim colours and its existing monospace font. No animation or extra rows.

## Outcome 2: lifecycle reliability gate

- Keep the existing 17-second real SSE idle test and background timer/paragraph regressions.
- Add real Chromium tests against a local synthetic Messenger-shaped page, without account login, remote Facebook requests or production native registration.
- Exercise consecutive sends, identical intended messages, temporary/final ID changes, draft preservation, simulated timer throttling, stale identity, disconnect/reconnect and initial-cache rehydration.
- Add a bounded soak mode and metadata-only reports. Clearly separate simulated background delays, headless browser results, compiled Windows checks and untested real-account/Linux behavior.
- CI can run the bounded browser suite; longer runs remain explicit. Never send unattended test traffic to real contacts.

## Acceptance and execution

1. Tests must show stale/unknown/compatible/incompatible identities without confusing a healthy socket with a loaded page.
2. Health updates must not overwrite draft/cursor or flood transcript logs.
3. No new retry, send bypass, permission, remote listener or private-data persistence.
4. Run unit/integration/browser tests, compile both targets, and run the host binary smoke check. Report which checks actually executed.
5. Do not commit/push unless requested.

## Execution result (local Windows, 2026-12-04)

Implemented both scoped outcomes. Runtime build `3d613b43a6586e74` reports schema-1 health through API/SSE/SDK, chat and doctor. Browser testing exposed an additional SDK lifecycle failure: fetch abort alone could leave an SSE body read pending. The SDK now explicitly cancels the reader; a transport-ignores-abort regression test and compiled Node smoke cover it.

Executed:

- `bun run test`: **98 pass, 0 fail** (14 files).
- `bun run test:browser`: **1 pass**, about 21 seconds, including the real 17-second idle interval.
- `bun run test:soak -- --seconds 60`: **1 pass**, about 81 seconds total, **48 expected / 48 observed synthetic clicks**, 49 logical messages including one incoming fixture row, zero unexpected stream endings. One separate intention failed safely because a different draft was present. Report preserved locally in ignored `soak-results.local.log`; bounded-run report is `test-results/browser/report.json`.
- `bun run build:all`: Windows/Linux x64 binaries and Node SDK built; `BUILD.json` accompanies each artifact directory.
- `bun scripts/smoke-build.ts`: **PASS** on Windows, including actual compiled native-host identity, detached lifecycle, MCP stdio and two Node SDK subscription cancellations.
- Workflow adds the bounded browser gate without changing permissions, protected check names, triggers or pinned actions. Hosted execution has not been verified.

Not executed: real-account Messenger automation, real Chrome extension installation tests, actual background freeze, a 30–60 minute soak, or Linux binary execution. No commits, pushes, installs into production state or releases were performed. Existing analysis remains under `docs/ideas/`; implementation guidance is in `docs/runtime-health.md`.

This file is a resumption checkpoint, not a claim that the Pi session was compacted. The agent has no active-session compaction tool; `/compact` is a user-side harness command.
