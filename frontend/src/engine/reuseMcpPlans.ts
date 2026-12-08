/** Opaque, bounded preview tokens. Data never comes back from a client as an executable plan. */
type PlanKind = 'generator' | 'move' | 'snapshot' | 'template';
interface Pending { kind: PlanKind; expires: number; apply: (allowOverLimit: boolean) => unknown }
const pending = new Map<string, Pending>();
const TTL = 5 * 60 * 1000;

export function holdMcpPlan<T extends object>(kind: PlanKind, data: unknown, summary: T, apply: Pending['apply']): T & { planId: string; prepared: true; expiresInSeconds: number } {
  if (new TextEncoder().encode(JSON.stringify(data)).byteLength > 8 * 1024 * 1024) throw new Error('preview exceeds the 8 MiB plan budget — use a smaller span');
  const now = Date.now();
  for (const [id, p] of pending) if (p.expires <= now) pending.delete(id);
  while (pending.size >= 10) pending.delete(pending.keys().next().value!);
  const planId = crypto.randomUUID();
  pending.set(planId, { kind, expires: now + TTL, apply });
  return { ...summary, planId, prepared: true, expiresInSeconds: TTL / 1000 };
}

export function applyMcpPlan(kind: PlanKind, planId: unknown, allowOverLimit: boolean): unknown {
  if (typeof planId !== 'string') throw new Error('planId must be the token returned by preview');
  const p = pending.get(planId);
  if (!p || p.expires <= Date.now()) { pending.delete(planId); throw new Error('preview expired — prepare it again'); }
  if (p.kind !== kind) throw new Error('preview kind does not match this tool');
  const result = p.apply(allowOverLimit);
  // A thrown refusal leaves the token usable; a stale or completed response consumes it.
  pending.delete(planId);
  return result;
}
