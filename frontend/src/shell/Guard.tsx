/**
 * A part of the interface that fails while it draws [0.64.0]. React takes the whole page down for one such error — the
 * top bar, every other panel, and with <App> the frame loop that feeds the outputs. Around each panel, menu and dialog, a
 * Guard keeps the rest as it is: a panel shows what failed and DRAW AGAIN, a menu (`quiet`) shows nothing. Either is tried
 * again by itself, soon and then further apart — what broke it is often a song on its way in — and the LOG has one line
 * when it fails and one when it is back.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { log } from '@/log/log';

const RETRY_MS = [1000, 5000, 30_000];
/** drawn this long without an error: the next one is a new failure, with a LOG line of its own */
const WELL_MS = 60_000;

interface Props { name: string; quiet?: boolean; children?: ReactNode }

export class Guard extends Component<Props, { error: string | null }> {
  state = { error: null as string | null };
  private tries = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  static getDerivedStateFromError(e: unknown): { error: string } {
    return { error: (e instanceof Error ? e.message : String(e)) || 'unknown error' };
  }

  componentDidCatch(e: unknown, info: ErrorInfo): void {
    if (!this.tries) log('error', 'interface', `${this.props.name} could not be drawn: ${this.state.error} — the show runs on, and it is drawn again by itself`, `${(e as Error)?.stack ?? ''}${info.componentStack ?? ''}`);
    this.wait(this.again, RETRY_MS[Math.min(this.tries++, RETRY_MS.length - 1)]);
  }

  componentDidUpdate(_: Props, was: { error: string | null }): void {
    if (was.error === null || this.state.error !== null) return;
    log('info', 'interface', `${this.props.name} is drawn again`);
    this.wait(() => { this.tries = 0; }, WELL_MS);
  }

  componentWillUnmount(): void { clearTimeout(this.timer); }

  private wait(then: () => void, ms: number): void { clearTimeout(this.timer); this.timer = setTimeout(then, ms); }
  private again = (): void => { this.setState({ error: null }); };

  render(): ReactNode {
    if (this.state.error === null) return this.props.children;
    if (this.props.quiet) return null;
    return (
      <div className="guard" role="alert">
        <b>{this.props.name} could not be drawn</b>
        <span>{this.state.error}</span>
        <div className="pinkbtn" role="button" onClick={this.again} data-help-title="DRAW AGAIN" data-help="Draw this part of the interface now. The show and its outputs run on meanwhile, and StruKture tries again by itself every half minute at the latest; the LOG has the error.">DRAW AGAIN</div>
      </div>
    );
  }
}
