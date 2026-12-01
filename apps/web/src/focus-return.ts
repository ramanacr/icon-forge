/**
 * Returns focus to the control that opened a dialog or preview. Browsers differ on the default: Safari (WebKit) does not
 * focus a button when it is clicked, so the page's focused element is the body when a dialog opens and the native
 * restore on close has nowhere to go. The invoking control is therefore recorded explicitly at open (the event's own
 * control, else the focused element) and focused again on close.
 */
const INTERACTIVE = 'button, a[href], input, select, textarea, summary, [tabindex]';

export class FocusReturn {
  private invoker: HTMLElement | null = null;

  /**
   * The control that opened something: the event's own control, else the focused element, else null. Call it
   * synchronously from the opening event handler, because `currentTarget` is only set while the handler runs.
   */
  static invokerOf(origin?: Event | null): HTMLElement | null {
    // Delegated listeners report the document as `currentTarget`; then the control is the nearest interactive ancestor of the target.
    const current = origin?.currentTarget;
    const hit = origin?.target instanceof Element ? origin.target.closest<HTMLElement>(INTERACTIVE) : null;
    const active = document.activeElement;
    const candidate = current instanceof HTMLElement ? current : hit ?? (active instanceof HTMLElement ? active : null);
    return candidate && candidate !== document.body && candidate !== document.documentElement ? candidate : null;
  }

  /** Record the invoker: an element from `invokerOf`, or the opening event itself. */
  capture(origin?: Event | HTMLElement | null): void {
    this.invoker = origin instanceof HTMLElement ? origin : FocusReturn.invokerOf(origin);
  }

  /**
   * Focus the recorded control if it is still in the page and enabled. With `onlyIfLost`, a focus that already moved to
   * another control (the user, or a command that was just run) is left alone. `defer` waits one task, for a close that
   * happens while the modal dialog still makes the page inert (an Escape `cancel` event). `instead` focuses another
   * control in place of the invoker, and `fallback` is used when the invoker is gone or disabled.
   */
  restore(options: { onlyIfLost?: boolean; defer?: boolean; instead?: () => HTMLElement | null; fallback?: () => HTMLElement | null } = {}): void {
    const target = this.invoker;
    if (!target) return;
    const run = (): void => {
      if (this.invoker !== target) return;
      this.invoker = null;
      const active = document.activeElement;
      // A control inside a dialog that has just closed still reports as focused until the browser's next focus fixup.
      const lost = !active || active === document.body || active === document.documentElement
        || active.closest('dialog')?.open === false;
      if (options.onlyIfLost && !lost) return;
      const usable = target.isConnected && !(target as HTMLButtonElement).disabled;
      const next = options.instead?.() ?? (usable ? target : options.fallback?.() ?? null);
      if (next && active !== next) next.focus({ preventScroll: true });
    };
    if (options.defer) setTimeout(run, 0); else run();
  }
}
