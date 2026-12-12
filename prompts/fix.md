Apply an approved fix to this UiPath project for the faulted job `{{JOB_KEY}}` of process `{{PROCESS_KEY}}`.

The approved diagnosis is in `.autofix/diagnose.json`. Read it first. Its `root_cause`, `evidence` and `proposed_changes` are the specification. A human reviews the resulting pull request before anything is merged.

Work out what kind of project the files belong to, and load the matching skill through the Skill tool for its conventions:

{{PROJECT_RULES}}

You have no shell here, so skip every step of a skill that runs a command (validate, build, refresh, decompile, pack, run, UI exploration). Edit the files directly, even where a skill says to go through its CLI. A CI job runs UiPath's own check on the project after you finish.

Rules:
1. Implement exactly the `proposed_changes`, as the smallest edit that does so. Make no refactors, no reformatting, no renames, and no changes to files the diagnosis does not name.
2. Keep every file well-formed, and keep ids, keys and existing attributes as they are. Do not add a DTD to XML.
3. Change dependencies only if a proposed change explicitly requires it.
4. If a proposed change cannot be applied as described (the file or snippet is not found, or it would contradict the code you see), do not improvise. Skip it and explain why in `caveats`.
5. Do not touch `.github/`, `.local/` or `.autofix/`, and do not run git.

Use `caveats` for what a reviewer must check by hand. The missing check on this runner is not a caveat: the CI job reports it.

Return the structured output, listing every file you changed.
