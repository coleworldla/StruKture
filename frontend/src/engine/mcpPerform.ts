/**
 * PERFORM over MCP [0.44.0]: BLACKOUT and PANIC as tools, so the WEB REMOTE's big buttons (and a model) go through the
 * MCP layer like every other write — one LOG line each, refused on a STANDBY (H3). PERFORM's own buttons are unchanged.
 */
import type { McpTool } from './mcp';
import { isBlackout, panic, toggleBlackout } from './perform';
import { useTransport } from './clock';

class PerformError extends Error {}

export const PERFORM_TOOLS: McpTool[] = [
  {
    name: 'perform',
    description: 'PERFORM\'s show buttons. action blackout with on: true holds every output at zero (BLACKOUT), on: false releases it; action panic stops the transport, zeroes every route and silences MIDI (PANIC); with a DJ deck, a live input or a plugin still streaming it switches BLACKOUT on too (blackout: true in the answer), released with action blackout, on: false. Both write a LOG line as the buttons do; a STANDBY computer refuses them.',
    inputSchema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['blackout', 'panic'] }, on: { type: 'boolean', description: 'blackout only: true holds the outputs at zero, false releases them' } },
      required: ['action'],
      additionalProperties: false,
    },
    run: (a) => {
      for (const k of Object.keys(a)) if (k !== 'action' && k !== 'on') throw new PerformError(`unknown argument: ${k}`);
      if (a.action === 'blackout') {
        if (typeof a.on !== 'boolean') throw new PerformError('blackout needs on: true or false');
        if (isBlackout() !== a.on) toggleBlackout();
        return { blackout: isBlackout() };
      }
      if (a.action === 'panic') {
        if (a.on !== undefined) throw new PerformError('panic takes no on');
        panic();
        return { panic: true, playing: useTransport.getState().playing, blackout: isBlackout() };
      }
      throw new PerformError('action is blackout or panic');
    },
  },
];
