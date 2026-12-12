#!/usr/bin/env node
// Keep the queue items the faulted job was probably working on.
//   usage: queue-evidence.mjs <raw dir>      reads jobs-get.json and queue-candidates-*.json
//
// A queue item often holds better evidence than the job log (exception type, retry number),
// but it carries no job key. Items are matched by processing time inside the job's window,
// which is a guess, and the output says so. The raw listings can hold transactions of other
// processes in the folder, so they are always deleted.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SLACK_MS = 2 * 60_000; // clock skew, and the gap between the fault and the item's status

export function correlate(job, items) {
  const start = Date.parse(job?.StartTime ?? "");
  if (!Number.isFinite(start)) return { items: [], note: "The job record has no StartTime, so items cannot be matched by time." };
  const ended = Date.parse(job?.EndTime ?? "");
  const end = Number.isFinite(ended) ? ended : Date.now();
  return {
    note: "Matched by folder, status and processing time only: an item may belong to another job that ran at the same time. Check it against the job's own logs.",
    items: items.filter((i) => {
      const t = Date.parse(i?.StartProcessing ?? "");
      return t >= start - SLACK_MS && t <= end + SLACK_MS;
    }),
  };
}

if (process.argv[1]?.endsWith("queue-evidence.mjs")) {
  const dir = process.argv[2];
  const data = (path) => {
    const j = JSON.parse(readFileSync(path, "utf8"));
    return j?.Data ?? j;
  };
  const items = [];
  for (const name of readdirSync(dir).filter((n) => /^queue-candidates-.*\.json$/.test(n))) {
    const path = join(dir, name);
    try {
      const rows = data(path);
      if (Array.isArray(rows)) items.push(...rows);
    } finally {
      rmSync(path);
    }
  }
  const jobPath = join(dir, "jobs-get.json");
  const out = correlate(existsSync(jobPath) ? data(jobPath) : null, items);
  writeFileSync(join(dir, "queue-items.json"), `${JSON.stringify(out, null, 2)}\n`);
  console.log(`queue items: ${out.items.length} of ${items.length} match the job's time window`);
}
