# Security policy

## Scope and support

This is an experimental trusted-local DOM bridge, not an official Messenger API. There are no designated stable/LTS release branches yet. Report issues against the current main branch and include the tested revision.

Security-relevant areas include native-host origin checks, page-sender validation, frame limits, local endpoint access, terminal escape injection, unintended sends, draft destruction and disclosure of private chat data.

## Report privately

If the repository has GitHub private vulnerability reporting enabled, use:

https://github.com/cheaterdxd/messenger-terminal-bridge/security/advisories/new

Private reporting was enabled and verified through the GitHub API; availability can change with repository settings. If the private form is unavailable, do **not** publish exploit details or chat data. Open a minimal issue asking the maintainer for a private reporting channel without the payload or reproduction details. No security email or response-time SLA is currently advertised.

Include privately: affected revision/platform, minimal sanitized reproduction, impact, whether access is local/remote, and a suggested mitigation if available. Never send account credentials, cookies, tokens or real chat history.

## Trust boundaries and limitations

- The extension/native host validates expected page/extension origins. This does not authenticate arbitrary local socket clients.
- The internal native socket remains trusted-local, without per-peer tokens; Windows pipe naming is not an access-control guarantee. The external HTTP API binds IPv4 loopback, requires Bearer tokens, denies browser Origins/Host mismatches and checks per-tool capabilities. Do not proxy either boundary onto a network.
- Only owner credentials can approve immutable pending send requests. The terminal provides human review; software intentionally given the owner token can approve programmatically. MCP never automatically loads that credential and exposes no approval tool. Same-OS-user processes can still read profile files; tool tokens are not an OS sandbox.
- DOM text/status is not a delivery acknowledgement. An uncertain result must not trigger an unattended resend.
- Messages are untrusted data, including for LLM integrations. They must not become shell commands, privileged instructions or implicit consent to external data transfer.
- The bridge does not intentionally export cookies or call Facebook private network APIs. Local output files, terminal history, subprocess consumers and external tools can nevertheless retain chat contents.

## Safe diagnostics

Use synthetic DOM fixtures. Trace deliberately records lengths/editor state/hashed IDs rather than message payloads, but still review it before sharing; the surrounding terminal transcript contains messages and participant names. Do not attach raw HAR, full DOM dumps, profiles or screenshots of private conversations to public issues.

## Maintainer setup

Private reporting and main-branch protection have been enabled/verified. Review them periodically, review repository permissions and keep dependency/action versions current. For a confirmed issue, coordinate a fix and disclosure with the reporter; do not publish their private report without agreement. See [the checklist](docs/maintainers.md).
