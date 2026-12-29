/** Text that runs with a clock: the app's frame loop writes it when it changed (tick.ts registerReadout), without a render. */
import { useEffect, useRef } from 'react';
import { registerReadout } from '@/engine/tick';

export function Readout({ read, className }: { read: () => string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null), latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    registerReadout(el, () => latest.current());
    return () => registerReadout(el, null);
  }, []);
  return <span ref={ref} className={className}>{read()}</span>;
}
