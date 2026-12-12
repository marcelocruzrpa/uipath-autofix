# One-time setup

The files name the toolkit `marcelocruzrpa/uipath-autofix`. In a fork, replace it in:
- `templates/project-caller.yml` (the `uses:` line and `toolkit_repository`)
- the `toolkit_repository` default in `.github/workflows/uipath-autofix.yml`

## 1. Toolkit repo

1. Push this directory to `<owner>/uipath-autofix`. Then tag a release, plus the moving `v1` tag that callers use:
   ```bash
   git tag -a v1.0.0 -m "v1.0.0" && git tag v1 && git push origin v1.0.0 v1
   ```
   For a later release, tag `v1.x.y` the same way, then move `v1` to it: `git tag -f v1 && git push -f origin v1`. Callers pick it up on their next run.
2. Project repos must be able to use its reusable workflow:
   - **Public repo:** nothing to do.
   - **Private repo:** go to Settings → Actions → General → Access, and allow repositories owned by the same user or organization. Then add a `TOOLKIT_TOKEN` secret (a fine-grained PAT with Contents: read on the toolkit repo) to each project repo, because the workflow checks the toolkit out to run its scripts.

## 2. UiPath External Application (read-only)

1. Go to Automation Cloud → Admin → External Applications → **Add** → *Confidential application*.
2. Under *Application scopes → Orchestrator API Access*, add `OR.Jobs.Read`, `OR.Folders.Read`, `OR.Execution.Read`, `OR.Monitoring.Read`, `OR.Robots.Read` and `OR.Machines.Read`. Add `OR.Queues.Read` too if a project uses `queue_evidence`. `OR.Robots.Read` and `OR.Machines.Read` are optional: without them the run continues with a warning.
3. Copy the **App ID** and **App Secret**.
4. In Orchestrator, give the external application access to the folders that run the monitored processes:
   - **Role:** the built-in *Automation User* role cannot view logs. Create a folder role (for example "Autofix Reader") with **View** on Jobs, Logs, Processes, Folder Packages and Monitoring.
   - **Assignment:** add the external application to each folder with that role, in the Orchestrator UI (folder → *Assign account/group*). `uip or users import --type DirectoryExternalApplication` returned HTTP 500 when this was set up.
   - An external application only sees jobs through a folder: `jobs list --all-folders` fails with "A folder is required for this action". The evidence step reads the folder from the job, so no extra setting is needed.
5. Check it locally from an empty folder:
   ```bash
   UIPATH_CLIENT_ID=... UIPATH_CLIENT_SECRET=... UIPATH_TENANT=DefaultTenant UIPATH_AUTHORITY=https://cloud.uipath.com \
     bash scripts/uip-login.sh
   ```
   - Use your own host for `UIPATH_AUTHORITY`, for example `https://staging.uipath.com`, or an Automation Suite URL.
   - This replaces your saved `uip` login on that machine. Run `uip login` again afterwards.

## 3. Each UiPath project repo

1. Copy `templates/project-caller.yml` to `.github/workflows/uipath-autofix.yml`.
2. **Secrets:** `ANTHROPIC_API_KEY` always. `UIPATH_CLIENT_ID` and `UIPATH_CLIENT_SECRET` to read the job from Orchestrator. Plus `TOOLKIT_TOKEN` if the toolkit is private. Organization-level secrets work too.
3. **Variables:** `UIPATH_TENANT`, plus `UIPATH_AUTHORITY` if you are not on `cloud.uipath.com`. There is no organization variable: for an external application the organization is fixed by its App ID.
4. **This project's settings** are inputs in the caller:

   | Input | Default | What it does |
   |---|---|---|
   | `enabled` | variable `AUTOFIX_ENABLED` is not `false` | Kill switch. Set the variable to `false` to stop every run without a commit. |
   | `protected_paths` | none | Files and folders a fix may not touch, one per line, such as test data. |
   | `max_per_day` | 20 | New PRs and issues in 24 hours before Claude is no longer started. `0` means no limit. |
   | `merged_within_days` | 7 | How long a merged fix still counts as tracking the fault. Use `0` in a demo repo that replays the same fault. |
   | `draft_pr` | false | Open pull requests as drafts. |
   | `queue_evidence` | false | Add the queue items the job was working on. They are matched by time, because a queue item has no job key. |
5. **Settings → Actions → General:** enable *Allow GitHub Actions to create and approve pull requests*. To keep it off, add a `PR_TOKEN` secret instead: a fine-grained PAT for the repo with *Pull requests: Read and write* and *Contents: Read* (`gh pr create` reads the default branch). If neither is there, a validated fix is still pushed to its branch and reported in an issue that links to it, so you can open the pull request by hand.

## 4. Connect it to FaultTriage

The FaultTriage Maestro flow is the only trigger. For each process:

1. Add a `TriageProcess` row in Data Fabric: `processKey`, `repoOwner`, `repoName`, `workflowFile` (`uipath-autofix.yml`) and `baseBranch`.
2. Add its owners in `SolutionTeamAssignee`. The flow ignores processes without rows there.

The flow starts the caller with `workflow_dispatch` (`POST /repos/<owner>/<repo>/actions/workflows/uipath-autofix.yml/dispatches`) and these inputs:

| Input | Needed | What |
|---|---|---|
| `job_key`, `process_key` | yes | The faulted job |
| `decided_action` | yes | `fix` (the flow only starts the Action for a code fix), or `investigate` |
| `decided_model` | yes | `sonnet`, `opus` or a model id of either. The id, turn and dollar caps come from `policy.config.json`. |
| `info` | yes | The job's error text. With it, the run works even when the job cannot be read. |
| `log_tail`, `triage_notes` | no | Last log lines, and what the triage found |
| `pr_branch` | no | `fix/<name>`: the branch to wait for |

- These inputs appear unredacted in the run log, so leave personal data out of them.
- The pull request appears on `pr_branch` after the Studio check. The flow waits up to 60 minutes.
- No pull request appears when the fix does not build, when the diagnosis finds no code fix, or when the fault is already tracked by another thread. The reason is in an issue or a comment.
- The flow also reads the workflow's runs and stops when its run has completed without a pull request. It finds the run by the job key in `run-name`, so keep that line in the caller.
- Without the UiPath secrets, the diagnosis uses only what the flow sent.

## 5. Test

1. **End to end:** make a job of a mapped process fault, then watch the flow, the Actions run, the PR and the approval task. The flow's `debug` entry point replays a saved fault payload (`faultPayload`).
2. **Replaying a fault:** close its open PR and issue first, or the run only adds a comment there.
3. **First Claude runs:**
   - Check the `permission denied` notices in the *Diagnose* step log, and that the log shows the `uipath-troubleshoot` skill being loaded. Claude runs with `--setting-sources user`, so it reads the runner's user settings (where the skills plugin is enabled) and ignores any `.claude/settings` committed in the project repo.
   - The allowlist in `scripts/run-claude.sh` is deliberately narrow: `uip or …`, `uip traces spans get …`, `uip docsai ask …`, and `tee` and `mkdir` under `.local/investigations/`. Widen it only for a specific read-only command the investigation actually needs. Do not add wildcards for `find`, `grep`, `jq` or `uip` as a whole: `find -exec` runs anything, and `uip` also installs packages and runs local code.
   - The script sets `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`. It keeps the API key out of the commands Claude runs, and Claude Code then runs those commands in its own sandbox.
     - If Bash commands fail to start on your runner, that sandbox could not be set up. A likely cause on Ubuntu 24.04 runners is the default restriction on unprivileged user namespaces; a step running `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` before the Claude steps lifts it.
     - Setting the variable to `0` is the last resort: it hands the API key to every command the model runs.
   - The `autofix` artifact keeps the full Claude result JSON, and the `investigation` artifact keeps the troubleshoot notes.

## Costs and limits

- **Claude:** per-model turn and dollar caps are in `policy.config.json`. Sonnet defaults to 40 turns and $3, Opus to 60 turns and $10. The caps apply to each phase, and a fix run has two (diagnose, then fix), so the ceiling for one fault is $6 on Sonnet and $20 on Opus. The PR or issue shows the actual cost.
  - A fix that does not build adds one repair phase with the same cap, so the ceiling is then $9 on Sonnet and $30 on Opus.
- **GitHub Actions:** the Studio check runs on Windows, which uses included minutes of a private repo at a higher rate than Linux.
- **Orchestrator:** 7 API calls per fault (10 with `queue_evidence`), against a tenant budget of 100 per minute. The pipeline never uses `jobs logs --export`, which has a quota of 100 per day.
- **Dedupe:** a fault that is already tracked (same process and normalized error) only adds a comment, with no new Claude run.
  - Tracked means an open PR, an open issue, or a fix PR merged in the last 7 days. The fault keeps recurring until the fixed package is deployed, and a new diagnosis of already-fixed source would be paid for nothing.
  - One exception: when the open thread is an issue that only holds a diagnosis and the flow now says `fix`, the fix is attempted once. The issue then gets the `uipath-autofix:fix-attempted` label and is not retried.
  - To get a fresh diagnosis, close the thread first.

## The built-in Jev triage

FaultTriage does not use this. The reusable workflow has a Jev triage of its own (`triage/src/questions.ts`, `triage/policy.config.json`), which runs only when a caller passes no `decided_action`. It needs a `TYPESAFE_API_KEY` secret.

- **Thresholds:** run `TYPESAFE_API_KEY=... npm run eval -w triage -- --save eval/answers.json`.
   - Every labeled fixture in `triage/fixtures/` should route as expected. Add `--detail` to see the rule behind each decision.
   - Commit `triage/eval/answers.json`. It holds Jev's answers with a hash of the request each one answered, and `npm test` replays it: a policy change that reroutes a fixture then fails the build without any API call.
   - To re-tune `triage/policy.config.json` or the policy code, use `--replay eval/answers.json`. The recorded answers still apply, because the request did not change.
   - A change to the questions, the state or the Jev model changes the request. The replay then reports the recording as stale: measure the change with a new live run and commit the new answers.
   - **Add fixtures from your own real faults.** Take the `triage` artifact of a run, scrub its identifiers, and record only the new fixture with `--update eval/answers.json`. That mode keeps every answer whose request is unchanged and asks Jev live only for new or stale fixtures, so the other fixtures keep their recorded answers.
   - Fixture 10 is a real fault, scrubbed. Fixtures 01 to 09 are hand-written: their log rows match what `uip or jobs logs` returns, but their error text does not come from real jobs.
