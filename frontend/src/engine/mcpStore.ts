/**
 * MCP state and the Settings › MCP helpers, kept free of engine imports so the
 * settings module can show the tab without pulling the engine in: a static
 * import of `engine/mcp` from `settings/settings.ts` closed an init-order cycle
 * (settings → mcp → lyrics → settings) that threw at load. The actions that need
 * the gateway import `./mcp` on demand.
 */
import { create } from 'zustand';
import { setMcpPrefs } from '@/persist/prefs';
import { log } from '@/log/log';

export interface McpRecent { t: number; tool: string; ok: boolean; ms: number; detail: string }
/** One connection to the gateway as the host lists it [0.41.0]: requests answered, in flight, how long it has been open. */
export interface McpClient { serial: number; name: string; requests: number; inFlight: number; connectedSec: number; lastRequestAgoSec: number | null }

export interface McpState {
  running: boolean; port: number; token: string; clients: number; requests: number; error: string;
  scriptPath: string; pythonPath: string; discoveryPath: string;
  /** discovery copies the host wrote this session, the locations it tries, and why a write failed */
  discoveryWritten: string[]; discoveryPaths: string[]; discoveryError: string;
  /** STRUKTURE_MCP_TOKEN / STRUKTURE_MCP_DEV set in the app's environment */
  envConfigured: boolean; envDev: boolean;
  /** the gateway's connections (one per model client that keeps its connection) [0.41.0] */
  clientList: McpClient[];
  /** published by engine/mcp once it has loaded: the tools a model is offered now (none a switch keeps back [0.64.0]), and the developer ones */
  toolNames: () => string[]; devToolNames: string[];
  recent: McpRecent[];
  rev: number;
}

export const useMcp = create<McpState>(() => ({
  running: false, port: 47410, token: '', clients: 0, requests: 0, error: '', scriptPath: '', pythonPath: '', discoveryPath: '',
  discoveryWritten: [], discoveryPaths: [], discoveryError: '', envConfigured: false, envDev: false, clientList: [],
  toolNames: () => [], devToolNames: [], recent: [], rev: 0,
}));

export const bumpMcp = (): void => useMcp.setState((s) => ({ rev: s.rev + 1 }));

/** The name of the client whose tool call runs now (mcp.ts sets it around tool.run) [0.61.0] - for a tool that names who
 * did what in its own LOG line (SHOTZ · Claude proposed …). '' when the client gave no name, null outside a call. */
let callingClient: string | null = null;
export function setMcpCalling(name: string | null): void { callingClient = name; }
export function mcpCallingName(): string | null { return callingClient; }

/** Claude Desktop / Claude Code / Codex configuration for the bundled MCP server. */
export function mcpConfigSnippets(dev = false, repo = 'C:\\path\\to\\STRUKTURE'): { desktopJson: string; claudeCode: string; codexToml: string; codexCli: string; command: string; genericJson: string; envPowershell: string; envCmd: string; envBash: string; rawTcp: string } {
  const st = useMcp.getState();
  const py = st.pythonPath || 'python';
  const script = st.scriptPath || 'strukture_mcp.py';
  const args = dev ? [script, '--dev', '--repo', repo] : [script];
  const name = dev ? 'strukture-dev' : 'strukture';
  const desktopJson = JSON.stringify({ mcpServers: { [name]: { command: py, args } } }, null, 2);
  const q = (s: string) => (/\s/.test(s) ? `"${s}"` : s);
  const claudeCode = `claude mcp add ${name} -- ${q(py)} ${args.map(q).join(' ')}`;
  // JSON string escaping also works for TOML basic strings, including Windows backslashes.
  const codexToml = `[mcp_servers.${name}]\ncommand = ${JSON.stringify(py)}\nargs = [${args.map((s) => JSON.stringify(s)).join(', ')}]`;
  const codexCli = `codex mcp add ${name} -- ${q(py)} ${args.map(q).join(' ')}`;
  // Cursor, Windsurf, Cline / Roo Code, Gemini CLI, LM Studio and most other clients read the same mcpServers shape
  const genericJson = desktopJson;
  const port = st.port || 47410;
  const token = st.token || '<token from Settings › MCP>';
  const envPowershell = `$env:STRUKTURE_MCP_PORT = '${port}'\n$env:STRUKTURE_MCP_TOKEN = '${token}'`;
  const envCmd = `set STRUKTURE_MCP_PORT=${port}\nset STRUKTURE_MCP_TOKEN=${token}`;
  const envBash = `export STRUKTURE_MCP_PORT=${port}\nexport STRUKTURE_MCP_TOKEN=${token}`;
  const rawTcp = `connect TCP 127.0.0.1:${port} and keep the connection: send one JSON line per request with an id of its own, read one JSON line per answer (matched by id):\n{"id":"1","token":"${token}","method":"tools/list","params":{}}\n{"id":"2","token":"${token}","method":"tools/call","params":{"name":"get_transport","arguments":{}}}`;
  return { desktopJson, claudeCode, codexToml, codexCli, command: `${q(py)} ${args.map(q).join(' ')}`, genericJson, envPowershell, envCmd, envBash, rawTcp };
}

export async function setMcpEnabled(on: boolean): Promise<void> {
  setMcpPrefs({ mcpEnabled: on });
  const m = await import('./mcp');
  if (on) await m.startMcp(); else await m.stopMcp();
  bumpMcp();
}

export async function setMcpPort(port: number): Promise<void> {
  setMcpPrefs({ mcpPort: port });
  if (useMcp.getState().running) { const m = await import('./mcp'); await m.stopMcp(); await m.startMcp(port); }
  bumpMcp();
}

export function setMcpDev(on: boolean): void {
  setMcpPrefs({ mcpDev: on });
  log('info', 'mcp', `developer tools ${on ? 'exposed to MCP clients (dev_state · dev_log · dev_eval)' : 'hidden'}`);
  bumpMcp();
}

/** FOLLOW THE MODEL: what a model writes comes into view — its panel opened or brought forward, the lane or cue selected. */
export function setMcpFollow(on: boolean): void {
  setMcpPrefs({ mcpFollow: on });
  log('info', 'mcp', `follow the model ${on ? 'on — what a model writes is brought into view' : 'off — model edits stay where they land'}`);
  bumpMcp();
}

/** EARSHOT [0.46.0]: models connected through the MCP may hear songs, stems and audio files (the earshot_* tools). */
export function setEarshotOn(on: boolean): void {
  setMcpPrefs({ earshot: on });
  log('info', 'mcp', on
    ? 'EARSHOT on — models can hear songs, stems and audio files (earshot_* tools); a client that listed its tools before re-lists them on reconnecting'
    : 'EARSHOT off — models can no longer hear audio (earshot_status still says how to switch it on)');
  bumpMcp();
}

export async function refreshMcpStatus(): Promise<void> {
  const m = await import('./mcp');
  await m.refreshMcpStatus();
}
