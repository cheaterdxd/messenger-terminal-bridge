# Implementation status and remaining roadmap

[Home](../README.md) · [Architecture](architecture.md) · [Maintainer checklist](maintainers.md)

MIT licensing is in place. Checked items exist in source; platform execution and publication are tracked separately. This is not a guarantee that every Messenger rollout/locale works.

## Implemented

- [x] Chrome DOM adapter, Windows/Linux native-host registration and OS-local framing.
- [x] Independent daemon owns connection, cache, routes and subscriber fan-out.
- [x] Terminal is an authenticated HTTP client; closing it leaves observation running.
- [x] API v1 on IPv4 loopback, Bearer tokens, independent capabilities, token revocation, Origin/Host rejection.
- [x] Initial-cache/live SSE with subscriber/queue bounds; no fictitious durable replay.
- [x] Immutable pending sends, owner-only single-use approval, expiry and unknown-on-timeout/disconnect; no command replay.
- [x] Unique connection/tab routing; requester tab overrides stripped and ambiguous sends rejected.
- [x] Node/Bun SDK with typed source, bundled ESM/declarations and SSE iteration.
- [x] Official-SDK stdio MCP adapter, read-only by default, scoped token input, no approval tool.
- [x] Windows/Linux x64 standalone main/native build targets, per-user binary host installer, checksums, runtime/dependency notice inventory and compiled smoke script.
- [x] Integration/API/MCP/distribution docs, MIT policy, issue/PR templates and security reporting instructions.
- [x] Private vulnerability reporting enabled and verified by GitHub API.
- [x] Main protection enabled and verified: PR + strict Windows/Linux checks, conversations resolved, admin enforcement, no force-push/deletion. Zero peer approvals supports solo maintenance.

## Validation and publication

- [x] Synthetic tests for DOM/editor, identity, frames, API auth/scopes, routing/approval, SDK subscribers, MCP stdio and terminal/native lifecycle.
- [ ] Verify the new hosted Windows **and** Linux CI builds/smokes after pushing a feature branch/PR. A local Windows test is not proof of Linux execution.
- [ ] Manually test the migrated daemon/client against real Messenger on supported locales/platforms, with consent and sanitized reports.
- [ ] Review bundled third-party/runtime notices before publishing distributions.
- [ ] Publish reviewed GitHub release artifacts (not performed by CI automatically).
- [ ] Decide whether to publish the SDK to npm or the extension to a browser store. Local build metadata is not a published package.

## Later improvements

- OS service/autostart integration, signing and platform-specific package installers (MSI/deb/rpm).
- ARM/macOS targets after testing; no advertised support today.
- Durable encrypted history/replay/idempotency only after explicit retention and threat-model design.
- Broader sanitized locale/DOM-rollout fixtures and background-throttling diagnostics.
- Optional authenticated browser frontend only after a separate origin/CORS/CSRF review.

## Non-goals

Private Facebook API access, cookie export, session harvesting, stealth/spam/mass unsolicited messaging, full-history/all-inbox promises when content is not rendered, and verified delivery/read receipts from DOM observations.
