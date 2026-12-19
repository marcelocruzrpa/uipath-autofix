# Working on uipath-autofix

How to change this repo, for people and coding agents. What the Action does: [README.md](README.md). Setup, costs and releases: [docs/SETUP.md](docs/SETUP.md).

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
