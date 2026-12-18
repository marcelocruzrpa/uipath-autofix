# UiPath Autofix

A faulted UiPath job becomes a pull request with a fix that passes UiPath's own checks.

One GitHub Action serves all your UiPath project repos. Each project repo holds only a short caller workflow; the logic lives here. The [FaultTriage flow](https://github.com/marcelocruzrpa/uipath-fault-triage) starts it, and nothing else does.

```mermaid
flowchart TD
    O[Orchestrator job faults] --> F[The FaultTriage flow decides]
    F -->|system down or sign-in| T[Task for the platform or credentials owner]
    F -->|code fix| A
    subgraph A ["This Action, in the project repo"]
        direction LR
        A1[Triage] --> A2[Claude Code] --> A3[Project check] --> A4[Publish]
    end
    A -->|the fix passes| P[Pull request, approved in Action Center]
    A -->|no working fix| I[Issue]
    A -->|already tracked| C[Comment]
```

## Status

Release **v2.0.1**. Project repos call it at the tag `v2`, which moves to each new 2.x release. v2.0.1 has not yet run on GitHub with a real fault.

Measured fix runs on small test projects took 6 to 9 minutes and cost $0.64 to $0.67, at `medium` effort. v2.0.1 runs at `high` effort, which is not measured yet. The caps are in [Costs and limits](docs/SETUP.md#costs-and-limits).

## What you get

| Result | On GitHub | Artifact | In the flow |
|---|---|---|---|
| The fix passes the check, or there is nothing to check | A pull request with the root cause, the change, the check result and the cost | `result-pr-<n>` | Asks the code reviewer for approval, then merges |
| The fix does not pass, the cause is not in the code, Claude could not finish, or the pull request could not be opened | An issue with the diagnosis and the reason | `result-issue-<n>` | Gives the code reviewer a task with the link |
| The fault already has an open pull request or issue | A comment there, without a new Claude run | `result-comment-<n>` | Ends if someone has an open task for it. If not, gives the code reviewer a task |
| The fault is back after its fix was merged | A comment on the merged pull request, without a new Claude run | `result-merged-<n>` | Gives the code reviewer a task |
| The run fails, is stopped, is switched off or reaches the daily limit | Nothing, only the run itself | none | Gives the code reviewer a task |

The flow reads only the artifact's name. `<n>` is the number of the pull request or issue.

## What it can fix

| Project | What a fix can change | Check before the pull request |
|---|---|---|
| RPA: XAML and coded workflows | Workflows and code | Analyze and pack, on Windows |
| Low-code agent | Prompts, settings, schemas and resources | `uip agent validate` |
| Maestro flow | Scripts, expressions and inputs of existing nodes | `uip maestro flow validate` |
| Maestro BPMN process | Conditions, expressions and inputs of existing elements | `uip maestro bpmn validate` |
| Maestro case | Conditions, expressions and inputs of existing stages and tasks | `uip maestro case validate` |
| API workflow | Scripts, expressions and inputs of existing activities | `uip api-workflow validate`, and the scripts are parsed |
| Coded agent or function in Python | `.py` files. Claude is told not to add packages | Syntax and undefined names, with `ruff` |

- **An RPA build proves that the project compiles. Validation is weaker:** it checks structure and syntax, not whether a prompt or a rule is right. Nothing runs the process in CI, so the code reviewer has to judge the behaviour.
- Files outside the UiPath project folders get no project check. When a fix changes only such files, its pull request says "Not checked".
- A Maestro project or an API workflow that needs a new step or a new connection gets an issue that describes the change.
- A project may already have validation errors. Only errors that the fix adds count, and the pull request lists the old ones.
- Coded apps and JavaScript functions get a diagnosis in an issue. Building them would run package scripts.

## How it works

1. **Triage.** Reads the job, its logs and its recent history with a read-only External Application, and leaves out the values of arguments. It takes over the flow's decision, but a fix becomes a diagnosis when the repo holds no UiPath project, or not the workflow that the error names. If the job cannot be read, the error and logs the flow sent are enough to go on.
2. **Claude Code.** Runs in a job with no write access. It finds the root cause with the `uipath-troubleshoot` skill, then edits the project with the skill for its type. The edit phase has no shell.
3. **Project check.** Runs UiPath's own check for each changed project. If that fails, Claude gets one attempt to repair the fix.
4. **Publish.** The only job that can write. It checks every staged file before it opens the pull request.

### Already tracked faults

A fault that is already tracked only gets a comment, with no new Claude run. Tracked means an open pull request, an open issue, or a fix merged within `merged_within_days` (7 by default). The fault keeps coming back until the fixed package is deployed, and a new diagnosis of fixed source would be paid for nothing.

- Two faults are the same when the process and the normalized error match. The normalized error is the exception, the next line of its message and the place: the activities of a workflow, or in code the innermost function of the project. It leaves out ids, dates and numbers, but keeps HTTP status codes: 401 and 503 are different faults.
- One exception: when the open thread is an issue that only holds a diagnosis, the fix is attempted once. The issue then gets the `uipath-autofix:fix-attempted` label and is not retried. A run that was stopped, or that Claude refused (a rejected key, no credit), is no attempt. One that reached its time limit is.
- To get a fresh diagnosis, close the open thread first. A merged fix counts until `merged_within_days` is over.

## Add a project

1. Copy [`templates/project-caller.yml`](templates/project-caller.yml) to `.github/workflows/uipath-autofix.yml` on the default branch of the project repo, and on the branch to fix if that is another one.
2. Add the `ANTHROPIC_API_KEY` secret. To read the job, add `UIPATH_CLIENT_ID`, `UIPATH_CLIENT_SECRET` and the variable `UIPATH_TENANT`, from a [read-only External Application](docs/SETUP.md#uipath-external-application-read-only) that you set up once.
3. Enable *Allow GitHub Actions to create and approve pull requests* in the repo's Actions settings.
4. Add the process to the flow's table `FaultTriageConfig`: [columns](https://github.com/marcelocruzrpa/uipath-fault-triage#what-it-needs).

Full steps and the settings of each project: [docs/SETUP.md](docs/SETUP.md).

## Security and data

- **Robots must not log personal data, keys or passwords.** Error texts and logs go to Claude and GitHub as they are, also into the run log. If a robot logs such data, fix the automation: everyone who can read its logs in Orchestrator sees it too.
- What the flow sends is untrusted input. Claude has an explicit tool allowlist, and UiPath access is read-only.
- The values of arguments are left out of the evidence. What Claude writes is filtered for personal data and known keys and tokens, but this is pattern matching, so it can miss things.
- Keep project repos private: their run logs, artifacts and issues hold fault data.

Details: [docs/SECURITY.md](docs/SECURITY.md).

## Change it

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
| [uipath-fault-triage](https://github.com/marcelocruzrpa/uipath-fault-triage) | The Maestro flow: decides what to do with a fault, starts the fix and asks for approval |
| **uipath-autofix** (this repo) | The GitHub Action: finds the cause and opens a pull request with the fix |

## License

[MIT](LICENSE)
