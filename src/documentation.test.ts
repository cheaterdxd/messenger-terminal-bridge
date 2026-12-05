import { expect, test } from "bun:test";
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

async function markdownFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if ([".git", "node_modules", "dist", "coverage", "test-results", "playwright-report"].includes(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await markdownFiles(path));
    else if (entry.isFile() && path.endsWith(".md")) files.push(path);
  }
  return files;
}

function withoutCode(markdown: string) {
  return markdown.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, "");
}

function anchors(markdown: string) {
  const result = new Set<string>();
  const counts = new Map<string, number>();
  for (const match of withoutCode(markdown).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const slug = match[1].toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, "").replace(/ /g, "-");
    const count = counts.get(slug) || 0;
    result.add(count ? `${slug}-${count}` : slug);
    counts.set(slug, count + 1);
  }
  return result;
}

test("local Markdown links and section anchors resolve", async () => {
  const problems: string[] = [];
  for (const file of await markdownFiles(root)) {
    const body = withoutCode(await readFile(file, "utf8"));
    for (const match of body.matchAll(/\[[^\]\n]*\]\(([^)\s]+)\)/g)) {
      const link = match[1];
      if (/^[a-z][a-z0-9+.-]*:/i.test(link) || link.startsWith("//")) continue;
      const [target, fragment] = link.split("#");
      const destination = target ? resolve(dirname(file), decodeURIComponent(target)) : file;
      try {
        await stat(destination);
        if (fragment && destination.endsWith(".md")) {
          const known = anchors(await readFile(destination, "utf8"));
          if (!known.has(decodeURIComponent(fragment))) problems.push(`${file}: missing anchor ${link}`);
        }
      } catch {
        problems.push(`${file}: missing target ${link}`);
      }
    }
  }
  expect(problems).toEqual([]);
});

test("CI is restricted, pinned and runs the locked Windows/Linux test matrix", async () => {
  const workflow = Bun.YAML.parse(await readFile(join(root, ".github/workflows/ci.yml"), "utf8")) as any;
  expect(workflow.permissions).toEqual({ contents: "read" });
  expect(Object.keys(workflow.on).sort()).toEqual(["pull_request", "push", "workflow_dispatch"]);
  expect(workflow.jobs.test.strategy.matrix.os.sort()).toEqual(["ubuntu-latest", "windows-latest"]);
  const steps = workflow.jobs.test.steps;
  for (const step of steps.filter((step: any) => step.uses)) expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
  expect(steps.some((step: any) => step.run === "bun install --frozen-lockfile")).toBe(true);
  expect(steps.some((step: any) => step.run === "bun test")).toBe(true);
  expect(steps.some((step: any) => step.run === "bun run build:info")).toBe(true);
  expect(steps.some((step: any) => step.run === "bun run typecheck")).toBe(true);
  expect(steps.some((step: any) => step.run === "bun run test:browser")).toBe(true);
  expect(steps.find((step: any) => step.uses?.startsWith("actions/checkout@")).with["persist-credentials"]).toBe(false);
});

test("issue forms parse and have unique field IDs", async () => {
  for (const name of ["bug_report.yml", "feature_request.yml"]) {
    const form = Bun.YAML.parse(await readFile(join(root, ".github/ISSUE_TEMPLATE", name), "utf8")) as any;
    expect(typeof form.name).toBe("string");
    const ids = form.body.filter((item: any) => item.id).map((item: any) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  }
});
