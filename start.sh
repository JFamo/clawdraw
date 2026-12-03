#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
die(){ printf 'Clawdraw: %s\n' "$*" >&2;exit 1; }

command -v node >/dev/null 2>&1||die 'Node.js 22.12 or newer is required.'
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||a===22&&b>=12?0:1)'||die 'Node.js 22.12 or newer is required.'
if command -v pnpm >/dev/null 2>&1;then PNPM=(pnpm);elif command -v corepack >/dev/null 2>&1;then PNPM=(corepack pnpm);else die 'pnpm or Corepack is required.';fi

if [[ "${1:-}" == mcp ]];then
  MCP_WORKSPACE="$PWD"
  while [[ "$MCP_WORKSPACE" != / && ! -f "$MCP_WORKSPACE/.clawdraw/daemon.json" ]];do MCP_WORKSPACE="$(dirname -- "$MCP_WORKSPACE")";done
  [[ -f "$MCP_WORKSPACE/.clawdraw/daemon.json" ]]||MCP_WORKSPACE="$PWD"
  cd -- "$APP_DIR"
  exec node --import tsx "$APP_DIR/apps/cli/src/index.ts" mcp --workspace "$MCP_WORKSPACE"
fi

if [[ "${1:-}" == config ]];then
  cd -- "$APP_DIR"
  exec node --import tsx "$APP_DIR/apps/cli/src/index.ts" config "${2:-json}"
fi

WORKSPACE="${1:-$PWD}"
[[ -d "$WORKSPACE" ]]||die "Workspace does not exist: $WORKSPACE"
WORKSPACE="$(cd -- "$WORKSPACE" && pwd)"
cd -- "$APP_DIR"
printf 'Preparing Clawdraw…\n'
"${PNPM[@]}" install --frozen-lockfile
if [[ ! -f apps/web/dist/index.html ]]||[[ -n "$(find apps packages -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.css' -o -name '*.html' -o -name 'package.json' \) -newer apps/web/dist/index.html -print -quit 2>/dev/null)" ]];then printf 'Building Clawdraw…\n';"${PNPM[@]}" build;fi

CODEX_BIN="$(command -v codex 2>/dev/null||true)"
if [[ -z "$CODEX_BIN" ]];then
  for candidate in \
    /Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex \
    /Applications/Codex.app/Contents/Resources/codex \
    /Applications/Codex.app/Contents/MacOS/codex;do
    if [[ -x "$candidate" ]];then CODEX_BIN="$candidate";break;fi
  done
fi
if [[ -n "$CODEX_BIN" ]];then
  if ! "$CODEX_BIN" mcp get clawdraw --json >/dev/null 2>&1;then printf 'Registering MCP with Codex…\n';"$CODEX_BIN" mcp add clawdraw -- "$APP_DIR/start.sh" mcp||printf 'Codex registration failed; run ./start.sh config codex for manual setup.\n';fi
fi
if command -v claude >/dev/null 2>&1;then
  if ! claude mcp get clawdraw >/dev/null 2>&1;then printf 'Registering MCP with Claude Code…\n';claude mcp add --scope user clawdraw -- "$APP_DIR/start.sh" mcp||printf 'Claude registration failed; run ./start.sh config claude for manual setup.\n';fi
fi

printf 'Launching Clawdraw for %s…\n' "$WORKSPACE"
exec "${PNPM[@]}" start open --workspace "$WORKSPACE"
