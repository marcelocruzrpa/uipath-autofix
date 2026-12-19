#!/usr/bin/env bash
# Install what Claude Code needs to run the model's commands in its sandbox: bubblewrap and socat.
# Without bubblewrap Claude does not start. Without socat every command fails, the `uip` ones
# included, and the result of the run does not show it. GitHub's Ubuntu image has no socat.
#   env: RUNNER_ENVIRONMENT (set by the runner). Only a GitHub-hosted runner is changed, because it
#        is thrown away after the job. On your own runner, install both once: see docs/SETUP.md.
set -euo pipefail
[[ "$(uname -s)" == "Linux" ]] || exit 0

missing() {
  command -v bwrap >/dev/null || echo bubblewrap
  command -v socat >/dev/null || echo socat
}

if [[ "${RUNNER_ENVIRONMENT:-}" == "github-hosted" ]]; then
  mapfile -t packages < <(missing)
  if (( ${#packages[@]} )); then
    # A failure is reported below, not fatal: without socat alone, Claude can still use the evidence
    # that was collected before, and without both the fault still has to end in an issue.
    { sudo apt-get update -qq && sudo apt-get install -y -qq --no-install-recommends "${packages[@]}"; } || true
  fi
  # Ubuntu can forbid the user namespaces that bubblewrap works with.
  setting=kernel.apparmor_restrict_unprivileged_userns
  if [[ -e "/proc/sys/${setting//.//}" ]]; then sudo sysctl -qw "$setting=0" || true; fi
fi

left="$(missing)"
if [[ "$left" == *bubblewrap* ]]; then
  echo "::error title=Claude cannot start::bubblewrap is missing on this runner, so there will be no diagnosis. See docs/SETUP.md, section Test."
elif [[ -n "$left" ]]; then
  echo "::warning title=Claude cannot run commands::socat is missing on this runner, so the diagnosis has only the evidence that was collected before. See docs/SETUP.md, section Test."
else
  echo "sandbox: $(bwrap --version), socat installed"
fi
