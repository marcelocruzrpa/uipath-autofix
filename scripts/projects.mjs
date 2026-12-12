#!/usr/bin/env node
// Which UiPath projects are in a repository, and of what kind. One place for the rules, so
// that the file check, the project check and the evidence step agree.
//   usage: projects.mjs --staged         projects touched by what is staged in cwd
//          projects.mjs --all <dir>      every project below a folder
//   stdout: one "<kind><TAB><folder>" line per project ("." is the repository root)
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * The kinds a fix is possible for. `extensions` are file types that only make sense inside
 * such a project; the ones every project shares are in check-staged.mjs.
 */
export const KINDS = {
  rpa: { extensions: [] }, // .xaml, .cs and .vb are in the shared list
  agent: { extensions: [] }, // agent.json and resources/*/resource.json
  "inline-agent": { extensions: [] }, // an agent inside a flow project, without its own project.uiproj
  flow: { extensions: ["flow"] },
  bpmn: { extensions: ["bpmn"] },
  case: { extensions: ["case"] }, // caseplan.case, or caseplan.json
  api: { extensions: [] }, // Workflow.json
  python: { extensions: ["py"] }, // a coded agent or a coded function
};

const PROJECT_TYPES = { Flow: "flow", ProcessOrchestration: "bpmn", CaseManagement: "case", Api: "api" };

/** Reads the working tree below `root`. Tests pass their own. */
const disk = (root) => ({
  has: (path) => existsSync(join(root, path)),
  read: (path) => readFileSync(join(root, path), "utf8"),
});

/** The kind of the project whose files are directly in `dir`: null when there is none, "unsupported" when a fix cannot be checked. */
export function kindAt(dir, fs) {
  if (fs.has(join(dir, "project.json"))) return "rpa"; // also has a project.uiproj when it comes from Studio Web
  if (fs.has(join(dir, "pyproject.toml")) && fs.has(join(dir, "uipath.json"))) return "python";
  const agent = fs.has(join(dir, "agent.json"));
  if (fs.has(join(dir, "project.uiproj"))) {
    let type;
    try {
      type = JSON.parse(fs.read(join(dir, "project.uiproj")).replace(/^﻿/, "")).ProjectType;
    } catch {
      return "unsupported";
    }
    if (type === "Agent") return agent ? "agent" : "unsupported";
    return Object.hasOwn(PROJECT_TYPES, type) ? PROJECT_TYPES[type] : "unsupported";
  }
  return agent ? "inline-agent" : null;
}

const posix = (p) => p.replace(/\\/g, "/");

/** The project a file belongs to: the nearest folder above it that is one. Null when there is none. */
export function projectOf(file, fs = disk(".")) {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const kind = kindAt(dir, fs);
    if (kind) return { kind, root: posix(dir) };
    if (dir === "." || dir === "/" || dir === dirname(dir)) return null;
  }
}

/** Every project the files touch. An inline agent also touches the flow project around it. */
export function projectsOf(files, fs = disk(".")) {
  const found = new Map();
  for (const file of files) {
    let p = projectOf(file, fs);
    while (p) {
      found.set(p.root, p);
      p = p.kind === "inline-agent" && p.root !== "." ? projectOf(p.root, fs) : null;
    }
  }
  return [...found.values()].sort((a, b) => (a.root < b.root ? -1 : 1));
}

const SKIP_DIRS = new Set([".git", ".local", ".autofix", "node_modules", ".objects", ".settings", ".tmh", ".entities"]);

function allProjects(root) {
  const fs = disk(root);
  const out = [];
  const walk = (dir, depth) => {
    const kind = kindAt(dir, fs);
    if (kind) out.push({ kind, root: posix(dir) });
    if (depth >= 8) return;
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (e.isDirectory() && !SKIP_DIRS.has(e.name)) walk(join(dir, e.name), depth + 1);
    }
  };
  walk(".", 0);
  return out;
}

if (process.argv[1]?.endsWith("projects.mjs")) {
  const [, , mode, dir] = process.argv;
  let projects;
  if (mode === "--all" && dir) projects = allProjects(dir);
  else if (mode === "--staged") {
    const r = spawnSync("git", ["diff", "--cached", "--name-only", "-z", "--no-renames"], { encoding: "utf8" });
    if (r.status !== 0) {
      console.error(r.stderr);
      process.exit(1);
    }
    projects = projectsOf(r.stdout.split("\0").filter(Boolean));
  } else {
    console.error("usage: projects.mjs --staged | --all <dir>");
    process.exit(2);
  }
  for (const p of projects) console.log(`${p.kind}\t${p.root}`);
}
