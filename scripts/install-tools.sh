#!/usr/bin/env bash
# Install the pinned UiPath CLI and (optionally) Claude Code + the UiPath skills plugin.
#   WITH_CLAUDE=true|false   (default true)
#   WITH_RPA=true|false      (default false) the Studio commands, to build RPA projects on Windows
#   WITH_VALIDATORS=true|false (default false) the agent, Maestro and API workflow commands, to validate those projects
#   WITH_RUFF=true|false     (default false) ruff, to check Python projects
#   UIPATH_CLI_VERSION, UIPATH_TOOLS_VERSION, UIPATH_RPA_TOOL_VERSION, RUFF_VERSION, CLAUDE_CODE_VERSION  (pins; bump deliberately)
#
# An npm version pin alone does not hold for uip: the CLI updates itself and its tools on
# the first ordinary command of the day, installs a missing tool on first use, and loads
# tool packages from the nearest node_modules/@uipath above the current directory. So this
# script installs the tools up front, freezes the versions, and tells the rest of the job
# (through $GITHUB_ENV) to load tools from the global install only and install nothing.
set -euo pipefail

UIPATH_CLI_VERSION="${UIPATH_CLI_VERSION:-1.207.0}"
UIPATH_TOOLS_VERSION="${UIPATH_TOOLS_VERSION:-$UIPATH_CLI_VERSION}"
UIPATH_RPA_TOOL_VERSION="${UIPATH_RPA_TOOL_VERSION:-1.207.3}"   # released on its own patch line
RUFF_VERSION="${RUFF_VERSION:-0.17.7}"   # checks Python projects
CLAUDE_CODE_VERSION="${CLAUDE_CODE_VERSION:-2.1.330}"
WITH_CLAUDE="${WITH_CLAUDE:-true}"

# gather-evidence.sh and the diagnosis read jobs and traces with these two.
TOOLS=("orchestrator-tool@${UIPATH_TOOLS_VERSION}" "traces-tool@${UIPATH_TOOLS_VERSION}")
[[ "${WITH_VALIDATORS:-false}" == "true" ]] && TOOLS+=("agent-tool@${UIPATH_TOOLS_VERSION}" "maestro-tool@${UIPATH_TOOLS_VERSION}" "api-workflow-tool@${UIPATH_TOOLS_VERSION}")
[[ "${WITH_RPA:-false}" == "true" ]] && TOOLS+=("rpa-tool@${UIPATH_RPA_TOOL_VERSION}")

export UIPATH_CLI_DISABLE_VERSION_SYNC=1

echo "::group::Install @uipath/cli@${UIPATH_CLI_VERSION}"
npm install -g --no-fund --no-audit "@uipath/cli@${UIPATH_CLI_VERSION}"
# uip reports a failure on stdout, so it is shown when a call fails.
quiet() { local out; if ! out="$("$@" 2>&1)"; then echo "::error::'$*' failed"; echo "$out"; exit 1; fi; }
for tool in "${TOOLS[@]}"; do
  quiet uip tools install "@uipath/${tool}" --output json
done
uip tools list --output json --output-filter "[].{Name: Name, Version: Version}"

installed="$(uip --version)"
if [[ "$installed" != "$UIPATH_CLI_VERSION" ]]; then
  echo "::error::uip is ${installed}, expected the pinned ${UIPATH_CLI_VERSION}"
  exit 1
fi
echo "::endgroup::"

# For every later step in this job, including the commands the model runs.
tools_dir="$(npm root -g)/@uipath"
if [[ -n "${GITHUB_ENV:-}" ]]; then
  {
    echo "UIPATH_CLI_DISABLE_VERSION_SYNC=1"
    echo "UIPATH_CLI_DISABLE_AUTOINSTALL=1"
    echo "UIPATH_CLI_TOOLS_DIRS=${tools_dir}"
  } >> "$GITHUB_ENV"
fi

# Pins the CLI, the tools and the skills as they are now, so it runs after every install.
freeze() { quiet uip config freeze --output json; echo "uip configuration frozen"; }
if [[ "${WITH_RUFF:-false}" == "true" ]]; then quiet pipx install "ruff==${RUFF_VERSION}"; ruff --version; fi
if [[ "$WITH_CLAUDE" != "true" ]]; then freeze; exit 0; fi

echo "::group::Install Claude Code ${CLAUDE_CODE_VERSION}"
export DISABLE_AUTOUPDATER=1
npm install -g --no-fund --no-audit "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"
claude --version
bash "$(dirname "${BASH_SOURCE[0]}")/install-sandbox.sh"
echo "::endgroup::"

# The UiPath skills ship as a Claude Code plugin (uipath@uipath-marketplace); `uip skills
# install --agent claude` registers the marketplace and runs `claude plugin install` at
# user scope, so nothing is written into the project checkout. The skills are versioned
# on their own line and the CLI offers no way to pin them.
echo "::group::Install UiPath skills for Claude Code"
uip skills install --agent claude --output json
# Captured first: with pipefail, `grep -q` closing the pipe early can fail the listing.
plugins="$(claude plugin list 2>&1 || true)"
if ! grep -q "uipath@uipath-marketplace" <<<"$plugins"; then
  echo "::error::UiPath skills plugin (uipath@uipath-marketplace) is not installed"
  echo "$plugins"
  exit 1
fi
freeze
echo "::endgroup::"
