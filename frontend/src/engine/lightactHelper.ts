/**
 * The bundled LightAct helper, reached through the native bridge (LightActExportService):
 * a job folder, the request, progress by polling, the result as a file. Large data never rides a
 * bridge completion — the staged package goes into the job folder through the file store, and
 * result.json comes back through the file route (persist/fsNative.ts reads big files that way).
 *
 * The interpreter: the stem engine's private Python when it is installed, else whatever `python`
 * the machine has (STRUKTURE_HELPER_PYTHON overrides). The helper is standard library only.
 */
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';
import { fs, join } from '@/persist/fs';
import { useStemEngine } from './stemEngine';
import { HelperError, type HelperRunner, type HelperRunOptions } from './lightactJob';
import type { ExportErrorCode } from './lightactTypes';

interface NativeStatus { ok: boolean; available?: boolean; python?: string; reason?: string; error?: string }
interface NativeJob { ok: boolean; jobId?: string; dir?: string; error?: string }
interface NativeJobStatus { ok: boolean; state?: 'created' | 'running' | 'done' | 'failed' | 'cancelled'; progress?: number; stage?: string; message?: string; resultPath?: string; output?: string; error?: string }
interface HelperAnswer<T> { ok: boolean; result?: T; error?: { code: ExportErrorCode; message: string; detail?: Record<string, unknown> } }

const POLL_MS = 120;

/** The stem engine's interpreter when that environment is ready; '' lets the host fall back to the machine's python. */
export function preferredPython(): string {
  const s = useStemEngine.getState();
  return s.state === 'ready' && s.pythonPath ? s.pythonPath : '';
}

export const nativeHelper: HelperRunner = {
  async available() {
    if (!isNative() || !hasNativeFunction('lightactJobStart')) return { ok: false, reason: 'The LIGHTACT BRIDGE runs inside the StruKture desktop app.' };
    try {
      const s = await invoke<NativeStatus>('lightactHelperStatus', [preferredPython()]);
      return s.available ? { ok: true } : { ok: false, reason: s.reason || s.error || 'The LightAct helper is not available.' };
    } catch (e) { return { ok: false, reason: (e as Error).message }; }
  },

  async readText(path: string) { return fs().readText(path); },

  async run<T>(request: Record<string, unknown>, o: HelperRunOptions = {}): Promise<T> {
    if (!isNative()) throw new HelperError('HELPER_UNAVAILABLE', 'The LIGHTACT BRIDGE runs inside the StruKture desktop app.');
    const job = await invoke<NativeJob>('lightactJobCreate', []);
    if (!job.ok || !job.jobId || !job.dir) throw new HelperError('HELPER_UNAVAILABLE', job.error || 'Could not create a helper job.');
    for (const [name, text] of Object.entries(o.files ?? {})) await fs().writeText(join(job.dir, name), text);
    const started = await invoke<NativeJob>('lightactJobStart', [job.jobId, request, preferredPython()]);
    if (!started.ok) throw new HelperError('HELPER_UNAVAILABLE', started.error || 'The LightAct helper could not be started.');
    const cancel = () => { void invoke('lightactJobCancel', [job.jobId]).catch(() => undefined); };
    o.signal?.addEventListener('abort', cancel);
    try {
      let last = '';
      for (;;) {
        const s = await invoke<NativeJobStatus>('lightactJobStatus', [job.jobId]);
        if (!s.ok) throw new HelperError('INTERNAL', s.error || 'The helper job disappeared.');
        const key = `${s.stage}|${s.progress}|${s.message}`;
        if (s.state === 'running' && key !== last) { last = key; o.onProgress?.({ progress: s.progress ?? 0, stage: s.stage ?? '', message: s.message ?? '' }); }
        if (s.state === 'done' && s.resultPath) {
          const answer = JSON.parse(await fs().readText(s.resultPath)) as HelperAnswer<T>;
          if (answer.ok) return answer.result as T;
          throw new HelperError(answer.error?.code ?? 'INTERNAL', answer.error?.message ?? 'The helper refused the request.', answer.error?.detail ?? {});
        }
        if (s.state === 'cancelled') throw new HelperError('CANCELLED', 'Cancelled.');
        if (s.state === 'failed') throw new HelperError('HELPER_UNAVAILABLE', s.message || 'The LightAct helper failed to run.', { output: s.output });
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
    } finally { o.signal?.removeEventListener('abort', cancel); }
  },
};

/** Start LightAct on a generated copy. A separate, explicit action: never closes a running show, never plays. */
export async function openInLightAct(lightactExe: string, projectPath: string): Promise<{ ok: boolean; error?: string }> {
  if (!isNative()) return { ok: false, error: 'Opening LightAct works inside the desktop app.' };
  try { return await invoke<{ ok: boolean; error?: string }>('lightactOpenProject', [lightactExe, projectPath]); } catch (e) { return { ok: false, error: (e as Error).message }; }
}
