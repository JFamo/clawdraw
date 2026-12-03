export function mcpConfiguration(provider: string, command: string, args: string[]) {
  if (provider === 'claude' || provider === 'json') return JSON.stringify({mcpServers:{clawdraw:{type:'stdio',command,args}}},null,2);
  if (provider === 'codex') return `[mcp_servers.clawdraw]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n`;
  throw new Error('Usage: clawdraw config json|claude|codex');
}
