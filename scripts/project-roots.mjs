#!/usr/bin/env node
// List the UiPath projects a patch touches: for each changed file, the nearest folder above
// it that holds a project.json. Reads `git diff --cached` in cwd. Prints one folder per line
// ("." is the repository root); prints nothing when no changed file belongs to a project.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/** Nearest ancestor of `file` (a repository path) that holds a project.json, or null. */
export function projectRoot(file, has = (dir) => existsSync(join(dir, "project.json"))) {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (has(dir)) return dir;
    if (dir === "." || dir === "/" || dir === dirname(dir)) return null;
  }
}

if (process.argv[1]?.endsWith("project-roots.mjs")) {
  const r = spawnSync("git", ["diff", "--cached", "--name-only", "-z", "--no-renames"], { encoding: "utf8" });
  if (r.status !== 0) {
    console.error(r.stderr);
    process.exit(1);
  }
  const roots = new Set(r.stdout.split("\0").filter(Boolean).map((f) => projectRoot(f)).filter((d) => d !== null));
  for (const root of [...roots].sort()) console.log(root);
}
