# Maintainer checklist

[Home](../README.md) · [Contributing](../CONTRIBUTING.md) · [Security](../SECURITY.md)

## Licensing

- [x] MIT license, attribution and SPDX metadata in place.
- [x] Contribution/PR policies accept MIT submissions without copyright assignment.
- [ ] Review third-party assets/dependency/runtime licenses before redistributing bundled executables.
- [ ] Preserve required notices in published packages/binaries; source MIT does not relicense dependencies.

The project and generated SDK remain `private: true` to prevent accidental npm publication. That is separate from MIT licensing.

## GitHub settings

Configured and verified through authenticated REST calls:

- [x] Private vulnerability reporting enabled.
- [x] Main requires pull requests and strict `Tests (ubuntu-latest)` / `Tests (windows-latest)` checks.
- [x] Resolve review conversations; block force-push/deletion; enforce on admins.
- [x] Peer approvals set to zero for a solo maintainer. Increase deliberately when another reviewer is available.

`bun run configure-github` uses a supplied GH_TOKEN/GITHUB_TOKEN or an existing non-interactive Git credential, checks admin access, verifies private reporting and preserves pre-existing protection rather than overwriting restrictions. It does not print credentials or publish code. Fine-grained token support/permissions and repository plan can affect API availability.

- [ ] Push local work on a feature branch and open a PR so the new required workflow can run. Do not try a direct main push after enabling protection.
- [ ] Review hosted checks before merging. Existing local results cannot satisfy GitHub checks.
- [ ] Review collaborator/admin access, visibility/topics and private reporting availability periodically.

## CI/build

GitHub-hosted Windows/Linux, pinned action commits, `contents: read`, non-persisted checkout credentials, fixed Bun and frozen lockfile. Pull requests do not receive real accounts or production secrets. Tests use synthetic data, isolated endpoints/config and scoped tokens. The host-platform distribution is built and smoke-tested with isolated state; artifacts are build outputs, not automatically published releases.

- [ ] Verify both hosted Windows and Linux runs after pushing. Cross-compilation is not platform execution testing.
- [ ] Review dependency/action updates; keep `.bun-version`, lockfile and pins current.
- [ ] Avoid privileged fork checkout (`pull_request_target`), self-hosted public-PR runners or publishing tokens in test jobs.
- [ ] Review capability changes, owner approval paths, tab routing, SSE bounds and native socket trust assumptions.

Official references: [Workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax), [secure use](https://docs.github.com/en/actions/reference/security/secure-use), [setup-bun](https://github.com/oven-sh/setup-bun).

## Before a release

- [ ] Verify source installation, binary installation/upgrade/unregister and private config on Windows/Linux.
- [ ] Manually validate real Messenger locales/DOM: incoming/outgoing attribution, drafts, first/consecutive background sends, reconnects and ambiguous tabs. No private data in fixtures/reports.
- [ ] Confirm closing all clients does not stop daemon observation; verify scoped SDK/MCP clients cannot approve sends or mint tokens.
- [ ] Review bundle/runtime notices, checksums and distribution docs. Decide whether/how to sign artifacts.
- [ ] Test Node SDK outside Bun and MCP stdio in a supported client with a read-only credential.
- [ ] Publish only reviewed artifacts and truthful release notes; don't claim persistent replay, exactly-once sends, OS autostart services, browser-store/npm publication or verified delivery when absent.
- [ ] Review retention: cache/requests in RAM, owner/scoped credentials on disk, downstream logs/providers may retain private chat.

No source commit, remote push, npm/browser-store publication or public release is automatically performed by the current setup/build scripts.
