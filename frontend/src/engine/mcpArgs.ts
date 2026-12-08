/**
 * The JSON-schema helpers of the MCP tools and their one argument guard [0.41.0] — shared by mcp.ts, mcpLanes.ts and
 * mcpUnreal.ts (mcpNotch.ts keeps its own copies). No imports: a tool module may load this without the engine.
 */

/** An object schema: these properties, these required, nothing else. */
export const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
export const str = (description: string) => ({ type: 'string', description });
export const num = (description: string) => ({ type: 'number', description });
export const bool = (description: string) => ({ type: 'boolean', description });

/** Refuse an argument the tool does not take: `unknown argument: <k>`. */
export function only(a: Record<string, unknown>, allowed: readonly string[]): void {
  for (const k of Object.keys(a)) if (!allowed.includes(k)) throw new Error(`unknown argument: ${k}`);
}
