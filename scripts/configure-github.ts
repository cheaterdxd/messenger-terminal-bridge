// Explicit admin operation. Never print credentials or enable interactive login.
const repository = "cheaterdxd/messenger-terminal-bridge";
let token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
if (!token) {
  const result = Bun.spawnSync(["git", "-c", "credential.interactive=false", "credential", "fill"], {
    stdin: Buffer.from("protocol=https\nhost=github.com\n\n"),
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
    stdout: "pipe", stderr: "pipe", timeout: 10_000,
  });
  if (result.exitCode === 0) token = result.stdout.toString().split(/\r?\n/).find(line => line.startsWith("password="))?.slice(9);
}
if (!token) {
  console.error("Blocked: no non-interactive GitHub credential. Set GH_TOKEN with repository administration permission and rerun. No settings were changed.");
  process.exit(2);
}
async function api(path: string, method = "GET", body?: unknown) {
  const response = await fetch(`https://api.github.com/repos/${repository}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, value: response.status === 204 ? undefined : await response.json() as any };
}
const repo = await api("");
if (repo.status !== 200 || !repo.value.permissions?.admin) { console.error(`Blocked: GitHub administration access unavailable (HTTP ${repo.status}). No settings changed.`); process.exit(2); }
const enabled = await api("/private-vulnerability-reporting", "PUT");
const verified = await api("/private-vulnerability-reporting");
console.log(`Private vulnerability reporting: ${verified.status === 200 && verified.value.enabled === true ? "ENABLED (verified)" : `BLOCKED (enable HTTP ${enabled.status}, verify HTTP ${verified.status})`}`);
const existing = await api("/branches/main/protection");
if (existing.status === 200) {
  const protection = existing.value;
  const contexts = protection.required_status_checks?.contexts || [];
  const valid = protection.enforce_admins?.enabled === true && protection.required_status_checks?.strict === true
    && ["Tests (ubuntu-latest)", "Tests (windows-latest)"].every(name => contexts.includes(name))
    && protection.required_pull_request_reviews != null && protection.required_conversation_resolution?.enabled === true
    && !protection.allow_force_pushes?.enabled && !protection.allow_deletions?.enabled;
  console.log(valid ? "Main protection VERIFIED: required PR/checks/conversations, admin enforcement and blocked force-push/deletion. Existing rules preserved." : "Main protection differs from requested baseline; existing restrictions preserved for manual review.");
  if (!valid) process.exitCode = 2;
} else if (existing.status === 404) {
  const result = await api("/branches/main/protection", "PUT", {
    required_status_checks: { strict: true, contexts: ["Tests (ubuntu-latest)", "Tests (windows-latest)"] },
    enforce_admins: true,
    // PRs + checks required; zero peer approvals supports a solo maintainer.
    required_pull_request_reviews: { dismiss_stale_reviews: true, require_code_owner_reviews: false, required_approving_review_count: 0 },
    restrictions: null, required_conversation_resolution: true, allow_force_pushes: false, allow_deletions: false,
  });
  const check = await api("/branches/main/protection");
  if (result.status === 200 && check.status === 200) console.log("Main protection ENABLED (verified): PRs, strict Windows/Linux checks, resolved conversations; force pushes/deletion blocked; applies to admins. No peer approval required for the solo maintainer. Checks require pushing the CI workflow before a PR can merge.");
  else { console.error(`Branch protection BLOCKED (write HTTP ${result.status}, verify HTTP ${check.status}); check token permissions/repository plan.`); process.exitCode = 2; }
} else { console.error(`Branch protection lookup failed (HTTP ${existing.status}); not overwritten.`); process.exitCode = 2; }
if (verified.status !== 200 || !verified.value.enabled) process.exitCode = 2;
