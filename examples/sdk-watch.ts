import { BridgeClient } from "../src/client.ts";
const file = process.env.FBTERM_TOKEN_FILE;
if (!file) throw new Error("Set FBTERM_TOKEN_FILE to a read-scoped credential file; never use owner discovery for an external tool.");
const client = await BridgeClient.fromCredentialsFile(file);
const abort = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => abort.abort());
process.stdout.on("error", () => abort.abort());
console.error("Reading private API events as JSONL; no messages will be sent. stderr is not part of the JSON stream.");
try {
  for await (const event of client.events({ signal: abort.signal })) process.stdout.write(JSON.stringify(event) + "\n");
} catch {
  if (!abort.signal.aborted) { console.error("Subscription ended with an error. Inspect connection/scopes; no command was retried."); process.exitCode = 1; }
}
