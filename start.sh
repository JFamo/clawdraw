#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$APP_DIR/.env.local"

die() {
  printf 'Clawdraw: %s\n' "$*" >&2
  exit 1
}

command -v node >/dev/null 2>&1 || die 'Node.js 22.12 or newer is required.'
node -e 'const [major,minor]=process.versions.node.split(".").map(Number);process.exit(major>22||major===22&&minor>=12?0:1)' \
  || die 'Node.js 22.12 or newer is required.'
if command -v pnpm >/dev/null 2>&1; then
  PNPM=(pnpm)
elif command -v corepack >/dev/null 2>&1; then
  PNPM=(corepack pnpm)
else
  die 'pnpm 11.25 (or Corepack) is required.'
fi

if [[ "${1:-}" == 'mcp' ]]; then
  MCP_WORKSPACE="$PWD"
  while [[ "$MCP_WORKSPACE" != '/' && ! -f "$MCP_WORKSPACE/.clawdraw/daemon.json" ]]; do MCP_WORKSPACE="$(dirname -- "$MCP_WORKSPACE")"; done
  [[ -f "$MCP_WORKSPACE/.clawdraw/daemon.json" ]] || MCP_WORKSPACE="$PWD"
  cd -- "$APP_DIR"
  exec node --import tsx "$APP_DIR/apps/cli/src/index.ts" mcp --workspace "$MCP_WORKSPACE"
fi

WORKSPACE="${1:-$PWD}"
[[ -d "$WORKSPACE" ]] || die "Workspace does not exist: $WORKSPACE"
WORKSPACE="$(cd -- "$WORKSPACE" && pwd)"

cd -- "$APP_DIR"
printf 'Preparing Clawdraw...\n'
"${PNPM[@]}" install --frozen-lockfile

if [[ ! -f apps/web/dist/index.html ]] || \
   [[ -n "$(find apps packages -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.css' -o -name '*.html' -o -name 'package.json' \) -newer apps/web/dist/index.html -print -quit 2>/dev/null)" ]]; then
  printf 'Building Clawdraw...\n'
  "${PNPM[@]}" build
fi

api_credentials=(ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN ANTHROPIC_BEARER_TOKEN OPENAI_API_KEY CODEX_API_KEY)
ignored_api_credentials=false
for name in "${api_credentials[@]}"; do
  if [[ -n "${!name:-}" ]]; then
    unset "$name"
    ignored_api_credentials=true
  fi
done
if [[ "$ignored_api_credentials" == true ]]; then
  printf 'Ignoring API credentials from the environment; Clawdraw is OAuth-only.\n'
fi
if [[ -f "$ENV_FILE" ]] && grep -Eq '^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_BEARER_TOKEN|OPENAI_API_KEY|CODEX_API_KEY)=' "$ENV_FILE"; then
  printf 'Ignoring legacy API credentials in %s; Clawdraw never reads or writes provider keys.\n' "$ENV_FILE"
fi

claude_ready=false
if command -v claude >/dev/null 2>&1; then
  claude_status="$(claude auth status --json 2>/dev/null || true)"
  if node -e 'try{const s=JSON.parse(process.argv[1]);process.exit(s.loggedIn===true&&s.authMethod==="oauth"&&s.apiProvider==="firstParty"?0:1)}catch{process.exit(1)}' "$claude_status"; then
    claude_ready=true
  else
    printf 'Claude requires subscription OAuth; opening the Claude.ai sign-in flow...\n'
    claude auth login --claudeai || true
    claude_status="$(claude auth status --json 2>/dev/null || true)"
    if node -e 'try{const s=JSON.parse(process.argv[1]);process.exit(s.loggedIn===true&&s.authMethod==="oauth"&&s.apiProvider==="firstParty"?0:1)}catch{process.exit(1)}' "$claude_status"; then
      claude_ready=true
    else
      printf 'Claude remains unavailable. Console/API authentication is not accepted.\n'
    fi
  fi
else
  printf 'Claude CLI is not installed; Claude sessions will be unavailable.\n'
fi

codex_ready=false
CODEX_BIN="$(command -v codex 2>/dev/null || true)"
if [[ -z "$CODEX_BIN" ]]; then
  for candidate in \
    '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex' \
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex' \
    "$HOME/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex" \
    "$HOME/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"; do
    if [[ -x "$candidate" ]]; then CODEX_BIN="$candidate"; break; fi
  done
fi
if [[ -n "$CODEX_BIN" ]]; then
  export PATH="$(dirname -- "$CODEX_BIN"):$PATH"
  codex_status="$("$CODEX_BIN" login status 2>&1 || true)"
  if [[ "$codex_status" == *'Logged in using ChatGPT'* ]]; then
    codex_ready=true
  else
    printf 'Codex requires ChatGPT OAuth; opening the sign-in flow...\n'
    "$CODEX_BIN" login || true
    codex_status="$("$CODEX_BIN" login status 2>&1 || true)"
    if [[ "$codex_status" == *'Logged in using ChatGPT'* ]]; then
      codex_ready=true
    else
      printf 'Codex remains unavailable. API-key authentication is not accepted.\n'
    fi
  fi
else
  printf 'Codex CLI is not installed; Codex sessions will be unavailable.\n'
fi

if [[ "$codex_ready" == true ]]; then
  if ! "$CODEX_BIN" mcp get clawdraw --json >/dev/null 2>&1; then
    printf 'Registering Clawdraw as a Codex MCP server...\n'
    "$CODEX_BIN" mcp add clawdraw -- "$APP_DIR/start.sh" mcp || printf 'Could not register Codex MCP; embedded sessions still retain drawing access.\n'
  fi
fi

if [[ "$claude_ready" != true && "$codex_ready" != true ]]; then
  die 'No OAuth provider is ready. Sign in with `claude auth login --claudeai` or `codex login`.'
fi

printf 'Launching Clawdraw for %s...\n' "$WORKSPACE"
exec "${PNPM[@]}" start open --workspace "$WORKSPACE"
