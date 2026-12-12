# UiPath Autofix

A faulted UiPath job becomes a pull request with a fix that builds.

This is the one fix Action for all UiPath project repos. Each project repo holds only a short caller workflow; the logic lives here. The **FaultTriage** Maestro flow starts it, and nothing else does.

```mermaid
flowchart TD
    O[Orchestrator job faults] --> F[FaultTriage flow decides]
    F -->|platform or credentials| T[Task for the owner]
    F -->|code fix| A
    subgraph A ["This Action, in the project repo"]
        direction LR
        A1[Triage] --> A2[Claude Code] --> A3[Windows build] --> A4[Publish]
    end
    A -->|the fix builds| P[Pull request, approved in Action Center]
    A -->|no working fix| I[Issue]
    A -->|already tracked| C[Comment]
```

## What you get

| Result | On GitHub | In the flow |
|---|---|---|
| The fix builds | A pull request with the root cause, the change, the build result and the cost | Asks the owner for approval, then merges |
| The fix does not build, or the cause is not in the code | An issue with the diagnosis and the reason | Ends |
| The fault already has an open PR or issue | A comment there. Claude does not run | Ends |

In our runs on a small RPA project, a fix took 5 to 10 minutes and about $0.30 with Sonnet. Most of the time is the Windows build.

## What it can fix

Projects with a `project.json`: XAML and coded workflows. The fix has to be in files of these types: `xaml`, `cs`, `vb`, `json`, `xml`, `config`, `csv`, `txt`, `md`.

Maestro flows, agents and other project types are not supported yet. A fault in such a repo gets a diagnosis in an issue, not a fix.

The build proves that the project compiles and packs. CI never runs the process, so the person who approves has to judge whether the behaviour is right.

## How it works

1. **Triage.** Reads the job, its logs and its recent history with a read-only UiPath app, and removes personal data. It records the flow's decision and checks whether the fault is already tracked. If the job cannot be read, the error and logs the flow sent are enough to go on.
2. **Claude Code.** Runs in a job with no write access. It finds the root cause with the `uipath-troubleshoot` skill, then edits the project with `uipath-rpa`. The edit phase has no shell.
3. **Studio check.** Builds each changed project with `uip rpa analyze` and `uip rpa pack`. If that fails, Claude gets one attempt to repair the fix.
4. **Publish.** The only job that can write. It checks every staged file before it opens the pull request.

## Add a project

1. Copy [`templates/project-caller.yml`](templates/project-caller.yml) to `.github/workflows/uipath-autofix.yml` in the project repo.
2. Add the `ANTHROPIC_API_KEY` secret. Add `UIPATH_CLIENT_ID`, `UIPATH_CLIENT_SECRET` and the variable `UIPATH_TENANT` so it can read the job.
3. Allow GitHub Actions to create pull requests, in the repo's Actions settings.
4. Tell the flow about the process: a `TriageProcess` row for the repo, and its owners in `SolutionTeamAssignee`, both in Data Fabric.

The full steps and the per-project settings are in [docs/SETUP.md](docs/SETUP.md). Those settings include an off switch, protected folders, a daily limit and draft pull requests.

## Security and data

- Everything the flow sends is treated as untrusted input. Claude has an explicit tool allowlist.
- UiPath access is read-only.
- Personal data is removed from the captured evidence, and published text is scrubbed of credentials and personal data. This is pattern matching, so it can miss things.
- The error and logs the flow sends appear unredacted in the GitHub run log.
- Fault data goes to Anthropic and GitHub. Artifacts are kept 14 days, so keep project repos private.

Details: [docs/SECURITY.md](docs/SECURITY.md).

## Repository

| Path | What |
|---|---|
| `.github/workflows/uipath-autofix.yml` | The reusable workflow |
| `.github/workflows/_validate.yml` | The Studio check on Windows |
| `templates/project-caller.yml` | The caller to copy into a project repo |
| `triage/` | Evidence, fault signature and decision. `models.json` holds the model ids and the turn and dollar caps |
| `scripts/` | The steps of the workflow, with their tests |
| `prompts/`, `schemas/` | What Claude is asked, and the shape of its answers |
| `docs/` | Setup and security |

```bash
npm install
npm run typecheck
npm test     # needs bash, git, and python3 or python
```

## License

[MIT](LICENSE)
