# Product ideas: stability and everyday usability

Status: analysis/proposal only. No implementation is approved by this document.

## Context and evidence

Target user assumed for this analysis: an individual developer using Messenger through the terminal on their own trusted workstation, sometimes connecting another local tool. This is an explicit working assumption, not validated market segmentation.

Goal: make reading and sending predictable enough that the user does not need to repeatedly switch back to Messenger to diagnose the bridge.

Evidence comes from the current source and the maintainer's reported usage, not external interviews or product analytics:

- Background focus/timer behavior caused false editor-readiness failures.
- A real SSE idle-timeout regression escaped short tests and disrupted the interface.
- Messenger temporarily changes message IDs; treating raw IDs as identity printed the same message twice.
- Sender/status markup was misread until semantic accessibility labels were inspected.
- Old content scripts continued running after source updates, making diagnosis confusing.
- Unstable sidebar row counts produced repeated status messages despite staying in the same conversation.
- Pinning the terminal input was positively received.
- The architecture already has a daemon, API, SDK and MCP adapter. Adding another integration layer is not necessary to address these reported problems.

Source references: [architecture](../architecture.md), [roadmap](../roadmap.md), [current CLI doctor](../../src/cli.ts), [API state types](../../src/api-types.ts), [extension manifest](../../extension/manifest.json).

Important distinction: passing synthetic tests is useful regression evidence, not proof of real-Messenger reliability across background states, browser versions and locales. No new real-account test, market research or hosted-CI verification was performed for this analysis.

## Three perspectives: 15 candidate ideas

### Product manager perspective

| ID | Idea | User value |
| --- | --- | --- |
| P1 | A stabilization milestone before expanding features | Restore trust after regressions; treat reliability as a release criterion rather than an incidental bug fix. |
| P2 | A first-success onboarding path | Help a new user reach one verified read and one intentionally confirmed send without interpreting internal components. |
| P3 | Privacy-safe issue report preparation | Capture component versions, readiness/error codes and reproduction metadata locally, with a preview before sharing. |
| P4 | A supported-workflow matrix | Clearly distinguish supported OS/locale/browser states and loaded-conversation limits from untested behavior. |
| P5 | A coherent vocabulary for send outcomes | Eliminate the impression that unknown means failed or that DOM confirmation means server delivery. |

### Product designer perspective

| ID | Idea | User value |
| --- | --- | --- |
| D1 | A compact, actionable connection/readiness strip | Explain which layer is ready, stale or disconnected without making users interpret trace logs. |
| D2 | One persistent status entry per send intention | Keep progress and outcome attached to the message instead of scattering confirmations/notices through the transcript. |
| D3 | Keyboard conversation search/selection | Avoid copying opaque thread IDs; preserve explicit choice when names are ambiguous. |
| D4 | Quiet background updates and a clear unread boundary | Keep input stable, show new-message counts, and distinguish initial history from actual arrivals after reconnect. |
| D5 | Guided recovery for common failure states | Recommend the relevant action—reload page, reload extension, restart daemon—rather than a generic retry. |

### Software engineer perspective

| ID | Idea | User value |
| --- | --- | --- |
| E1 | Build identity and compatibility handshake | Identify the actual content script, worker, host and daemon builds running, not merely the checkout on disk. |
| E2 | Long-running background/lifecycle regression scenarios | Catch timeout, throttling, repeated-send and reconnect failures that brief mocks/smoke tests miss. |
| E3 | Per-layer health and freshness signals | Separate daemon reachable, native host connected, page observed, selected conversation and editor availability. |
| E4 | An idempotent startup/recovery lifecycle | Reuse a compatible daemon; make stop/restart sequencing predictable without touching unrelated processes. |
| E5 | A minimal, privacy-reviewed send-intention journal | Potentially preserve uncertainty across restart, without storing full chat history or replaying sends. Higher storage/security cost; defer initially. |

These are alternatives and combinations, not fifteen tasks to implement. The ranked ideas below combine overlapping candidates into five coherent outcomes.

## Prioritized top five

Impact and effort are qualitative estimates, not measured delivery forecasts. P0 means the next stabilization cycle, not an emergency severity label.

### 1. Know which version is actually running — P0

Combines D1, E1 and E3.

**Description:** expose a read-only component identity/readiness view, including loaded extension/content-script build, native host, daemon, last page observation and selected conversation.

**Why selected:** repeated errors came from stale content scripts and confusing partial connectivity. The existing `doctor` checks manifest presence and daemon reachability, while API `connected` indicates native socket presence. Neither establishes that the current page loaded the intended code or can edit the intended conversation. The extension manifest is currently version 0.1.0 while CLI reports 0.2.0; independent version numbers are not inherently an incompatibility, but there is no shared runtime build/compatibility report.

Example, not a committed UI design:

```text
Daemon reachable   Native connected   Page observed 2s ago
Conversation: Example contact
Content build: abc123   Expected: def456
Action: reload this Messenger tab to load the new content script
```

Do not call a page ready solely because it has a socket, or promise a successful send from a readiness indicator. A different application build is not automatically a protocol incompatibility; only incompatible capabilities/protocol versions should block an operation.

**Assumptions:** stale/mixed runtime components account for enough support friction to justify the extra metadata; the page can report identity without private contents.

**Cheapest validation:** a synthetic old-content/new-daemon scenario plus a task with the current user: identify the stale component without using trace or asking the maintainer.

**Success signal:** the user can identify which component needs refresh and complete the correct action; no unnecessary daemon restart or draft loss.

**Relative effort:** medium. Build metadata, handshake and clear error/readiness semantics matter more than visual decoration.

### 2. A reliability gate based on real lifecycle scenarios — P0

Combines P1, P4 and E2.

**Description:** require reproducible end-to-end lifecycle scenarios and a longer local soak before treating an update as an improvement.

**Why selected:** the prior suite was green while actual use still failed. A new feature list cannot compensate for recurring false failures, duplicate output or event-stream resets.

Scenarios should include:

- Foreground/background/minimized browser, timer throttling and first-focus initialization.
- Idle longer than the heartbeat/HTTP timeout boundaries; repeated idle/active cycles.
- Several consecutive sends; two intentionally identical messages remain two messages.
- Temporary → final ID changes do not duplicate a single message.
- Existing draft remains untouched, including a draft changed during preparation.
- Terminal close/reopen, native-host disconnect, daemon restart and SSE resubscribe.
- Unique versus ambiguous tabs, and tab closure while a request is in flight.
- Vietnamese/English semantic sender labels and an unsupported-markup fallback.

Automate clicks against a synthetic local fixture in CI. Use only a small, consenting, explicitly approved real-Messenger test for manual validation; no unattended mass test sends to real contacts.

**Assumptions:** the most damaging failures are lifecycle gaps rather than a fundamental inability to control the editor; fixture behavior can be improved using sanitized observations.

**Cheapest validation:** extend existing regressions into a timed synthetic scenario and a 30–60 minute local observation session. Record outcomes locally, not chat contents in hosted logs.

**Success signal:** no unexpected stream reset, false readiness timeout, duplicate rendering, unintended click or overwritten draft in the defined scenarios. Report the tested conditions; do not generalize one passing run into universal reliability.

**Relative effort:** medium–large, but high leverage across every client.

### 3. One visible send intention, one understandable outcome — P1

Combines P5 and D2.

**Description:** attach progress and results to a stable outgoing entry instead of mixing multiple free-standing notices into the transcript.

**Why selected:** a message could appear successfully in Messenger while the terminal reported an uncertain result; duplicate lines and separate confirmation logs made it hard to distinguish another observation from another send.

Illustrative states:

```text
You: synthetic message
  Waiting for your approval
  Preparing text
  Send clicked — checking the page
  Observed in Messenger DOM
```

Uncertain outcome:

```text
You: synthetic message
  Result not verified. Inspect this conversation before sending again.
  [Inspect conversation]   not [Automatically retry]
```

Use existing request/message identity where available. A reconnect should update the entry, not create another intention. Never rename DOM confirmation to delivered/read. Do not hide a failure simply because the content later matches an old message.

**Assumptions:** users need fewer, better-associated status messages more than verbose logs; browser progress can be exposed without reintroducing incompatible event schemas.

**Cheapest validation:** show mock transcripts for success, delayed confirmation, ambiguous author and disconnect after click; ask the user what happened and what they would do next.

**Success signal:** the user distinguishes one intention from duplicate observations, recognizes uncertainty and does not resend just because the UI sounded like failure.

**Relative effort:** medium; keep human consent and approval separation unchanged.

### 4. One entrypoint with guided, safe recovery — P1

Combines P2, D5 and E4.

**Description:** offer one normal chat-start flow that checks/reuses the daemon and explains recovery, rather than making users manually coordinate installation, process state and reloads each time.

**Why selected:** moving to a daemon introduced more component/lifecycle knowledge into ordinary usage. A reliable bridge should make the common workflow simpler even if its internals became more sophisticated.

Expected behavior:

- Reuse a compatible healthy daemon; start one if absent and authorized.
- Diagnose stale discovery/port conflicts, without killing an unrelated process.
- Explain the exact reload action when the browser component is stale.
- Warn before restarting around pending/dispatched sends; never replay them.
- Keep advanced foreground/status/token commands available for developers.

This is not a proposal for silent automatic upgrades, boot services, browser-debugger permissions or forced tab activation.

**Assumptions:** coordination overhead is a recurring problem, not just a one-time setup cost; checks can be read-only until the user approves a lifecycle action.

**Cheapest validation:** a few scripted states (fresh start, healthy running daemon, stale endpoint, old page, pending send), then observe whether the current user can recover without memorizing command sequences.

**Success signal:** one normal entrypoint reaches chat; failures recommend the relevant action, preserve drafts and do not create extra daemon processes or sends.

**Relative effort:** medium. Depends on the identity/health model in idea 1.

### 5. Find a conversation without copying its ID — P2

Combines D3 with explicit target clarity from D1.

**Description:** add keyboard search over cached/rendered conversations with explicit selection and a pinned destination.

**Why selected:** `list` plus `open <opaque-id>` is useful for debugging but creates unnecessary effort in daily chat. This is a relatively contained UX improvement once the reliability issues are under control.

Illustrative interaction:

```text
/open exam
  > Example contact A    available in browser
    Example contact B    cached; not currently available
```

Handle Vietnamese accents sensibly for search, but retain the canonical thread ID. Identical names require an explicit choice. Never silently pick the first fuzzy match or claim unloaded conversations/history are available.

**Assumptions:** the user switches conversations frequently and finds ID copying inconvenient; keyboard selection fits their terminal workflow.

**Cheapest validation:** compare the current list/open flow with a throwaway selection mock using synthetic duplicate/accented names. Test choosing the correct destination, not just speed.

**Success signal:** less manual copying without wrong-recipient selections; selected destination stays visible during compose and approval.

**Relative effort:** small–medium, after P0 reliability work.

## Suggested sequence and non-goals for the next cycle

1. Start with runtime identity/health and the lifecycle reliability gate (ideas 1 and 2).
2. Improve send-status presentation once the underlying states are trustworthy (idea 3).
3. Simplify startup/recovery using that same health model (idea 4).
4. Validate demand for conversation search before implementing it (idea 5).

Do not launch all five in parallel. Preserve the current architecture rather than rewriting it again to pursue these ideas.

Defer automatic replies, unattended retry, broad AI automation, full-history/RAG storage, new dashboard layers and new platform adapters. They expand risk/scope before the main read/compose/send path is predictable. A send-intention journal may be valuable later, but requires an explicit privacy/retention/restart design rather than casually persisting chat text.

## What this analysis does not establish

- Demand from other developers or a broader market segment.
- A measured conversion/retention uplift or delivery-time estimate.
- Passing hosted CI, current production readiness or universal Messenger compatibility.
- Approval to implement, change permissions, add storage or forward private data externally.

The recommendation is to approve one narrow stabilization scope next, with a concrete scenario list and acceptance criteria before code changes.
