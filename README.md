# UiPath Autofix

A faulted UiPath job becomes a pull request with a fix that passes UiPath's own checks.

This is the one fix Action for all UiPath project repos. Each project repo holds only a short caller workflow; the logic lives here. The **FaultTriage** Maestro flow starts it, and nothing else does.

```mermaid
flowchart TD
    O[Orchestrator job faults] --> F[FaultTriage flow decides]
    F -->|platform or credentials| T[Task for the owner]
    F -->|code fix| A
    subgraph A ["This Action, in the project repo"]
        direction LR
        A1[Triage] --> A2[Claude Code] --> A3[Project check] --> A4[Publish]
    end
    A -->|the fix passes| P[Pull request, approved in Action Center]
    A -->|no working fix| I[Issue]
    A -->|already tracked| C[Comment]
```

## What you get

| Result | On GitHub | In the flow |
|---|---|---|
| The fix passes the check | A pull request with the root cause, the change, the check result and the cost | Asks the owner for approval, then merges |
| The fix does not pass, or the cause is not in the code | An issue with the diagnosis and the reason | Gives the code reviewer a task with the link |
| The fault already has an open PR or issue | A comment there. Claude does not run | Ends if someone has an open task for it. If not, gives the code reviewer a task |
| The fault is back after its fix was merged | A comment on the merged PR. Claude does not run | Gives the code reviewer a task |
| The run fails, is stopped, or reaches the daily limit | Nothing, only the run itself | Gives the code reviewer a task |

In our test runs on small projects, all with Sonnet, an RPA fix took 5 to 10 minutes and about $0.30, mostly for the Windows build. The other types took about 2 minutes and $0.20.

## What it can fix

| Project | What a fix can change | Check before the pull request |
|---|---|---|
| RPA: XAML and coded workflows | Workflows and code | Analyze and pack, on Windows |
| Low-code agent | Prompts, settings, schemas and resources | `uip agent validate` |
| Maestro flow | Scripts, expressions and inputs of existing nodes | `uip maestro flow validate` |
| Maestro BPMN process | Conditions, expressions and inputs of existing elements | `uip maestro bpmn validate` |
| Maestro case | Conditions, expressions and inputs of existing stages and tasks | `uip maestro case validate` |
| API workflow | Scripts, expressions and inputs of existing activities | `uip api-workflow validate`, and the scripts are parsed |
| Coded agent or function in Python | `.py` files, without new packages | Syntax and undefined names, with `ruff` |

- **An RPA build proves that the project compiles. Validation is weaker:** it checks structure and syntax, not whether a prompt or a rule is right. Nothing runs the process in CI, so the person who approves has to judge the behaviour.
- A Maestro project or an API workflow that needs a new step or a new connection gets an issue that describes the change.
- A project may already have validation errors. Only errors that the fix adds count, and the pull request lists the old ones.
- Coded apps and JavaScript functions get a diagnosis in an issue. Building them would run package scripts.

## How it works

1. **Triage.** Reads the job, its logs and its recent history with a read-only UiPath app, and leaves out the values of arguments. It records the flow's decision and checks whether the fault is already tracked. If the job cannot be read, the error and logs the flow sent are enough to go on.
2. **Claude Code.** Runs in a job with no write access. It finds the root cause with the `uipath-troubleshoot` skill, then edits the project with the skill for its type. The edit phase has no shell.
3. **Project check.** Runs UiPath's own check for each changed project. If that fails, Claude gets one attempt to repair the fix.
4. **Publish.** The only job that can write. It checks every staged file before it opens the pull request.

## Add a project

1. Copy [`templates/project-caller.yml`](templates/project-caller.yml) to `.github/workflows/uipath-autofix.yml` on the default branch of the project repo, and on the branch to fix if that is another one.
2. Add the `ANTHROPIC_API_KEY` secret. Add `UIPATH_CLIENT_ID`, `UIPATH_CLIENT_SECRET` and the variable `UIPATH_TENANT` so it can read the job.
3. Allow GitHub Actions to create pull requests, in the repo's Actions settings.
4. Tell the flow about the process: one row per application in the Data Fabric table `FaultTriageConfig`, with the owners and the repo.

The full steps and the per-project settings are in [docs/SETUP.md](docs/SETUP.md). Those settings include an off switch, protected folders, a daily limit and draft pull requests.

## Security and data

- Everything the flow sends is treated as untrusted input. Claude has an explicit tool allowlist.
- UiPath access is read-only.
- **Robots must not log personal data, keys or passwords.** Error texts and logs go to Claude and GitHub as they are, also into the run log. If a robot logs such data, fix the automation: everyone who can read its logs in Orchestrator sees it too.
- The values of job arguments, queue items and trace inputs and outputs are left out of the captured evidence. What Claude writes in pull requests and issues is filtered for personal data and known keys and tokens, but this is pattern matching, so it can miss things.
- Fault data goes to Anthropic and GitHub. Artifacts are kept 14 days, so keep project repos private.

Details: [docs/SECURITY.md](docs/SECURITY.md).

## Repository

| Path | What |
|---|---|
| `.github/workflows/uipath-autofix.yml` | The reusable workflow |
| `.github/workflows/_validate.yml` | The project check: Windows for RPA, Linux for the rest |
| `templates/project-caller.yml` | The caller to copy into a project repo |
| `triage/` | Evidence, fault signature and decision. `models.json` holds the model ids, their effort and the turn and dollar caps |
| `scripts/` | The steps of the workflow, with their tests |
| `prompts/`, `schemas/` | What Claude is asked, and the shape of its answers. `project-rules.md` has the rules per kind of project |
| `docs/` | Setup and security |

```bash
npm install
npm run typecheck
npm test     # needs bash, git, and python3 or python
```

## Related

| Repo | What it does |
|---|---|
| [uipath-fault-triage](https://github.com/marcelocruzrpa/uipath-fault-triage) (private for now) | The Maestro flow: decides what to do with a fault, starts the fix and asks for approval |
| **uipath-autofix** (this repo) | The GitHub Action: finds the cause and opens a pull request with the fix |

## License

[MIT](LICENSE)
