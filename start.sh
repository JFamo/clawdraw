#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
WORKSPACE="${1:-$PWD}"
ENV_FILE="$APP_DIR/.env.local"

die() {
  printf 'Clawdraw: %s\n' "$*" >&2
  exit 1
}

command -v node >/dev/null 2>&1 || die 'Node.js 22.12 or newer is required.'
node -e 'const [major,minor]=process.versions.node.split(".").map(Number);process.exit(major>22||major===22&&minor>=12?0:1)' \
  || die 'Node.js 22.12 or newer is required.'
[[ -d "$WORKSPACE" ]] || die "Workspace does not exist: $WORKSPACE"
WORKSPACE="$(cd -- "$WORKSPACE" && pwd)"

if command -v pnpm >/dev/null 2>&1; then
  PNPM=(pnpm)
elif command -v corepack >/dev/null 2>&1; then
  PNPM=(corepack pnpm)
else
  die 'pnpm 11.25 (or Corepack) is required.'
fi

cd -- "$APP_DIR"
printf 'Preparing Clawdraw...\n'
"${PNPM[@]}" install --frozen-lockfile

if [[ ! -f apps/web/dist/index.html ]] || \
   [[ -n "$(find apps packages -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.css' -o -name '*.html' -o -name 'package.json' \) -newer apps/web/dist/index.html -print -quit 2>/dev/null)" ]]; then
  printf 'Building Clawdraw...\n'
  "${PNPM[@]}" build
fi

umask 077
touch "$ENV_FILE"
chmod 600 "$ENV_FILE"

load_key() {
  local name="$1" value
  [[ -n "${!name:-}" ]] && return
  value="$(awk -v key="$name" 'index($0,key "=")==1 {sub(/^[^=]*=/, ""); value=$0} END {print value}' "$ENV_FILE")"
  [[ -z "$value" ]] || export "$name=$value"
}

save_key() {
  local name="$1" value="$2"
  printf '%s=%s\n' "$name" "$value" >> "$ENV_FILE"
  export "$name=$value"
}

prompt_key() {
  local name="$1" label="$2" value
  [[ -n "${!name:-}" ]] && return
  read -r -s -p "$label (leave blank to skip): " value
  printf '\n'
  [[ -z "$value" ]] || save_key "$name" "$value"
}

load_key ANTHROPIC_API_KEY
load_key OPENAI_API_KEY
prompt_key ANTHROPIC_API_KEY 'Anthropic API key for Claude'

codex_ready=false
if command -v codex >/dev/null 2>&1; then
  if codex login status >/dev/null 2>&1; then
    codex_ready=true
  else
    prompt_key OPENAI_API_KEY 'OpenAI API key for Codex'
    if [[ -n "${OPENAI_API_KEY:-}" ]]; then
      printf '%s' "$OPENAI_API_KEY" | codex login --with-api-key >/dev/null
      codex_ready=true
    else
      printf 'Codex is installed but not signed in. Run `codex login` to enable it.\n'
    fi
  fi
else
  printf 'Codex CLI is not installed; Codex sessions will be unavailable.\n'
fi

if [[ -z "${ANTHROPIC_API_KEY:-}" && "$codex_ready" != true ]]; then
  die 'No provider is configured. Add an Anthropic key or install and sign in to Codex.'
fi

printf 'Launching Clawdraw for %s...\n' "$WORKSPACE"
exec "${PNPM[@]}" start open --workspace "$WORKSPACE"
