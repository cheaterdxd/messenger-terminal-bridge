# Review / Compaction Checkpoint

## Current task

User requested continued development, comprehensive review and concrete engineering standards, then asked to continue and remember compaction. This file saves resumable state; no active Pi compaction API is available to the agent. User may invoke `/compact`.

## Scope and safety

- Repo branch: `feat/daemon-api-sdk-mcp`; existing stabilization changes are still uncommitted. Preserve them.
- No commit, push, merge, release or production native-host installation authorized/performed in this review.
- No real account data, cookie/private API access, automated real-contact sends or uncertain send retries.
- Review report and next priorities: `docs/reviews/engineering-review.md`.

## Implemented this review

- Whole-project TypeScript strict config (including scripts/tests/examples/browser fixture TS); `typecheck` and `check` commands; build typechecks before deleting old dist and emits SDK declarations without `--noCheck`. CI gets an explicit typecheck step.
- Fixed revocation during async body upload; SSE closes even when revocation persistence fails. HTTP 500 still means NOT durably revoked; docs explain possible reappearance after restart.
- Atomic same-directory JSON staging/rename with private modes, not fsync guarantee.
- SDK caller cancellation retains 10s request deadline without requiring `AbortSignal.any`; parser errors omit payload.
- Native malformed JSON omits payload and closes socket/stdin.
- Selected-conversation health no longer borrows another editor or hides multiple matching tabs.
- DOM click exceptions become unknown from immediately before attempted click, even if side effects precede the exception. Never retry.
- CONTRIBUTING, README EN/VI, API/runtime-health docs updated; engineering report sets release gates and ordered backlog.

## Final validation (local Windows, 2026-12-04)

All final source changes were validated after the click-boundary and SDK deadline changes:

- `bun run check`: **106 passed, 0 failed**, across 15 files; strict `tsc --noEmit` passed; 368 assertions.
- `bun run test:soak -- --seconds 60`: **1 Chromium fixture test passed** in about 82 seconds total. Synthetic run: requested soak 60s, 48 expected / 48 observed clicks, 49 logical messages (including one incoming fixture message), 0 unexpected stream endings. Reports are metadata-only and ignored by Git. Simulated timer delay was 600ms; this is not actual Chrome background freezing.
- `bun run build:all`: standalone Windows and Linux x64 outputs, extension bundles, and SDK built. Both BUILD.json files match generated identity `0.2.0 / 14a3bee342e74123 / protocol 1`.
- `bun scripts/smoke-build.ts`: **PASS on Windows** for compiled lifecycle, native framing, chat, MCP stdio and Node SDK subscriptions; isolated synthetic state only.
- `git diff --check`: passed. Git printed expected CRLF-to-LF normalization warnings only.
- `bun audit` during this review: no known advisories reported for 126 packages at that time; not a security certification.

Hosted CI, real Messenger/extension installation, actual background freezing, Linux runtime execution, signing/provenance and 30–60 minute soak remain unverified. No commit, push, merge, release or production install occurred. The existing worktree remains uncommitted.

## Remaining release blockers and next priorities

See `docs/reviews/engineering-review.md`: token revocation persistence transaction semantics; hosted Windows/Linux checks and authorized manual real-account validation; end-to-end backpressure/resource budgets; subsequent small daemon module extraction; contract validation and extension-JS coverage; terminal accessibility/IME/paste testing; release provenance/signing. Do not expand feature scope or publish without explicit request.
