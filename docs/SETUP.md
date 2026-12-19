# Setup

These steps use the Action as it is, from `marcelocruzrpa/uipath-autofix`. To run your own copy, see [Fork or release](#fork-or-release) at the end.

## UiPath External Application (read-only)

1. Go to Automation Cloud → Admin → External Applications → **Add** → *Confidential application*.
2. Under *Application scopes → Orchestrator API Access*, add `OR.Jobs.Read`, `OR.Folders.Read`, `OR.Execution.Read`, `OR.Monitoring.Read`, `OR.Robots.Read` and `OR.Machines.Read`. Add `OR.Queues.Read` too if a project uses `queue_evidence`. `OR.Robots.Read` and `OR.Machines.Read` are optional: without them the run continues with a warning.
3. Copy the **App ID** and **App Secret**.
4. In Orchestrator, give the external application access to the folders that you watch:
   - **Role:** the built-in *Automation User* role cannot view logs. Create a folder role (for example "Autofix Reader") with **View** on Jobs, Logs, Processes, Folder Packages and Monitoring. Add Queues and Transactions if a project uses `queue_evidence`.
   - **Assignment:** add the external application to each folder with that role, in the Orchestrator UI (folder → *Assign account/group*).
5. Check it locally from an empty folder:
   ```bash
   UIPATH_CLIENT_ID=... UIPATH_CLIENT_SECRET=... UIPATH_TENANT=DefaultTenant UIPATH_AUTHORITY=https://cloud.uipath.com \
     bash <path to uipath-autofix>/scripts/uip-login.sh
   ```
   - Use your own host for `UIPATH_AUTHORITY`, for example `https://staging.uipath.com`, or an Automation Suite URL.
   - This replaces your saved `uip` login on that machine. Run `uip login` again afterwards.

## Each UiPath project repo

1. Copy `templates/project-caller.yml` to `.github/workflows/uipath-autofix.yml` on the default branch, because GitHub only starts a workflow that is there. If the process has another `baseBranch` in [FaultTriageConfig](https://github.com/marcelocruzrpa/uipath-fault-triage#what-it-needs), add the file there too: that is the branch the flow starts it on.
2. **Secrets:** `ANTHROPIC_API_KEY` always. `UIPATH_CLIENT_ID` and `UIPATH_CLIENT_SECRET` to read the job from Orchestrator. Organization-level secrets work too.
3. **Variables:** `UIPATH_TENANT`, plus `UIPATH_AUTHORITY` if you are not on `cloud.uipath.com`. There is no organization variable: for an external application the organization is fixed by its App ID.
4. **This project's settings** are inputs in the caller:

   | Input | Default | What it does |
   |---|---|---|
   | `enabled` | variable `AUTOFIX_ENABLED` is not `false` | Off switch. Set the variable to `false` to stop every run without a commit. |
   | `protected_paths` | none | Files and folders a fix may not touch, one per line, such as test data. |
   | `max_per_day` | 20 | New PRs and issues in 24 hours before Claude is no longer started. `0` means no limit. |
   | `merged_within_days` | 7 | How long a merged fix still counts as tracking the fault. Use `0` in a demo repo that replays the same fault. |
   | `draft_pr` | false | Open pull requests as drafts. GitHub does not merge a draft, so mark it as ready for review before you approve it in Action Center. Otherwise you get a task "Not merged". |
   | `queue_evidence` | false | Add the queue items the job was working on. They are matched by time, because a queue item has no job key. Needs `OR.Queues.Read` and View on Queues and Transactions. |
5. **Settings → Actions → General:** enable *Allow GitHub Actions to create and approve pull requests*. To keep it off, add a `PR_TOKEN` secret instead: a fine-grained PAT for the repo with *Pull requests: Read and write* and *Contents: Read* (`gh pr create` reads the default branch). A pull request opened with that token starts the repo's own pull request workflows, before the review: see [SECURITY.md](SECURITY.md#security-model). If neither is there, a validated fix is still pushed to its branch and reported in an issue that links to it, so you can open the pull request by hand.
6. **Branch rules stay in force.** The flow squash-merges an approved fix, so allow squash merging in the repo. An approval in Action Center is not a review on GitHub: if the branch requires a review or checks, complete them on GitHub first, then approve in Action Center. Otherwise GitHub refuses the merge and you get a task "Not merged".

## Connect it to FaultTriage

Add the process to the flow's table `FaultTriageConfig`: [columns and rules](https://github.com/marcelocruzrpa/uipath-fault-triage#what-it-needs). The flow then starts the caller with `workflow_dispatch` (`POST /repos/<owner>/<repo>/actions/workflows/uipath-autofix.yml/dispatches`) and these inputs:

| Input | Needed | What |
|---|---|---|
| `job_key`, `process_key` | yes | The faulted job |
| `decided_action` | yes | `fix`. The workflow also accepts `investigate` (a diagnosis only), which the flow does not send |
| `decided_model` | yes | `sonnet`, `opus` or a model id of either. The id, effort, turn and dollar caps come from `triage/models.json`. |
| `info` | yes | The job's error text. With it, the run works even when the job cannot be read. |
| `log_tail`, `triage_notes` | no | Last log lines, and what the triage found |
| `pr_branch` | no | `fix/<job key>`: the branch of the pull request |

- GitHub prints these inputs in the run log, as the robot wrote them ([SECURITY.md](SECURITY.md)).
- **The flow follows its own run.** It asks for the run's id when it starts the workflow (`return_run_details`), then waits until that run is completed.
- **The result is the name of an artifact** of that run: see [What you get](../README.md#what-you-get).
- **One run per process at a time.** The caller's `concurrency` queues the others, up to 100. A second job with the same fault then finds the first one's thread instead of paying for its own diagnosis. A run can therefore wait for a while before it starts.

## Test

1. **End to end:** follow the last step of [Deploy it](https://github.com/marcelocruzrpa/uipath-fault-triage#deploy-it) in the flow's README.
2. **Replaying a fault:** close its open PR and issue first, or the run only adds a comment there.
3. **First Claude runs:**
   - Check that the *Diagnose* step log shows the `uipath-troubleshoot` skill being loaded, and look at its `permission denied` notices. Claude runs with `--setting-sources user`, so it reads the runner's user settings (where the skills plugin is enabled) and ignores any `.claude/settings` committed in the project repo.
   - If the diagnosis needs a read-only command that is denied, see the allowlist rule in [SECURITY.md](SECURITY.md#security-model).
   - `scripts/run-claude.sh` sets `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`, which keeps the API key out of the model's commands. Claude Code then runs them in a sandbox that needs `bubblewrap` and `socat`. On a GitHub-hosted runner, `scripts/install-sandbox.sh` installs what is missing and lifts Ubuntu's restriction on unprivileged user namespaces. On your own runner, install both once. If Bash commands fail to start there, run `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` on the runner, and keep it in `/etc/sysctl.d/` so it survives a reboot.
   - Without `bubblewrap` Claude does not start. Without `socat` its commands fail, and the log still says `denials=0`. Claude then works only with the evidence that was collected before.
   - If the sandbox cannot work on your runner, setting the variable to `0` is the last resort: it hands the API key to every command the model runs.
   - The `autofix` artifact keeps the full Claude result JSON, and the `investigation` artifact keeps the troubleshoot notes.

## Costs and limits

- **Claude:** the effort and the turn and dollar caps of each model are in `triage/models.json`. Both models run at `high` effort: more thorough than the `medium` that Claude Code uses by default, but slower and more expensive. Sonnet defaults to 40 turns and $3, Opus to 60 turns and $10. The caps apply to each phase, and a fix run has two (diagnose, then fix), so the ceiling for one fault is $6 on Sonnet and $20 on Opus. The PR or issue shows the actual cost. Measured fix runs on small test projects took 6 to 9 minutes and cost $0.64 to $0.67, at `medium` effort. Runs at `high` effort are not measured yet.
  - A fix that does not pass the check adds one repair phase with the same cap, so the ceiling is then $9 on Sonnet and $30 on Opus.
- **A tracked fault** costs no Claude run: see [Already tracked faults](../README.md#already-tracked-faults).
- **GitHub Actions:** an RPA project is built on Windows, which uses included minutes of a private repo at a higher rate than Linux. Everything else is checked on Linux.
- **Orchestrator:** the evidence step makes 7 API calls per fault for an RPA process, a few more for agents and Maestro projects (trace and incidents), and 3 more with `queue_evidence`, against a tenant budget of 100 per minute. The diagnosis can make more. The pipeline never uses `jobs logs --export`, which has a quota of 100 per day.

## Fork or release

The files name the Action `marcelocruzrpa/uipath-autofix`. In a fork, replace it in:
- `templates/project-caller.yml` (the `uses:` line and `toolkit_repository`)
- the `toolkit_repository` default in `.github/workflows/uipath-autofix.yml`

1. Push this directory with its tags to `<owner>/uipath-autofix`. Callers use the moving tag `v2`. For a release, tag `v2.x.y` and move `v2` to it:
   ```bash
   git tag -a v2.x.y -m "v2.x.y" && git push origin v2.x.y
   git tag -f v2 && git push -f origin v2
   ```
   Callers pick it up on their next run. A release that removes or renames an input gets a new major tag, and the old one stays where it is.
2. Project repos must be able to use its reusable workflow:
   - **Public repo:** nothing to do.
   - **Private repo:** go to Settings → Actions → General → Access, and allow repositories owned by the same user or organization. Then add a `TOOLKIT_TOKEN` secret (a fine-grained PAT with Contents: read on this repo) to each project repo, because the workflow checks the Action's scripts out to run them.
