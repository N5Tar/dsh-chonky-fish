// Adapted from T3 Code v0.1.13 (MIT). See ../T3-LICENSE.txt.
export type SelectionActionPoint = { x: number; y: number };

export const SELECTION_MULTI_CLICK_INTERVAL_MS = 500;
const SELECTION_SCROLL_SETTLE_MS = 150;

export function resolveSelectionActionPosition(options: {
  bounds: { left: number; top: number; width: number; height: number };
  selectionRect: { right: number; bottom: number } | null;
  pointer: SelectionActionPoint | null;
  viewport: { width: number; height: number };
}): SelectionActionPoint {
  const { bounds, selectionRect, pointer, viewport } = options;
  const preferred = pointer ?? {
    x: selectionRect?.right ?? bounds.left + bounds.width - 140,
    y: selectionRect ? selectionRect.bottom + 4 : bounds.top + 12,
  };
  return {
    x: Math.max(
      8,
      Math.min(Math.max(bounds.left, preferred.x), bounds.left + bounds.width, viewport.width - 8),
    ),
    y: Math.max(
      8,
      Math.min(Math.max(bounds.top, preferred.y), bounds.top + bounds.height, viewport.height - 8),
    ),
  };
}

type SelectionRect = { left: number; top: number; right: number; bottom: number };

export function isSelectionRectVisible(rect: SelectionRect, clips: readonly SelectionRect[]) {
  let { left, top, right, bottom } = rect;
  for (const clip of clips) {
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }
  return right > left && bottom > top;
}

/**
 * Interactive popovers pass getActionElement to keep editing their fields from replacing the
 * captured source selection.
 */
export function observeSelectionActions({
  element,
  getActionElement,
  restoreAfterScroll = false,
  immediateMultiClick = false,
  onSelection,
  onDismiss,
}: {
  element: HTMLElement;
  getActionElement?: () => HTMLElement | null;
  restoreAfterScroll?: boolean;
  /**
   * Show double- and triple-click selections at once instead of waiting out the multi-click
   * interval. Their pointer is withheld so the action anchors below the selection, clear of
   * the spot where a following click lands.
   */
  immediateMultiClick?: boolean;
  onSelection: (pointer: SelectionActionPoint | null) => void;
  onDismiss: (reason: "interaction" | "cancel") => void;
}) {
  const document = element.ownerDocument;
  const view = document.defaultView!;
  let pointerDown = false;
  let gestureActive = false;
  let blurred = false;
  let dismissedRange: Range | null = null;
  let pointer: SelectionActionPoint | null = null;
  let timer: number | null = null;

  const isActionTarget = (target: EventTarget | null) =>
    target !== null && (getActionElement?.()?.contains(target as Node) ?? false);
  const currentRange = () => {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
    const range = selection.getRangeAt(0);
    return range.intersectsNode(element) ? range : null;
  };
  const wasDismissed = (range: Range) => !!dismissedRange &&
    range.startContainer === dismissedRange.startContainer && range.startOffset === dismissedRange.startOffset &&
    range.endContainer === dismissedRange.endContainer && range.endOffset === dismissedRange.endOffset;
  const canRestore = () => {
    if (blurred || pointerDown || gestureActive || isActionTarget(document.activeElement)) return false;
    const range = currentRange();
    return !!range && !wasDismissed(range);
  };
  const cancelPending = () => {
    if (timer !== null) view.clearTimeout(timer);
    timer = null;
  };
  const cancel = () => {
    cancelPending();
    pointerDown = gestureActive = false;
    pointer = null;
    dismissedRange = currentRange()?.cloneRange() ?? null;
  };
  const dismiss = () => {
    cancel();
    onDismiss("cancel");
  };
  const onContextMenu = () => {
    cancel();
    onDismiss("interaction");
  };
  const schedule = (delay: number) => {
    cancelPending();
    timer = view.setTimeout(() => {
      timer = null;
      onSelection(pointer);
    }, delay);
  };
  const onPointerDown = (event: PointerEvent) => {
    if (!event.isPrimary) return;
    blurred = false;
    if (isActionTarget(event.target)) return;
    cancel();
    pointerDown = event.button === 0;
    const inside = element.contains(event.target as Node);
    if (inside) onDismiss("interaction");
    else if (getActionElement?.()) onDismiss("cancel");
  };
  const onSelectionStart = (event: PointerEvent) => {
    if (!event.isPrimary) return;
    const target = event.target as Element | null;
    if (target?.closest("button, [role=button]")) return;
    gestureActive = event.button === 0 && !event.defaultPrevented;
    if (gestureActive) dismissedRange = null;
  };
  const onMouseUp = (event: MouseEvent) => {
    if (event.button !== 0) return;
    pointerDown = false;
    if (!gestureActive && isActionTarget(event.target)) return;
    if (!gestureActive && !canRestore()) return;
    gestureActive = false;
    const multiClick = event.detail >= 2;
    pointer = multiClick && immediateMultiClick ? null : { x: event.clientX, y: event.clientY };
    // A WKWebView can deliver a complete drag without ticking animation frames.
    // Capture its native selection on release. A late selectionchange refreshes it.
    cancelPending();
    if (multiClick && !immediateMultiClick) schedule(SELECTION_MULTI_CLICK_INTERVAL_MS);
    else onSelection(pointer);
  };
  const onPointerUp = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0) return;
    pointerDown = false;
    // Prefer mouseup for its click count, but don't leave a gesture pending
    // when WebKit suppresses the compatibility mouse event.
    if (gestureActive) {
      cancelPending();
      timer = view.setTimeout(() => {
        timer = null;
        onMouseUp(event);
      }, 0);
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (isActionTarget(event.target) && event.key !== "Escape") return;
    if (event.key === "Escape") {
      dismiss();
    } else if (!pointerDown && !gestureActive) {
      pointer = null;
    }
  };
  const onFocusIn = (event: FocusEvent) => {
    if (isActionTarget(event.target)) cancel();
    else if (!pointerDown && getActionElement?.()) dismiss();
  };
  // WebKit can keep a native selection through an interrupted gesture or
  // viewport change. Only an explicit dismissal suppresses that exact range.
  const onLayout = () => {
    if (pointerDown || gestureActive) return;
    cancelPending();
    pointer = null;
    onDismiss("cancel");
    if (canRestore()) schedule(SELECTION_SCROLL_SETTLE_MS);
  };
  const onScroll = () => {
    if (pointerDown || gestureActive) return;
    if (restoreAfterScroll) onLayout();
    else dismiss();
  };
  const onPointerCancel = () => {
    pointerDown = gestureActive = false;
    pointer = null;
    cancelPending();
    if (canRestore()) schedule(0);
  };
  const onMouseMove = (event: MouseEvent) => {
    // A release outside the web view may deliver neither up event.
    if (event.buttons !== 0) return;
    if (pointerDown) return onPointerCancel();
    // WebKit may keep the native selection without sending another selectionchange.
    // Recover only over the highlighted glyphs, not the gaps between lines.
    if (getActionElement?.() || !(event.target instanceof Node) || !element.contains(event.target) || !canRestore()) return;
    const { clientX: x, clientY: y } = event;
    const range = currentRange();
    if (!range || !Array.from(range.getClientRects()).some(
      rect => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
    )) return;
    cancelPending();
    pointer = { x, y };
    onSelection(pointer);
  };
  const onBlur = () => {
    blurred = true;
    onPointerCancel();
    onDismiss("cancel");
  };
  const onFocus = () => {
    blurred = false;
    if (canRestore()) schedule(0);
  };

  document.addEventListener("pointerdown", onPointerDown, true);
  element.addEventListener("pointerdown", onSelectionStart);
  view.addEventListener("pointerup", onPointerUp, true);
  view.addEventListener("mouseup", onMouseUp, true);
  view.addEventListener("mousemove", onMouseMove, true);
  view.addEventListener("pointercancel", onPointerCancel);
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("focusin", onFocusIn);
  element.addEventListener("contextmenu", onContextMenu, true);
  element.addEventListener("scroll", onScroll, true);
  view.addEventListener("blur", onBlur);
  view.addEventListener("focus", onFocus);
  view.addEventListener("resize", onLayout);

  return {
    wasDismissed,
    get dragging() {
      return gestureActive;
    },
    get pending() {
      return timer !== null;
    },
    cancel,
    selectionChanged() {
      if (isActionTarget(document.activeElement)) return;
      if (!canRestore()) {
        onDismiss("cancel");
      } else if (timer === null) {
        dismissedRange = null;
        schedule(0);
      }
    },
    dispose() {
      cancel();
      document.removeEventListener("pointerdown", onPointerDown, true);
      element.removeEventListener("pointerdown", onSelectionStart);
      view.removeEventListener("pointerup", onPointerUp, true);
      view.removeEventListener("mouseup", onMouseUp, true);
      view.removeEventListener("mousemove", onMouseMove, true);
      view.removeEventListener("pointercancel", onPointerCancel);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn);
      element.removeEventListener("contextmenu", onContextMenu, true);
      element.removeEventListener("scroll", onScroll, true);
      view.removeEventListener("blur", onBlur);
      view.removeEventListener("focus", onFocus);
      view.removeEventListener("resize", onLayout);
    },
  };
}
