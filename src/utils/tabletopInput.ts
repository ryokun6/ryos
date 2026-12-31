import type { Editor } from "@tiptap/core";
import { hasToggleModifier } from "./selection";

function isField(node: EventTarget | null): node is HTMLElement {
  return node instanceof HTMLElement && (
    node.isContentEditable || node instanceof HTMLTextAreaElement ||
    (node instanceof HTMLInputElement && /^(text|email|search|url|tel|number)$/.test(node.type))
  );
}

function fieldAt(target: Element) {
  const host = target.closest<HTMLElement>("input,textarea,[contenteditable]");
  return isField(host) ? host : null;
}

function tiptap(host: HTMLElement) {
  const editor = (host as HTMLElement & { editor?: Editor }).editor;
  return editor?.isEditable && !editor.isDestroyed && editor.view.dom === host ? editor : null;
}

function pointIn(host: HTMLElement, x: number, y: number) {
  const point = document.caretPositionFromPoint?.(x, y);
  if (point && host.contains(point.offsetNode)) return { node: point.offsetNode, offset: point.offset };
  const range = document.caretRangeFromPoint?.(x, y);
  if (range && host.contains(range.startContainer)) return { node: range.startContainer, offset: range.startOffset };
  return null;
}

type Control = HTMLInputElement | HTMLTextAreaElement;

function controlOffset(field: Control, x: number, y: number) {
  if (!field.value) return 0;
  const point = pointIn(field, x, y);
  if (point) return point.offset;
  // Older WebKit hides the control's internal text. Hit-test the same text
  // laid out at its scrolled position, without ever mirroring passwords.
  const rect = field.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const style = window.getComputedStyle(field);
  const mirror = document.createElement("div");
  mirror.setAttribute("aria-hidden", "true");
  const single = field instanceof HTMLInputElement;
  Object.assign(mirror.style, {
    position: "fixed", zIndex: "2147483647", opacity: "0", overflow: "hidden",
    left: `${rect.left + field.clientLeft}px`, top: `${rect.top + field.clientTop}px`,
    width: `${field.clientWidth}px`, height: `${field.clientHeight}px`, boxSizing: "border-box",
    font: style.font, letterSpacing: style.letterSpacing, padding: style.padding,
    textIndent: style.textIndent, textAlign: style.textAlign, direction: style.direction,
    lineHeight: style.lineHeight, whiteSpace: single ? "pre" : style.whiteSpace,
    overflowWrap: style.overflowWrap, tabSize: style.tabSize, userSelect: "text",
  });
  mirror.textContent = field.value + "\u200b";
  document.documentElement.append(mirror);
  try {
    mirror.scrollLeft = field.scrollLeft;
    mirror.scrollTop = field.scrollTop;
    const hit = pointIn(mirror, x, single ? rect.top + rect.height / 2 : y);
    return hit ? Math.min(hit.offset, field.value.length) : null;
  } finally {
    mirror.remove();
  }
}

type Endpoint = { node: Node; offset: number };
function selectText(host: HTMLElement, anchor: Endpoint, head: Endpoint) {
  if (!host.contains(anchor.node) || !host.contains(head.node)) return;
  const editor = tiptap(host);
  if (editor) {
    // Synchronize the model now, before a focus update or the next key can
    // overwrite the DOM selection (selectionchange is asynchronous).
    const from = editor.view.posAtDOM(anchor.node, anchor.offset);
    const to = editor.view.posAtDOM(head.node, head.offset);
    editor.commands.setTextSelection({ from, to });
  } else {
    window.getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
  }
}

function beginSelection(host: HTMLElement, x: number, y: number) {
  if (host instanceof HTMLInputElement || host instanceof HTMLTextAreaElement) {
    if (host.selectionStart == null) return;
    const anchor = controlOffset(host, x, y);
    if (anchor == null) return;
    host.setSelectionRange(anchor, anchor);
    return (x: number, y: number) => {
      const head = controlOffset(host, x, y);
      if (head != null) host.setSelectionRange(Math.min(anchor, head), Math.max(anchor, head),
        head < anchor ? "backward" : "forward");
    };
  }
  const anchor = pointIn(host, x, y);
  if (!anchor) return;
  selectText(host, anchor, anchor);
  return (x: number, y: number) => {
    const head = pointIn(host, x, y);
    if (head) selectText(host, anchor, head);
  };
}

function saveSelection(host: HTMLElement) {
  if (host instanceof HTMLInputElement || host instanceof HTMLTextAreaElement) {
    const { selectionStart, selectionEnd, selectionDirection } = host;
    if (selectionStart == null || selectionEnd == null) return;
    return () => host.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? "none");
  }
  const selection = window.getSelection();
  if (!selection?.anchorNode || !selection.focusNode) return;
  const anchor = { node: selection.anchorNode, offset: selection.anchorOffset };
  const head = { node: selection.focusNode, offset: selection.focusOffset };
  return () => selectText(host, anchor, head);
}

function moveCaret(node: HTMLElement, event: KeyboardEvent) {
  const { key, shiftKey, metaKey, altKey } = event;
  const back = /Left|Up/.test(key);
  const vertical = /Up|Down/.test(key);
  if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) ||
      node.selectionStart == null || node.selectionEnd == null) {
    const unit = metaKey ? (vertical ? "documentboundary" : "lineboundary") :
      vertical ? "line" : altKey ? "word" : "character";
    window.getSelection()?.modify(shiftKey ? "extend" : "move", back ? "backward" : "forward", unit);
    return;
  }

  const { selectionStart: start, selectionEnd: end, value } = node;
  const reverse = node.selectionDirection === "backward";
  const anchor = reverse ? end : start;
  let p = reverse ? start : end;
  if (vertical && !metaKey) {
    const line = value.slice(0, p).lastIndexOf("\n") + 1;
    const next = value.indexOf("\n", p) + 1;
    if (back && !line) p = 0;
    else if (!back && !next) p = value.length;
    else {
      const dest = back ? value.slice(0, line - 1).lastIndexOf("\n") + 1 : next;
      const limit = value.indexOf("\n", dest);
      p = Math.min(dest + p - line, limit < 0 ? value.length : limit);
    }
  } else if (metaKey) p = back ? 0 : value.length;
  else if (altKey) {
    const word = back ? value.slice(0, p).match(/\S*\s*$/) : value.slice(p).match(/^\s*\S*/);
    p += (back ? -1 : 1) * (word?.[0].length ?? 0);
  } else if (start !== end && !shiftKey) p = back ? start : end;
  else p += back ? -1 : 1;
  p = Math.max(0, Math.min(value.length, p));
  if (shiftKey) node.setSelectionRange(Math.min(anchor, p), Math.max(anchor, p), p < anchor ? "backward" : "forward");
  else node.setSelectionRange(p, p);
}

// Give ryOS shortcut handlers first refusal. WebKit doesn't perform the default
// edit for untrusted key events; execCommand preserves undo and input events.
function defaultEdit(node: HTMLElement, event: KeyboardEvent) {
  const { key, shiftKey } = event;
  const command = hasToggleModifier(event);
  const edit = (name: string, text?: string) => document.execCommand(name, false, text);
  if (command && key.toLowerCase() === "a") edit("selectAll");
  else if (command && key.toLowerCase() === "z") edit(shiftKey ? "redo" : "undo");
  else if (key.startsWith("Arrow")) moveCaret(node, event);
  else if (!command) {
    if (key === "Backspace") edit("delete");
    else if (key === "Enter") {
      if (node instanceof HTMLInputElement) node.form?.requestSubmit();
      else if (node.isContentEditable) edit(shiftKey ? "insertLineBreak" : "insertParagraph");
      else edit("insertText", "\n");
    } else if (key === "Tab") edit("insertText", "\t");
    else if (key.length === 1) {
      const editor = tiptap(node);
      // Use one model transaction even when replacement joins two paragraphs.
      if (editor && !editor.state.selection.$from.sameParent(editor.state.selection.$to)) {
        editor.view.dispatch(editor.state.tr.insertText(key).scrollIntoView());
      } else edit("insertText", key);
    }
  }
}

function scroll(target: Element, wheel: WheelEvent) {
  const { deltaX, deltaY } = wheel;
  for (let n: Element | null = target; n; n = n.parentElement) {
    const style = window.getComputedStyle(n);
    if ((deltaY && n.scrollHeight > n.clientHeight && /auto|scroll/.test(style.overflowY)) ||
        (deltaX && n.scrollWidth > n.clientWidth && /auto|scroll/.test(style.overflowX))) {
      const { scrollLeft, scrollTop } = n;
      if (target.dispatchEvent(wheel) && n.scrollLeft === scrollLeft && n.scrollTop === scrollTop) {
        n.scrollBy(deltaX, deltaY);
      }
      break;
    }
  }
}

/** One active native tabletop session. Dispose before switching layouts. */
export function createTabletopInput(_scale: number) {
  let disposed = false;
  let systemEnabled = false;
  let recovery: number | undefined;
  let editing: HTMLElement | null = null;
  let oldMode: string | null = null;

  function restore() {
    if (editing?.getAttribute("inputmode") === "none") {
      if (oldMode == null) editing.removeAttribute("inputmode");
      else editing.setAttribute("inputmode", oldMode);
    }
    editing = null;
  }

  function prepare(node: EventTarget | null) {
    if (systemEnabled || node === editing) return;
    restore();
    if (!isField(node)) return;
    editing = node;
    oldMode = node.getAttribute("inputmode");
    node.setAttribute("inputmode", "none");
  }

  function focus(event: FocusEvent) {
    if (event.target instanceof Element) prepare(fieldAt(event.target));
  }
  function blur(event: FocusEvent) {
    if (event.target === editing) restore();
  }
  function touch(event: PointerEvent) {
    if (event.target instanceof Element) {
      const host = fieldAt(event.target);
      if (host) prepare(host);
    }
  }

  function system(enabled: boolean) {
    if (disposed || enabled === systemEnabled) return;
    systemEnabled = enabled;
    window.clearTimeout(recovery);
    if (enabled) {
      const input = editing;
      const reselect = input && saveSelection(input);
      restore();
      input?.blur();
      input?.focus();
      if (input === document.activeElement) reselect?.();
      return;
    }
    const node = document.activeElement;
    if (!isField(node)) return;
    // WebKit coalesces synchronous blur/focus. Let iOS end the keyboard
    // session before reclaiming focus, unless the user moved elsewhere.
    const reselect = saveSelection(node);
    node.blur();
    recovery = window.setTimeout(() => {
      if (disposed || systemEnabled || !node.isConnected || !isField(node) || document.activeElement !== document.body) return;
      prepare(node);
      node.focus({ preventScroll: true });
      if (node === document.activeElement) reselect?.();
    }, 300);
  }

  function type(key: string, shiftKey = false, metaKey = false, altKey = false, ctrlKey = false) {
    const node = document.activeElement;
    if (disposed || !node || node.matches('input[type="password"]')) return;
    const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` :
      /^\d$/.test(key) ? `Digit${key}` : key === " " ? "Space" : key;
    const init = { key, code, shiftKey, metaKey, altKey, ctrlKey, bubbles: true, cancelable: true };
    const down = new window.KeyboardEvent("keydown", init);
    if (node.dispatchEvent(down) && !disposed && node === document.activeElement && isField(node)) {
      defaultEdit(node, down);
    }
    node.dispatchEvent(new window.KeyboardEvent("keyup", init));
  }

  const cursor = document.createElement("div");
  cursor.style.cssText = "position:fixed;top:0;left:0;pointer-events:none;z-index:2147483647;filter:drop-shadow(0 1px 2px #0006)";
  cursor.setAttribute("aria-hidden", "true");
  cursor.innerHTML = `<svg width="18" height="23" viewBox="0 0 22 28"><path d="M1 1L1 23L6 18L10 27L15 25L11 16L20 16Z" stroke="white" stroke-width="1.6" stroke-linejoin="round" fill="black"/></svg><svg style="display:none;transform:translate(-6px,-11px)" width="12" height="22" viewBox="0 0 12 22"><path d="M2 2H10M6 2V20M2 20H10" stroke="white" stroke-width="4"/><path d="M2 2H10M6 2V20M2 20H10" stroke="black" stroke-width="2"/></svg>`;
  const [arrow, beam] = cursor.querySelectorAll("svg");
  let extend: ReturnType<typeof beginSelection>;
  document.documentElement.append(cursor);
  let x = window.innerWidth / 2;
  let y = window.innerHeight / 2;
  let pressed = false;
  let hover: Element | null = null;
  let lastClick: Element | null = null;
  let lastTime = 0;
  let clicks = 0;

  function position() {
    x = Math.max(0, Math.min(window.innerWidth - 1, x));
    y = Math.max(0, Math.min(window.innerHeight - 1, y));
    cursor.style.transform = `translate(${x}px,${y}px)`;
  }

  function pointer(action: string, dx = 0, dy = 0) {
    if (disposed) return;
    if (action === "move") {
      x += dx;
      y += dy;
      position();
    }
    const target = document.elementFromPoint(x, y) ?? document.body;
    const host = fieldAt(target);
    arrow.style.display = host || extend ? "none" : "block";
    beam.style.display = host || extend ? "block" : "none";
    const opts = { view: window, bubbles: true, cancelable: true, clientX: x, clientY: y };
    function send(node: Element, name: string, detail = 0) {
      const init = { ...opts, buttons: pressed ? 1 : 0, detail };
      return node.dispatchEvent(name.startsWith("pointer")
        ? new window.PointerEvent(name, { ...init, pointerType: "mouse", pointerId: 1, isPrimary: true })
        : new window.MouseEvent(name, init));
    }
    if (action === "scroll") {
      scroll(target, new window.WheelEvent("wheel", { ...opts, deltaX: -dx, deltaY: -dy }));
    } else if (action === "move") {
      if (hover !== target) {
        if (hover) {
          send(hover, "pointerout");
          send(hover, "mouseout");
        }
        hover = target;
        send(target, "pointerover");
        send(target, "mouseover");
      }
      send(target, "pointermove");
      send(target, "mousemove");
      extend?.(x, y);
    }
    if (action === "down" || action === "click") {
      const now = performance.now();
      clicks = lastClick === target && now - lastTime < 500 ? 2 : 1;
      pressed = true;
      const canFocus = send(target, "pointerdown");
      if (send(target, "mousedown", clicks) && canFocus) {
        const field = host ?? target.closest<HTMLElement>("input,textarea");
        field?.focus({ preventScroll: true });
        if (host && document.activeElement === host) extend = beginSelection(host, x, y);
      }
      if (action === "click") {
        lastTime = now;
        lastClick = clicks === 1 ? target : null;
      }
    }
    if (action === "up" || action === "click") {
      pressed = false;
      extend = undefined;
      send(target, "pointerup");
      send(target, "mouseup", clicks);
      if (action === "click") {
        send(target, "click", clicks);
        if (clicks === 2) send(target, "dblclick", 2);
      }
    }
  }

  position();
  window.addEventListener("resize", position);
  window.addEventListener("focus", focus, true);
  window.addEventListener("pointerdown", touch, true);
  window.addEventListener("blur", blur, true);
  prepare(document.activeElement);

  function dispose() {
    if (disposed) return;
    if (pressed) pointer("up");
    disposed = true;
    window.clearTimeout(recovery);
    window.removeEventListener("resize", position);
    window.removeEventListener("focus", focus, true);
    window.removeEventListener("pointerdown", touch, true);
    window.removeEventListener("blur", blur, true);
    restore();
    cursor.remove();
    hover = lastClick = null;
  }

  return { pointer, type, system, dispose };
}
