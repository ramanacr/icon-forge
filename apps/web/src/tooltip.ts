import { DOCUMENT } from '@angular/common';
import { DestroyRef, Directive, ElementRef, Injectable, effect, inject, input, untracked } from '@angular/core';
import { placeTooltip } from './tooltip-placement.js';

/**
 * Shared tooltip for icon-only controls (ADR-029 icon and label rule). One `role="tooltip"` element in the top layer serves every
 * `[ifTooltip]` host; the text is the same string as the control's `aria-label`, so the tooltip adds no second announcement.
 *
 * - Hover: shown after 400 ms, and kept while the pointer moves onto the tooltip itself (WCAG 1.4.13 hoverable; a transparent
 *   bridge covers the gap).
 * - Keyboard: shown at once on focus-visible, gone on blur.
 * - Touch: a 500 ms press shows it (the click that would follow the release is swallowed); it stays until the next touch elsewhere.
 * - Escape dismisses it without moving the pointer or the focus (1.4.13 dismissible, and the key does nothing else while it is shown).
 *   It stays dismissed until the pointer leaves or the focus moves.
 * - It is never time-limited while the pointer or the focus is on the control (persistent).
 */
const SHOW_DELAY = 400;
const HIDE_DELAY = 160;
const LONG_PRESS = 500;
const TOUCH_MOVE_SLOP = 10;
const TOUCH_MOUSE_GRACE = 900;

@Injectable({ providedIn: 'root' })
export class TooltipHost {
  private readonly doc = inject(DOCUMENT);
  private el: HTMLElement | null = null;
  private text!: HTMLElement;
  private keys!: HTMLElement;
  private current: IfTooltip | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | undefined;

  private readonly onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !this.current) return;
    event.preventDefault();
    event.stopPropagation();
    this.current.dismiss();
  };
  private readonly onPointerdown = (event: PointerEvent): void => {
    if (this.el?.contains(event.target as Node)) return;
    // A touch elsewhere dismisses a long-press tooltip; a mouse press keeps hover and focus rules (the control may be pressed while hovered).
    if (event.pointerType !== 'mouse') this.current?.release();
  };
  private readonly onScroll = (): void => this.current?.release();

  show(owner: IfTooltip, anchor: HTMLElement, text: string, keys: string): void {
    clearTimeout(this.hideTimer);
    if (this.current && this.current !== owner) this.current.forget();
    this.current = owner;
    const el = this.element();
    this.text.textContent = text;
    this.keys.textContent = keys;
    this.keys.hidden = !keys;
    if (!el.matches(':popover-open')) {
      try { el.showPopover(); } catch { /* no Popover API: the element is `display: block` through its class */ }
      el.dataset['open'] = 'true';
      this.doc.addEventListener('keydown', this.onKeydown, true);
      this.doc.addEventListener('pointerdown', this.onPointerdown, true);
      this.doc.addEventListener('scroll', this.onScroll, true);
    }
    const view = this.doc.defaultView!;
    const rect = anchor.getBoundingClientRect();
    const own = el.getBoundingClientRect();
    const placed = placeTooltip({ left: rect.left, top: rect.top, width: rect.width, height: rect.height }, { width: own.width, height: own.height }, { width: view.innerWidth, height: view.innerHeight });
    el.style.left = `${Math.round(placed.left)}px`;
    el.style.top = `${Math.round(placed.top)}px`;
    el.dataset['side'] = placed.side;
  }

  /** Hide after the grace period; the pointer reaching the tooltip cancels it. */
  scheduleHide(owner: IfTooltip): void {
    if (this.current !== owner) return;
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.hide(owner), HIDE_DELAY);
  }

  hide(owner: IfTooltip): void {
    if (this.current !== owner) return;
    clearTimeout(this.hideTimer);
    this.current = null;
    const el = this.el;
    if (!el) return;
    this.doc.removeEventListener('keydown', this.onKeydown, true);
    this.doc.removeEventListener('pointerdown', this.onPointerdown, true);
    this.doc.removeEventListener('scroll', this.onScroll, true);
    delete el.dataset['open'];
    try { el.hidePopover(); } catch { /* not open */ }
  }

  isShownFor(owner: IfTooltip): boolean { return this.current === owner && !!this.el && 'open' in this.el.dataset; }

  private element(): HTMLElement {
    if (this.el) return this.el;
    const el = this.doc.createElement('div');
    el.id = 'if-tooltip';
    el.className = 'if-tooltip';
    el.setAttribute('role', 'tooltip');
    el.setAttribute('popover', 'manual');
    this.text = this.doc.createElement('span');
    this.keys = this.doc.createElement('kbd');
    el.append(this.text, this.keys);
    el.addEventListener('mouseenter', () => clearTimeout(this.hideTimer));
    el.addEventListener('mouseleave', () => { if (this.current) this.scheduleHide(this.current); });
    this.doc.body.append(el);
    this.el = el;
    return el;
  }
}

@Directive({
  selector: '[ifTooltip]',
  host: {
    class: 'if-tooltip-host',
    '(mouseenter)': 'onMouseEnter()',
    '(mouseleave)': 'onMouseLeave()',
    '(focusin)': 'onFocusIn($event)',
    '(focusout)': 'onFocusOut()',
    '(pointerdown)': 'onPointerDown($event)',
    '(pointermove)': 'onPointerMove($event)',
    '(pointerup)': 'cancelPress()',
    '(pointercancel)': 'cancelPress()',
    '(contextmenu)': 'onContextMenu($event)',
  },
})
export class IfTooltip {
  /** The tooltip text; also the control's `aria-label`. */
  readonly text = input.required<string>({ alias: 'ifTooltip' });
  /** The keyboard shortcut shown after the text, for example `Ctrl+Z`. */
  readonly keys = input('', { alias: 'ifTooltipKeys' });

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly tooltips = inject(TooltipHost);
  private showTimer: ReturnType<typeof setTimeout> | undefined;
  private pressTimer: ReturnType<typeof setTimeout> | undefined;
  private hovering = false;
  private focused = false;
  private dismissed = false;
  private pressStart: { x: number; y: number } | null = null;
  private lastTouch = 0;
  private swallowClick: ((event: Event) => void) | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => { clearTimeout(this.showTimer); clearTimeout(this.pressTimer); this.tooltips.hide(this); });
    // A toggle changes its own label while its tooltip is open (Hide Rectangle -> Show Rectangle): the open tooltip follows.
    effect(() => {
      const text = this.text();
      const keys = this.keys();
      untracked(() => { if (this.tooltips.isShownFor(this)) this.tooltips.show(this, this.anchor(), text, keys); });
    });
  }

  /** `star-button` wraps a native button; the box and the focus ring belong to the button. */
  private anchor(): HTMLElement { return this.host.querySelector<HTMLElement>('button, input, select') ?? this.host; }

  private reveal(): void {
    if (this.dismissed || !this.text()) return;
    this.tooltips.show(this, this.anchor(), this.text(), this.keys());
  }

  onMouseEnter(): void {
    if (Date.now() - this.lastTouch < TOUCH_MOUSE_GRACE) return; // the compatibility mouse events that follow a touch
    this.hovering = true;
    this.dismissed = false; // entering again after Escape counts as a new hover
    clearTimeout(this.showTimer);
    this.showTimer = setTimeout(() => this.reveal(), SHOW_DELAY);
  }

  onMouseLeave(): void {
    this.hovering = false;
    this.dismissed = this.focused && this.dismissed;
    clearTimeout(this.showTimer);
    if (!this.focused) this.tooltips.scheduleHide(this);
  }

  onFocusIn(event: FocusEvent): void {
    const target = event.target as HTMLElement;
    let visible = true;
    try { visible = target.matches(':focus-visible'); } catch { /* old engine: treat as keyboard focus */ }
    if (!visible) return; // a pointer press focuses the button, but hover and touch already cover that
    this.focused = true;
    this.dismissed = false;
    clearTimeout(this.showTimer);
    this.reveal();
  }

  onFocusOut(): void {
    this.focused = false;
    this.dismissed = this.hovering && this.dismissed;
    if (!this.hovering) this.tooltips.hide(this);
  }

  onPointerDown(event: PointerEvent): void {
    if (event.pointerType === 'mouse') { clearTimeout(this.showTimer); return; }
    this.lastTouch = Date.now();
    clearTimeout(this.showTimer);
    this.pressStart = { x: event.clientX, y: event.clientY };
    clearTimeout(this.pressTimer);
    this.pressTimer = setTimeout(() => this.longPress(), LONG_PRESS);
  }

  onPointerMove(event: PointerEvent): void {
    if (!this.pressStart) return;
    if (Math.hypot(event.clientX - this.pressStart.x, event.clientY - this.pressStart.y) > TOUCH_MOVE_SLOP) this.cancelPress();
  }

  cancelPress(): void { clearTimeout(this.pressTimer); this.pressStart = null; }

  onContextMenu(event: Event): void {
    if (this.tooltips.isShownFor(this) && Date.now() - this.lastTouch < 5_000) event.preventDefault(); // the long-press menu would cover the tooltip
  }

  private longPress(): void {
    this.pressStart = null;
    this.dismissed = false;
    this.reveal();
    // The release that ends the press must not activate the button whose label was just read.
    const swallow = (event: Event): void => { event.stopPropagation(); event.preventDefault(); this.host.removeEventListener('click', swallow, true); this.swallowClick = null; };
    if (this.swallowClick) this.host.removeEventListener('click', this.swallowClick, true);
    this.swallowClick = swallow;
    this.host.addEventListener('click', swallow, true);
    setTimeout(() => { if (this.swallowClick === swallow) { this.host.removeEventListener('click', swallow, true); this.swallowClick = null; } }, 700);
  }

  /** Escape: hidden, and kept hidden until the pointer leaves or the focus moves. */
  dismiss(): void { this.dismissed = true; clearTimeout(this.showTimer); this.tooltips.hide(this); }

  /** A touch elsewhere, a scroll: hide and reset. */
  release(): void { this.hovering = false; this.focused = false; this.tooltips.hide(this); }

  /** Another control took the shared tooltip. */
  forget(): void { clearTimeout(this.showTimer); }
}
