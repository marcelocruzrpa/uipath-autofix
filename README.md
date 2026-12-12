# UiPath Autofix

One fix Action for every UiPath project repo. A project repo holds only a short caller workflow; everything else lives here.

When a UiPath Orchestrator job faults, the **FaultTriage** Maestro flow triages it. If the fault needs a code fix, the flow starts this Action in that project's repo. Claude Code diagnoses the fault and fixes it with the UiPath skills, the fixed project is built on Windows, and the result becomes a pull request. The flow then asks a person for approval in Action Center and merges it.

```
Orchestrator ── job.faulted ──▶ FaultTriage (Maestro flow)
                                  Jev and Gemini triage ──▶ platform task │ credentials task │ code fix
                                                                                                   │
                                                              workflow_dispatch to the project repo ▼
   GitHub Actions (this reusable workflow)
   1 triage    gather evidence, remove personal data, check for duplicates
   2 claude    diagnose (uipath-troubleshoot) → apply the fix (the matching UiPath skill)
   3 validate  build the fixed project on Windows (uip rpa analyze + pack); one repair if it fails
   4 publish   check the patch → PR, issue, or a comment on the existing thread
                                                                                                   │
FaultTriage ◀── finds the pull request ── approval in Action Center ── merge ◀─────────────────────┘
```

The flow is the only trigger, and it makes the decision: this Action does not ask again whether to fix or with which model.

## How it works

1. **Start**: FaultTriage starts the project repo's workflow with the job key, its decision (`decided_action`, `decided_model`), and the error and logs it saw.
2. **Triage** (`triage/`): logs in to UiPath with a read-only app, gathers the job, its logs and recent history, and removes personal data. It records the flow's decision. A fault that already has an open PR or issue only gets a comment.
3. **Claude Code**: runs in a job with no write access. It diagnoses the fault with the `uip` CLI and the `uipath-troubleshoot` skill. In fix mode it edits the project source using the UiPath skill that matches the project, such as `uipath-rpa` for XAML and coded workflows, `uipath-maestro-flow` for Maestro flows, or `uipath-agents` for agents. All the UiPath skills are installed, so any project type they cover can be fixed.
4. **Studio check**: builds every changed project with `uip rpa analyze` and `uip rpa pack` on a Windows runner. If that fails, Claude gets one attempt to repair the fix. A fix that still does not build never becomes a PR.
5. **Publish**: the only job that can write. It checks the patch, then opens a PR or an issue, or comments on the existing one.

Each UiPath project repo calls the reusable workflow (`.github/workflows/uipath-autofix.yml`) with a short caller (`templates/project-caller.yml`). The flow finds the repo in the `TriageProcess` entity in Data Fabric, by process key.

## Outcomes

| Result | What you get |
|---|---|
| The fix builds | A pull request with the fix, the diagnosis and the build result. The flow asks for approval. |
| The fix does not build, or the diagnosis finds no code fix | An issue with the diagnosis and the reason. The flow ends. |
| The fault is already tracked | A comment on the open PR or issue. Claude does not run, and the flow ends. |

The models and their turn and dollar caps are in `triage/policy.config.json`.

## Layout

| Path | What |
|---|---|
| `triage/` | Evidence, fault signature, decision record and model caps. It also holds a Jev triage of its own, which only runs when no decision is passed, so not with FaultTriage |
| `scripts/` | CI steps: install tools, log in, gather evidence, run Claude, check and publish the patch |
| `prompts/`, `schemas/` | Claude Code prompts and output schemas for diagnose and fix |
| `.github/workflows/uipath-autofix.yml` | The reusable workflow |
| `.github/workflows/_validate.yml` | The Studio check on Windows, called by the one above |
| `templates/project-caller.yml` | The workflow to copy into each UiPath project repo |
| `docs/` | `SETUP.md` (one-time setup) and `SECURITY.md` (security model and data handling) |

## Setup

See [docs/SETUP.md](docs/SETUP.md). It covers the toolkit repo, the UiPath External Application, each project repo, and how FaultTriage starts the Action.

## Develop

```bash
npm install
npm test            # unit and script tests (need bash and git; python3 or python for the XML checks)
npm run typecheck
TYPESAFE_API_KEY=... npm run eval -w triage -- --save eval/answers.json   # run the fixtures through Jev and record the answers
TYPESAFE_API_KEY=... npm run eval -w triage -- --update eval/answers.json # ask Jev only about new or changed fixtures
npm run eval -w triage -- --replay eval/answers.json                      # re-run the policy on recorded answers, no API calls
npm run build -w triage && node triage/dist/src/cli.js --evidence <raw dir> --project <repo> --dry-run
```

## Security and data

- Everything the flow sends is treated as untrusted input.
- UiPath access is read-only.
- Claude runs with no write token and an explicit tool allowlist.
- Only the publish job can write, and it checks what git actually staged before opening a PR.
- Personal data is removed from the captured evidence, and everything published is scrubbed of credentials and personal data. PR review is the human gate.
- This Action sends fault data to Anthropic and GitHub. Artifacts are kept 14 days, so keep project repos private.

Details: [docs/SECURITY.md](docs/SECURITY.md).

## License

[MIT](LICENSE)
