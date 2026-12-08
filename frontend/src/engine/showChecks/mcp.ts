/** SHOW CHECK › MCP — the MCP server and its developer tools. [0.39.0] */
import type { ShowFix } from '../showCheckStore';
import type { CheckDef } from './types';

export const MCP_CHECKS: CheckDef[] = [
  {
    // read from useMcp as bootMcp keeps it (every 30 s and at most once a second after requests) — mcpStatus would rewrite the discovery file
    id: 'mcp-down', area: 'MCP', title: 'The MCP server is on, but models cannot reach it', severity: 'warning', reads: ['mcp'],
    gate: (c) => c.native && (c.mcp.enabled || c.mcp.envConfigured) && c.mcp.rev > 0,
    run: (c) => {
      const m = c.mcp;
      const fix: ShowFix = { label: 'OPEN SETTINGS › MCP', show: { settings: 'mcp' }, help: 'Open Settings › MCP: the MCP server switch, its port and whether the discovery file a model\'s helper reads was written.' };
      if (!m.running) {
        const why = m.error.trim() ? ` (${m.error.trim().slice(0, 80)})` : '';
        return { reason: 'down', detail: `The MCP server is switched on but not running${why}, so models cannot reach StruKture — another StruKture may own it, or its port is taken.`, fix };
      }
      // the host's own text stays in Settings › MCP: the detail says what it means
      if (m.discoveryWritten === 0 && m.discoveryError !== '') {
        return { reason: 'discovery', detail: `The MCP server runs${m.port ? ` on port ${m.port}` : ''}, but models cannot find it: the discovery file a model's helper reads was not written.`, fix };
      }
      return null;
    },
    // at boot the first status arrives before the server has started
    graceMs: 15000,
  },
  {
    // devToolsOn(): the Settings switch or STRUKTURE_MCP_DEV in the app's environment
    id: 'mcp-dev-tools', area: 'MCP', title: 'Developer tools are open to models', severity: 'info', reads: ['mcp'],
    gate: (c) => c.native && c.mcp.running,
    run: (c) => {
      const m = c.mcp;
      if (!m.dev && !m.envDev) return null;
      return {
        reason: m.envDev ? 'env' : 'switch',
        detail: `A connected model can run code inside StruKture (dev_eval). Switch developer tools off for the show unless you need them${m.envDev ? ' — they are set by the environment, so the app has no switch for them' : ''}.`,
        fix: {
          label: 'OPEN SETTINGS › MCP', show: { settings: 'mcp' },
          help: m.envDev
            ? 'Open Settings › MCP, where Developer tools in the app (under DEVELOPER MCP) shows them — STRUKTURE_MCP_DEV keeps them on until StruKture starts without it.'
            : 'Open Settings › MCP, where Developer tools in the app (under DEVELOPER MCP) switches dev_state, dev_log and dev_eval off.',
        },
      };
    },
  },
];
