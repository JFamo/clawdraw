# Troubleshooting

- Run from the project you want drawings stored in: `./start.sh /path/to/project`.
- If an agent cannot see the server, restart the agent after registration and inspect
  config with `codex mcp get clawdraw --json` or `claude mcp get clawdraw`.
- For another client, run `./start.sh config json` and copy the `clawdraw` entry.
- A revision conflict means the drawing changed: call `read_drawing`, then retry once.
- After an unclean crash, remove `.clawdraw/write.lock` only when no Clawdraw process
  is running.
