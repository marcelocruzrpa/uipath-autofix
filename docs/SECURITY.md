# Security and data handling

## Data handling

Fault data goes to these places. Decide whether that is acceptable for a process before you add it to the table `FaultTriageConfig`.

| Where | What | How long |
|---|---|---|
| TypeSafe (Jev), from the [FaultTriage flow](https://github.com/marcelocruzrpa/uipath-fault-triage#security-and-data) | The error text and the log | Per TypeSafe's terms |
| Google (Gemini Decision 1), from the flow | The screenshot of a UI automation | Per Google's terms |
| Anthropic (Claude), from this Action | Whatever the diagnosis reads: the captures below and the project source | Per Anthropic's terms |
| GitHub, from both | The flow's inputs in the run log (`info`, `log_tail`, `triage_notes`); the `triage` artifact with the raw captures; the `investigation` and `autofix` artifacts; the excerpts Claude quotes in the issue or PR | Run logs per the repo's settings; artifacts 14 days; issues and PRs until deleted |

- The raw captures are the job record, up to 270 log rows, the job's state history, the faulted jobs of the process in the last 24 hours and its last 10 successful jobs. With `queue_evidence` also the queue items the job was working on. For agents, flows, BPMN processes, cases, API workflows and Python projects also the trace, which holds prompts and answers, and for flows, BPMN processes and cases the incidents.
- **Robots must not log personal data, keys or passwords.** Error texts and logs are used as they are. They reach Anthropic, the artifacts and the run log: GitHub prints a workflow's inputs before any step runs, to everyone who can read the repo. If a robot logs such data, fix the automation. Hiding it here would not remove it from Orchestrator, where everyone who can read its logs sees it.
- **The values of arguments are left out of the captures** (`scripts/scrub-evidence.mjs`) before Claude or an artifact gets them: job arguments, queue items, and the inputs and outputs in a trace. They hold the data of the business process, and a fix does not need it. Their names stay. The script goes by the name of the field.
- **What Claude writes is filtered for known keys and tokens** before it is published. Personal data is not filtered: a filter would hide a robot that logs it, which is a fault to fix in the automation. Claude is told to name such logging in the diagnosis, and never to copy personal data or argument values. That instruction is all that keeps out the argument values Claude can read in Orchestrator during the diagnosis.
- **Known keys and tokens** are JWTs, Anthropic keys, GitHub tokens, and what follows `UIPATH_CLIENT_SECRET`, `UIPATH_ACCESS_TOKEN`, `UIPATH_REFRESH_TOKEN`, `TYPESAFE_API_KEY` or `ANTHROPIC_API_KEY`.
- **The filter is pattern matching, so it misses things**, such as a person's name, a password or a connection string.
- **Claude can still query Orchestrator during the diagnosis**, and those answers hold the argument values. They reach Anthropic, and the `investigation` artifact if Claude saves them. What is published is filtered. If that is not acceptable for a process, do not give its repo the UiPath secrets: the diagnosis then uses only what the caller sends.
- Keep project repos private unless that data may be public: their run logs, artifacts and issues hold fault data, and everyone who can read the repo can read them.

## Security model

- **What the flow sends is untrusted.** It carries error and log text.
  - They only reach CI scripts through `env:`, never through `${{ }}` in `run:`.
  - The job key and process key are validated before use.
  - Prompts are rendered in Node, never through the shell.
- **UiPath access is read-only.** The External Application has read-only scopes, so the `uip` commands that the model may run cannot change Orchestrator. Those scopes are what bound the `uip` token: the model's file rules discourage reading the token file, but they are not an OS sandbox.
- **Claude runs in a job with no write token** and a credential-less checkout.
  - Its tools are an explicit allowlist (`--permission-mode dontAsk`). The only shell commands are `uip or` (Orchestrator) commands except `--export`, `uip traces spans get`, and `tee`/`mkdir` under `.local/investigations/`. A second path and a path with `..` are refused for those two. The fix and repair phases have no shell at all.
  - The allowlist in `scripts/run-claude.sh` is narrow on purpose. Widen it only for one specific read-only command that the diagnosis needs. Do not add wildcards for `find`, `grep`, `jq` or `uip` as a whole: `find -exec` runs anything, and `uip` also installs packages and runs local code.
  - File edits are confined to the checkout, and most of the paths that `publish` refuses are already denied at the edit.
  - Settings committed in the project repo are not loaded (`--setting-sources user`), and `ANTHROPIC_API_KEY` is stripped from the environment of the commands Claude runs (`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`).
  - The options of `uip` that write a file to any path (`--destination`, `--output-dir`, `--log-file`) are refused, and so are `attachments download` and `healing-data`, which only write files. The Action's own files are read-only while the model works. So the model cannot change the scripts that run next with the API key.
  - The saved `uip` login is deleted before the fix phase.
- **The tool versions are frozen.** An npm pin alone does not hold for `uip`, which updates itself daily and loads tool packages from the nearest `node_modules/@uipath`. `scripts/install-tools.sh` installs the tools up front, freezes the versions and makes `uip` load them from the global install only, so nothing is installed or loaded from the checkout while the model runs. Two things are not pinned: each run installs the current UiPath skills, which guide the diagnosis and the fix, and the sandbox programs `bubblewrap` and `socat` come from the runner's Ubuntu.
- **The workflow code is pinned.**
  - Every third-party action is pinned by commit SHA, and Dependabot (`.github/dependabot.yml`) keeps the SHAs current.
  - Project repos call the Action at the `v2` tag, which only moves when a release is cut.
  - For a caller that must never change under it, pin `uses: …@<sha>` and `toolkit_ref: <sha>` to the same commit.
- **Only `publish` can write, and it trusts nothing the Claude job produced.**
  - It takes only the known files from that job's artifact, and keeps the triage decision only when its hash matches the one the triage job reported (`scripts/accept-artifacts.sh`).
  - It stages the patch itself and judges what git actually staged, never the patch text (`scripts/stage-patch.sh`, `scripts/check-staged.mjs`). A patch can be written so that the paths git applies differ from the ones its headers show.
  - Allowed: added, modified or deleted regular text files of the types `.xaml`, `.cs`, `.vb`, `.json`, `.md`, `.txt`, `.config`, `.xml` and `.csv`, plus the types of the project's kind (below). At most 20 files and a 1 MB patch.
  - Refused: `.github/` and every other file or folder whose name starts with a dot, except UiPath's own folders (`.objects/` and the `.data/` in it, `.settings/`, `.tmh/`, `.entities/`); agent and package configuration (`CLAUDE.md`, `AGENTS.md`, `NuGet.Config`); mode changes, symlinks, binaries, XML that is not well-formed or carries a DTD, invalid JSON, added lines with a known key or token, and the project's own `protected_paths`.
- **The patch holds only what the fix phase edited.** The worktree is reset between diagnosis and fix, so files that `uip` or the investigation left behind cannot reach a PR.
- **The filter above covers everything published:** PR and issue bodies, comments, titles, commit subjects and the run summary. Model-written text cannot render images, raw HTML or @-mentions, and cannot close an issue on merge ("closes #12").
- **The project check handles model-written code in its own job.** That job has a read-only token and no Claude key, judges the patch before it checks anything, and reports through a job output. No result counts as a failure. An RPA project is refused on a runner that cannot build it.
- **File types are tied to the kind of project.** A `.flow` file is accepted only inside a flow project, and a `.py` file only inside a Python one. `pyproject.toml` and lock files that do not end in `.json` or `.txt`, such as `uv.lock` and `poetry.lock`, are refused. **Other dependency files are accepted**, such as `project.json`, `packages.lock.json`, `package.json` and `requirements.txt`, so look for new packages when you review a fix. The kind is read from the base, so a patch cannot create a project to get a file through.
- **The human gate is the code reviewer's approval in Action Center**, plus any review that the branch rules require on GitHub. The check proves that an RPA project builds, or that an agent or flow is well-formed. It does not prove correct behaviour: CI never runs the process. A file outside every UiPath project gets no project check, only the file rules above. When no changed file is in a project, the pull request says "Not checked".
- **With `PR_TOKEN`, the project's own workflows run the fix before the review.** A pull request that the Actions token opens starts no workflow. One opened with `PR_TOKEN` starts the repo's pull request workflows, and they get the repo's secrets. A fix cannot change `.github/`, but it can change what those workflows run: tests, build scripts, the scripts in `package.json`. Use `PR_TOKEN` only in a repo whose pull request workflows may run code that nobody has reviewed.
