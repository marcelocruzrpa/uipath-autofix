# UiPath Autofix

One fix Action for every UiPath project repo. A project repo holds only a short caller workflow; everything else lives here.

When a UiPath Orchestrator job faults, a flow or a person starts this Action with the job key. Claude Code diagnoses the fault and, when the cause is in the code, fixes it with the UiPath skills. The fixed project is built on Windows before anything is proposed. The result lands in that project's GitHub repo as a pull request, an issue, or just a note in the Actions run summary.

```
FaultTriage flow ──┐
any other flow   ──┼── workflow_dispatch ──▶ project repo (short caller workflow)
a person         ──┘                              │
                                                  ▼
   GitHub Actions (this reusable workflow)
   1 triage    gather evidence; take the caller's decision, or ask Jev: skip | investigate | fix, Sonnet | Opus
   2 claude    diagnose (uipath-troubleshoot) → apply the fix (the matching UiPath skill)
   3 validate  build the fixed project on Windows (uip rpa analyze + pack); one repair if it fails
   4 publish   check the patch → PR, issue, or a comment on the existing thread
```

It needs only GitHub Actions, an Anthropic key and the secrets in [docs/SETUP.md](docs/SETUP.md). There is no server or relay to host.

## How it works

1. **Start**: a flow that triages faults, such as FaultTriage, starts the project repo's workflow with the job key, its decision (`decided_action`, `decided_model`), and the error and logs it saw. A person can start the same workflow for any job key from the Actions tab.
2. **Triage** (`triage/`): logs in to UiPath with a read-only app, gathers the job, its logs and recent history, and removes personal data. When the caller already decided, that decision is used. Otherwise TypeSafe Jev is asked whether the fault needs a code change and which model should handle it (Sonnet for small fixes, Opus for complex ones). A fault that already has an open PR or issue only gets a comment.
3. **Claude Code**: runs in a job with no write access. It diagnoses the fault with the `uip` CLI and the `uipath-troubleshoot` skill. In fix mode it edits the project source using the UiPath skill that matches the project, such as `uipath-rpa` for XAML and coded workflows, `uipath-maestro-flow` for Maestro flows, or `uipath-agents` for agents. All the UiPath skills are installed, so any project type they cover can be fixed.
4. **Studio check**: builds every changed project with `uip rpa analyze` and `uip rpa pack` on a Windows runner. If that fails, Claude gets one attempt to repair the fix. A fix that still does not build never becomes a PR.
5. **Publish**: the only job that can write. It checks the patch, then opens a PR or an issue, or comments on the existing one.

Each UiPath project repo calls the reusable workflow (`.github/workflows/uipath-autofix.yml`) with a short caller (`templates/project-caller.yml`). The caller can also be run by hand for any job key, with the action and model overridden.

## Outcomes

| Decision | What you get |
|---|---|
| **skip**: no code fix needed | The routing table in the Actions run summary. Claude does not run. |
| **investigate**: uncertain, or recurring noise | An issue with Claude's diagnosis |
| **fix**: a code change is needed | A pull request with the fix, the diagnosis and the build result; an issue if the fix does not build |

The models and their turn and dollar caps are in `triage/policy.config.json`, with the thresholds for runs that ask Jev. The questions Jev answers are in `triage/src/questions.ts`. If Jev can't be reached, triage falls back to investigate with Sonnet.

## Layout

| Path | What |
|---|---|
| `triage/` | Evidence → Jev → decision, plus an eval harness and labeled fixtures |
| `scripts/` | CI steps: install tools, log in, gather evidence, run Claude, check and publish the patch |
| `prompts/`, `schemas/` | Claude Code prompts and output schemas for diagnose and fix |
| `.github/workflows/uipath-autofix.yml` | The reusable workflow |
| `.github/workflows/_validate.yml` | The Studio check on Windows, called by the one above |
| `templates/project-caller.yml` | The workflow to copy into each UiPath project repo |
| `docs/` | `SETUP.md` (one-time setup) and `SECURITY.md` (security model and data handling) |
| `worker/` | Not needed. An optional relay for starting runs straight from an Orchestrator webhook, see [its README](worker/README.md) |

## Setup

See [docs/SETUP.md](docs/SETUP.md). It covers the toolkit repo, the UiPath External Application, each project repo, and how a flow starts the Action.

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

- Everything a caller sends is treated as untrusted input.
- UiPath access is read-only.
- Claude runs with no write token and an explicit tool allowlist.
- Only the publish job can write, and it checks what git actually staged before opening a PR.
- Personal data is removed from the captured evidence, and everything published is scrubbed of credentials and personal data. PR review is the human gate.
- Fault data goes to Anthropic and GitHub, and to TypeSafe when Jev is asked. Artifacts are kept 14 days, so keep project repos private.

Details: [docs/SECURITY.md](docs/SECURITY.md).

## License

[MIT](LICENSE)
