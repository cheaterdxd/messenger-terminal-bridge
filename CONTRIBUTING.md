# Contributing

Thanks for helping improve Messenger Terminal Bridge. Start with the [architecture](docs/architecture.md), [roadmap](docs/roadmap.md), and [community guidelines](CODE_OF_CONDUCT.md).

## License for contributions

By submitting a contribution for inclusion in this project, you agree that it may be distributed under the project's [MIT License](LICENSE). Submit only work you have the right to contribute, preserve existing copyright/license notices, and identify any third-party code and its license. No separate contributor license agreement or copyright assignment is required by this guide.

## Development setup

Windows or Linux, Google Chrome for manual tests, and Bun. `.bun-version` records the version used by CI.

```sh
git clone https://github.com/cheaterdxd/messenger-terminal-bridge.git
cd messenger-terminal-bridge
bun install --frozen-lockfile
bun run check
```

Automated tests do not require a Facebook login, Chrome account, real messages or host registration. Never introduce a requirement for those into CI.

To test the actual application, follow [installation](README.md#install): start the daemon before chat. Closing chat must not stop observation. Scoped clients must never gain owner approval/token-management rights. The installer writes outside the repository and can modify the current user's Chrome host registration; run it deliberately, never as an implicit test/setup hook.

## Before making a change

- Open an issue before a major feature, dependency, new permission, API or architecture change.
- Preserve the implemented API v1/SDK/MCP contracts, update docs and add tests for behavior changes. Distinguish source/CI build artifacts from packages/releases actually published.
- Reproduce bugs with synthetic DOM or mocked transports when possible.
- Keep changes focused; do not mix formatting sweeps with a DOM or transport fix.

## Coding and test expectations

- The extension uses plain browser JavaScript without an extension bundler; host/client code uses Bun TypeScript. Distribution builds bundle/compile the binaries and Node SDK.
- Prefer semantic attributes/accessibility envelopes over generated CSS classes.
- Preserve distinct messages with identical text. DOM ID upgrades are not necessarily new messages.
- Preserve drafts and the single-insertion/single-click policy. No automatic retries of uncertain sends.
- Validate payloads at trust boundaries and preserve streaming UTF-8/framing limits.
- Test API authentication, capabilities, token revocation, unique tab routing, single-use approvals and no send replay on reconnect. MCP must never expose approval or automatically load owner credentials.
- Binaries must pass the isolated `bun scripts/smoke-build.ts` check after `bun run build`. The Node SDK must work outside Bun. `bun run typecheck` strictly checks source, scripts, tests, fixtures and examples; binary builds run it before clearing old outputs. SDK declaration emission also uses strict checking, not `--noCheck`.
- Keep native-host stdout reserved for Native Messaging; example stdout is JSONL and diagnostics belong on stderr.
- Keep terminal output safe against control sequences and retain a non-TTY/plain path.
- Make platform paths testable and avoid touching actual config/registry in automated tests.
- Add/update tests for the change and run `bun run check`. Do not add a passing mock that omits the behavior being fixed.
- Commit `bun.lock` with dependency changes; use `bun install --frozen-lockfile` to verify reproducibility.

## Manual DOM testing

1. Use an account/conversation you are authorized to test, preferably with a consenting test participant.
2. Reload the extension and Messenger after content-script changes; restart the CLI after CLI changes.
3. Verify incoming/outgoing sender detection, preserved drafts, successful/unknown outcomes and no duplicate rendering.
4. Test successive sends with the browser in the background and first-focus editor initialization.
5. Use `trace on` for diagnostics, then disable it. Trace avoids payload text, but normal transcript output still includes private chat.
6. Stop before retrying an uncertain send; inspect the actual Messenger conversation.

## Sanitized fixtures and bug reports

Do not commit real messages, participant names, IDs, screenshots of private chat, cookies, tokens, HAR exports, browser profiles or local config. Replace them with synthetic values while preserving the relevant markup/attributes and lifecycle. IDs/hashes can still correlate activity, so review traces before posting them.

Use the bug-report template and include OS, Chrome/Bun versions, locale, minimal reproduction and expected/actual behavior. For vulnerabilities use [SECURITY.md](SECURITY.md), not a public issue with exploit details.

## Pull-request checklist

- Explain the problem and link the related issue if one exists.
- Describe the actual reproduction and what was tested; don't claim a real-browser test when only fixtures were used.
- Add regression tests and update affected integration/protocol docs.
- Call out changes to permissions, network access, state storage, consent or transport compatibility.
- Run `bun install --frozen-lockfile`, `bun run check`, the local Chromium gate and the compiled host smoke. See [engineering review and release gates](docs/reviews/engineering-review.md).
- Ensure no private data or machine-specific paths are staged.

See the [maintainer checklist](docs/maintainers.md) for release/repository settings. No release automation or publishing rights are implied by opening a PR.
