# Security and data handling

## Data handling

This Action sends Orchestrator data to two places. Before that, the FaultTriage flow has already sent the fault to Jev and, when it needs the screenshot, to Gemini. Decide whether that is acceptable for a process before you map it.

| Where | What | How long |
|---|---|---|
| Anthropic (Claude) | Whatever the diagnosis reads: the captures below and the project source | Per Anthropic's terms |
| GitHub | The `triage` artifact with the raw captures, the `investigation` and `autofix` artifacts, and the excerpts Claude quotes in the issue or PR | Artifacts 14 days; issues and PRs until deleted |

- The raw captures are the job record, up to 270 log rows, the job's state history, and 24 hours of job history for the process. For agents and flows also the trace, which holds prompts and answers, and the incidents.
- **Robots must not log personal data, keys or passwords.** Error texts and logs are used as they are. They reach Anthropic, the artifacts and the run log: GitHub prints a workflow's inputs (`info`, `log_tail`, `triage_notes`) before any step runs, to everyone who can read the repo. If a robot logs such data, fix the automation. Hiding it here would not remove it from Orchestrator, where everyone who can read its logs sees it.
- **The values of arguments are left out of the captures** (`scripts/scrub-evidence.mjs`) before Claude or an artifact gets them: job arguments, queue items, and the inputs and outputs in a trace. They hold the data of the business process, and a fix does not need it. Their names stay. The script goes by the name of the field.
- **What Claude writes is filtered** before it is published: e-mail addresses, card numbers, IBANs, US-style social security numbers, international phone numbers and known keys and tokens are replaced. Claude can read arguments in Orchestrator itself, so this does not depend on what a robot logs.
- **Known keys and tokens** are JWTs, Anthropic keys, GitHub tokens, and what follows `UIPATH_CLIENT_SECRET`, `UIPATH_ACCESS_TOKEN`, `UIPATH_REFRESH_TOKEN`, `TYPESAFE_API_KEY` or `ANTHROPIC_API_KEY`.
- **The filter is pattern matching, so it misses things**, such as a person's name, a password or a connection string.
- **Claude can still query Orchestrator during the diagnosis**, and those answers hold the argument values. They reach Anthropic, and the `investigation` artifact if Claude saves them. What is published is filtered. If that is not acceptable for a process, do not give its repo the UiPath secrets: the diagnosis then uses only what the caller sends.
- Keep project repos private unless that data may be public: artifacts and issues are readable by everyone who can read the repo.

## Security model

- **What the flow sends is untrusted.** It carries error and log text.
  - They only reach CI scripts through `env:`, never through `${{ }}` in `run:`.
  - The job key and process key are validated before use.
  - Prompts are rendered in Node, never through the shell.
- **UiPath access is read-only.** The External Application has read-only scopes, so the model can run `uip` freely during diagnosis without being able to change Orchestrator. Those scopes are what bound the `uip` token: the model's file rules discourage reading the token file, but they are not an OS sandbox.
- **Claude runs in a job with no write token** and a credential-less checkout.
  - Its tools are an explicit allowlist (`--permission-mode dontAsk`). The only shell commands are `uip or` (Orchestrator) commands except `--export`, `uip traces spans get`, `uip docsai ask`, and `tee`/`mkdir` under `.local/investigations/`. The fix and repair phases have no shell at all.
  - File edits are confined to the checkout, and the paths `publish` refuses are already denied at the edit.
  - Settings committed in the project repo are not loaded (`--setting-sources user`), and `ANTHROPIC_API_KEY` is stripped from the environment of the commands Claude runs (`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`).
  - The options of `uip` that write a file to any path (`--destination`, `--output-dir`, `--log-file`) are refused, and so are `attachments download` and `healing-data`, which only write files. The toolkit is read-only while the model works. So the model cannot change the scripts that run next with the API key.
  - The saved `uip` login is deleted before the fix phase.
- **The tool versions are frozen.** An npm pin alone does not hold for `uip`, which updates itself daily and loads tool packages from the nearest `node_modules/@uipath`. `scripts/install-tools.sh` installs the tools up front, freezes the versions and makes `uip` load them from the global install only, so nothing is installed or loaded from the checkout while the model runs. Two things are not pinned: each run installs the current UiPath skills, which guide the diagnosis and the fix, and the sandbox programs `bubblewrap` and `socat` come from the runner's Ubuntu.
- **The workflow code is pinned.**
  - Every third-party action is pinned by commit SHA, and Dependabot (`.github/dependabot.yml`) keeps the SHAs current.
  - Project repos call the toolkit at the `v2` tag, which only moves when a toolkit release is cut.
  - For a caller that must never change under it, pin `uses: …@<sha>` and `toolkit_ref: <sha>` to the same commit.
- **Only `publish` can write, and it trusts nothing the Claude job produced.**
  - It takes only the known files from that job's artifact, and keeps the triage decision only when its hash matches the one the triage job reported (`scripts/accept-artifacts.sh`).
  - It stages the patch itself and judges what git actually staged, never the patch text (`scripts/stage-patch.sh`, `scripts/check-staged.mjs`). A patch can be written so that the paths git applies differ from the ones its headers show.
  - Allowed: added, modified or deleted regular files of the listed types, within the size and count limits.
  - Refused: `.github/`, agent and editor configuration (`.claude/`, `CLAUDE.md`, `AGENTS.md`, `.mcp.json`, `.vscode/`, `NuGet.Config`), mode changes, symlinks, binaries, XML that is not well-formed or carries a DTD, invalid JSON, added lines with a known key or token, and the project's own `protected_paths`.
- **The patch holds only what the fix phase edited.** The worktree is reset between diagnosis and fix, so files that `uip` or the investigation left behind cannot reach a PR.
- **Everything published is scrubbed.** That covers PR and issue bodies, comments, titles, commit subjects and the run summary. Model-written text cannot render images, raw HTML or @-mentions, and cannot close an issue on merge ("closes #12"). Known keys and tokens are redacted.
- **The project check handles model-written code in its own job.** That job has a read-only token and no Claude key, judges the patch before it checks anything, and reports through a job output. No result counts as a failure. An RPA project is refused on a runner that cannot build it.
- **File types are tied to the kind of project.** A `.flow` file is accepted only inside a flow project, and a `.py` file only inside a Python one. `pyproject.toml` and lock files that do not end in `.json` or `.txt`, such as `uv.lock` and `poetry.lock`, are refused. **Other dependency files are accepted**, such as `project.json`, `packages.lock.json`, `package.json` and `requirements.txt`, so look for new packages when you review a fix. The kind is read from the base, so a patch cannot create a project to get a file through.
- **The human gate is PR review.** The check proves that an RPA project builds, or that an agent or flow is well-formed. It does not prove correct behaviour: CI never runs the process.
