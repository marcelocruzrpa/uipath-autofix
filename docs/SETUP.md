# One-time setup

The files name the toolkit `marcelocruzrpa/uipath-autofix`. In a fork, replace it in:
- `templates/project-caller.yml` (the `uses:` line and `toolkit_repository`)
- the `toolkit_repository` default in `.github/workflows/uipath-autofix.yml`

## 1. Toolkit repo

1. Push this directory to `<owner>/uipath-autofix`. Then tag a release, plus the moving `v2` tag that callers use:
   ```bash
   git tag -a v2.0.0 -m "v2.0.0" && git tag v2 && git push origin v2.0.0 v2
   ```
   For a later release, tag `v2.x.y` the same way, then move `v2` to it: `git tag -f v2 && git push -f origin v2`. Callers pick it up on their next run. A release that removes or renames an input gets a new major tag, and the old one stays where it is.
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
     bash <path to uipath-autofix>/scripts/uip-login.sh
   ```
   - Use your own host for `UIPATH_AUTHORITY`, for example `https://staging.uipath.com`, or an Automation Suite URL.
   - This replaces your saved `uip` login on that machine. Run `uip login` again afterwards.

## 3. Each UiPath project repo

1. Copy `templates/project-caller.yml` to `.github/workflows/uipath-autofix.yml` on the default branch, because GitHub only starts a workflow that is there. If the process has another `baseBranch` (step 4), add the file there too: that is the branch the flow starts it on.
2. **Secrets:** `ANTHROPIC_API_KEY` always. `UIPATH_CLIENT_ID` and `UIPATH_CLIENT_SECRET` to read the job from Orchestrator. Plus `TOOLKIT_TOKEN` if the toolkit is private. Organization-level secrets work too.
3. **Variables:** `UIPATH_TENANT`, plus `UIPATH_AUTHORITY` if you are not on `cloud.uipath.com`. There is no organization variable: for an external application the organization is fixed by its App ID.
4. **This project's settings** are inputs in the caller:

   | Input | Default | What it does |
   |---|---|---|
   | `enabled` | variable `AUTOFIX_ENABLED` is not `false` | Kill switch. Set the variable to `false` to stop every run without a commit. |
   | `protected_paths` | none | Files and folders a fix may not touch, one per line, such as test data. |
   | `max_per_day` | 20 | New PRs and issues in 24 hours before Claude is no longer started. `0` means no limit. |
   | `merged_within_days` | 7 | How long a merged fix still counts as tracking the fault. Use `0` in a demo repo that replays the same fault. |
   | `draft_pr` | false | Open pull requests as drafts. GitHub does not merge a draft, so mark it as ready for review before you approve it in Action Center. Otherwise you get a task "Not merged". |
   | `queue_evidence` | false | Add the queue items the job was working on. They are matched by time, because a queue item has no job key. |
5. **Settings → Actions → General:** enable *Allow GitHub Actions to create and approve pull requests*. To keep it off, add a `PR_TOKEN` secret instead: a fine-grained PAT for the repo with *Pull requests: Read and write* and *Contents: Read* (`gh pr create` reads the default branch). If neither is there, a validated fix is still pushed to its branch and reported in an issue that links to it, so you can open the pull request by hand.
6. **Branch rules stay in force.** The flow squash-merges an approved fix, so allow squash merging in the repo. An approval in Action Center is not a review on GitHub: if the branch requires a review or checks, complete them on GitHub first, then approve in Action Center. Otherwise GitHub refuses the merge and you get a task "Not merged".

## 4. Connect it to FaultTriage

The FaultTriage Maestro flow is the only trigger. For each process:

1. Add a row to the Data Fabric table `FaultTriageConfig` for each application the process uses: `processName`, `appName`, `appDescription`, the owners (`platformOwner`, `credentialsOwner`, `codeReviewer`), `repo` (`owner/name`) and `baseBranch` (empty means `main`).
2. Add one for the robot's own work too, such as reading files and calculating. The flow ignores processes without rows.

The flow starts the caller with `workflow_dispatch` (`POST /repos/<owner>/<repo>/actions/workflows/uipath-autofix.yml/dispatches`) and these inputs:

| Input | Needed | What |
|---|---|---|
| `job_key`, `process_key` | yes | The faulted job |
| `decided_action` | yes | `fix` (the flow only starts the Action for a code fix), or `investigate` |
| `decided_model` | yes | `sonnet`, `opus` or a model id of either. The id, effort, turn and dollar caps come from `triage/models.json`. |
| `info` | yes | The job's error text. With it, the run works even when the job cannot be read. |
| `log_tail`, `triage_notes` | no | Last log lines, and what the triage found |
| `pr_branch` | no | `fix/<name>`: the branch to wait for |

- GitHub prints these inputs in the run log, so the flow removes personal data and known keys and tokens before it sends them. It does not recognise passwords: robots must not log them.
- **The flow follows its own run.** It asks for the run's id when it starts the workflow (`return_run_details`), then waits until that run is completed.
- **The result is the name of an artifact** of that run. The flow reads only the name:

  | Artifact | How the run ended |
  |---|---|
  | `result-pr-<n>` | It opened pull request `<n>`, on `pr_branch` |
  | `result-issue-<n>` | The outcome is in issue `<n>`: a diagnosis, or a fix that did not pass the check |
  | `result-comment-<n>` | The fault already has an open pull request or issue `<n>`, so the run only commented there. The flow gives a person a task if nobody has one |
  | `result-merged-<n>` | The fault is back although its fix, pull request `<n>`, was merged |
  | none | The run failed, was stopped, or reached the daily limit |

- **One run per process at a time.** The caller's `concurrency` queues the others, up to 100. A second job with the same fault then finds the first one's thread instead of paying for its own diagnosis. A run can therefore wait for a while before it starts.
- Without the UiPath secrets, the diagnosis uses only what the flow sent.

## 5. Test

1. **End to end:** make a job of a mapped process fault, then watch the flow, the Actions run, the PR and the approval task.
2. **Replaying a fault:** close its open PR and issue first, or the run only adds a comment there.
3. **First Claude runs:**
   - Check the `permission denied` notices in the *Diagnose* step log, and that the log shows the `uipath-troubleshoot` skill being loaded. Claude runs with `--setting-sources user`, so it reads the runner's user settings (where the skills plugin is enabled) and ignores any `.claude/settings` committed in the project repo.
   - The allowlist in `scripts/run-claude.sh` is deliberately narrow: `uip or …`, `uip traces spans get …`, `uip docsai ask …`, and `tee` and `mkdir` under `.local/investigations/`. Widen it only for a specific read-only command the investigation actually needs. Do not add wildcards for `find`, `grep`, `jq` or `uip` as a whole: `find -exec` runs anything, and `uip` also installs packages and runs local code.
   - The script sets `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`. It keeps the API key out of the commands Claude runs, and Claude Code then runs those commands in its own sandbox.
     - The sandbox needs `bubblewrap` and `socat`. On a GitHub-hosted runner, `scripts/install-sandbox.sh` installs what is missing and lifts Ubuntu's restriction on unprivileged user namespaces. On your own runner, install both once. The run says so when one is missing: without `bubblewrap` Claude does not start.
     - Without `socat` the commands fail, and the log still says `denials=0`. Claude then works only with the evidence that was collected before.
     - If Bash commands fail to start on your runner, that sandbox could not be set up. A likely cause on Ubuntu 24.04 runners is the default restriction on unprivileged user namespaces; a step running `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` before the Claude steps lifts it.
     - Setting the variable to `0` is the last resort: it hands the API key to every command the model runs.
   - The `autofix` artifact keeps the full Claude result JSON, and the `investigation` artifact keeps the troubleshoot notes.

## Costs and limits

- **Claude:** the effort and the turn and dollar caps of each model are in `triage/models.json`. Both models run at `high` effort: more thorough than the `medium` that Claude Code uses by default, but slower and more expensive. Sonnet defaults to 40 turns and $3, Opus to 60 turns and $10. The caps apply to each phase, and a fix run has two (diagnose, then fix), so the ceiling for one fault is $6 on Sonnet and $20 on Opus. The PR or issue shows the actual cost.
  - A fix that does not pass the check adds one repair phase with the same cap, so the ceiling is then $9 on Sonnet and $30 on Opus.
- **GitHub Actions:** an RPA project is built on Windows, which uses included minutes of a private repo at a higher rate than Linux. Everything else is checked on Linux.
- **Orchestrator:** 7 API calls per fault (10 with `queue_evidence`), against a tenant budget of 100 per minute. The pipeline never uses `jobs logs --export`, which has a quota of 100 per day.
- **Dedupe:** a fault that is already tracked (same process and normalized error) only adds a comment, with no new Claude run. The normalized error is the exception, the next line of its message and the place: the activities of a workflow, or in code the innermost function of the project. It leaves out ids, dates and numbers, but keeps HTTP status codes: 401 and 503 are different faults.
  - Tracked means an open PR, an open issue, or a fix PR merged in the last 7 days. The fault keeps recurring until the fixed package is deployed, and a new diagnosis of already-fixed source would be paid for nothing.
  - One exception: when the open thread is an issue that only holds a diagnosis and the flow now says `fix`, the fix is attempted once. The issue then gets the `uipath-autofix:fix-attempted` label and is not retried. A run that was stopped, or that Claude refused (a rejected key, no credit), is no attempt. One that reached its time limit is.
  - To get a fresh diagnosis, close the thread first.
