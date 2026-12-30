import { hasToggleModifier } from "./selection";

function isField(node: EventTarget | null): node is HTMLElement {
  return node instanceof HTMLElement && (
    node.isContentEditable || node instanceof HTMLTextAreaElement ||
    (node instanceof HTMLInputElement && /^(text|email|search|url|tel|number)$/.test(node.type))
  );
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
    else if (key.length === 1) edit("insertText", key);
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
export function createTabletopInput(scale: number) {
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
    prepare(event.target);
  }
  function touch(event: PointerEvent) {
    if (isField(event.target)) prepare(event.target);
  }

  function system(enabled: boolean) {
    if (disposed || enabled === systemEnabled) return;
    systemEnabled = enabled;
    window.clearTimeout(recovery);
    if (enabled) {
      const input = editing;
      restore();
      input?.blur();
      input?.focus();
      return;
    }
    const node = document.activeElement;
    if (!isField(node)) return;
    // WebKit coalesces synchronous blur/focus. Let iOS end the keyboard
    // session before reclaiming focus, unless the user moved elsewhere.
    const field = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement ? node : null;
    const start = field?.selectionStart;
    const end = field?.selectionEnd;
    const direction = field?.selectionDirection;
    node.blur();
    recovery = window.setTimeout(() => {
      if (disposed || systemEnabled || !node.isConnected || !isField(node) || document.activeElement !== document.body) return;
      prepare(node);
      node.focus({ preventScroll: true });
      if (field && start != null && end != null && field.selectionStart != null) {
        field.setSelectionRange(start, end, direction ?? "none");
      }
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
  cursor.innerHTML = `<svg width="${18 / scale}" height="${23 / scale}" viewBox="0 0 22 28"><path d="M1 1L1 23L6 18L10 27L15 25L11 16L20 16Z" stroke="white" stroke-width="1.6" stroke-linejoin="round" fill="black"/></svg>`;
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
    }
    if (action === "down" || action === "click") {
      const now = performance.now();
      clicks = lastClick === target && now - lastTime < 500 ? 2 : 1;
      pressed = true;
      const canFocus = send(target, "pointerdown");
      if (send(target, "mousedown", clicks) && canFocus) {
        target.closest<HTMLElement>('input,textarea,[contenteditable="true"]')?.focus();
      }
      if (action === "click") {
        lastTime = now;
        lastClick = clicks === 1 ? target : null;
      }
    }
    if (action === "up" || action === "click") {
      pressed = false;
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
  window.addEventListener("blur", restore, true);
  prepare(document.activeElement);

  function dispose() {
    if (disposed) return;
    if (pressed) pointer("up");
    disposed = true;
    window.clearTimeout(recovery);
    window.removeEventListener("resize", position);
    window.removeEventListener("focus", focus, true);
    window.removeEventListener("pointerdown", touch, true);
    window.removeEventListener("blur", restore, true);
    restore();
    cursor.remove();
    hover = lastClick = null;
  }

  return { pointer, type, system, dispose };
}
