import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { installHappyDom, uninstallHappyDom } from "../../helpers/register-happy-dom";
import { createTabletopInput } from "../../../src/utils/tabletopInput";

let installed = false;
let deck: ReturnType<typeof createTabletopInput>;
let root: HTMLDivElement;
let field: HTMLTextAreaElement;
let hit: Element;
const edits: unknown[][] = [];
const restore: (() => void)[] = [];

function stub(key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(document, key);
  Object.defineProperty(document, key, { configurable: true, value });
  restore.push(() => {
    if (previous) Object.defineProperty(document, key, previous);
    else Reflect.deleteProperty(document, key);
  });
}

beforeAll(() => { installed = installHappyDom(); });
afterAll(() => uninstallHappyDom(installed));
beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
  field = document.createElement("textarea");
  field.setAttribute("inputmode", "text");
  root.append(field);
  field.focus();
  hit = field;
  stub("elementFromPoint", () => hit);
  stub("execCommand", (...args: unknown[]) => edits.push(args));
  deck = createTabletopInput(0.72);
});
afterEach(() => {
  deck.dispose();
  root.remove();
  edits.length = 0;
  for (const undo of restore.splice(0)) undo();
});

test("restores keyboard policy and leaves password input entirely native", () => {
  expect(field.getAttribute("inputmode")).toBe("none");
  const password = document.createElement("input");
  password.type = "password";
  root.append(password);
  password.focus();
  expect(field.getAttribute("inputmode")).toBe("text");
  expect(password.hasAttribute("inputmode")).toBe(false);
  const events: string[] = [];
  password.onkeydown = password.onkeyup = e => { events.push(e.key); };
  deck.type("a");
  expect(events).toEqual([]);
  expect(edits).toEqual([]);
  field.focus();
  deck.dispose();
  deck.type("b");
  expect(field.getAttribute("inputmode")).toBe("text");
  expect(edits).toEqual([]);
});

test("returns from the system keyboard with the original selection", async () => {
  field.value = "abcd";
  deck.system(true);
  expect(field.getAttribute("inputmode")).toBe("text");
  field.setSelectionRange(1, 3);
  deck.system(false);
  field.setSelectionRange(0, 0);
  await new Promise(resolve => setTimeout(resolve, 340));
  expect(document.activeElement).toBe(field);
  expect(field.getAttribute("inputmode")).toBe("none");
  expect([field.selectionStart, field.selectionEnd]).toEqual([1, 3]);
});

test("delayed recovery never takes focus from another input", async () => {
  deck.system(true);
  deck.system(false);
  const next = document.createElement("input");
  root.append(next);
  next.focus();
  await new Promise(resolve => setTimeout(resolve, 340));
  expect(document.activeElement).toBe(next);
  expect(next.getAttribute("inputmode")).toBe("none");
  deck.dispose();
  expect(next.hasAttribute("inputmode")).toBe(false);
});

test("respects canceled shortcuts and forwards key equivalents and editing commands", () => {
  const codes: string[] = [];
  root.onkeydown = event => {
    codes.push(event.code);
    if (event.metaKey && event.key === "s") event.preventDefault();
    if (event.key === "Enter") event.preventDefault();
  };
  deck.type("s", false, true);
  deck.type("Enter");
  deck.type("a", false, false, false, true);
  deck.type("Z", true, true);
  deck.type(" ");
  expect(codes).toEqual(["KeyS", "Enter", "KeyA", "KeyZ", "Space"]);
  expect(edits).toEqual([
    ["selectAll", false, undefined], ["redo", false, undefined], ["insertText", false, " "],
  ]);
});

test("moves vertically and extends backwards by word", () => {
  field.value = "one two\nhello";
  field.setSelectionRange(7, 7);
  deck.type("ArrowLeft", true, false, true);
  expect([field.selectionStart, field.selectionEnd]).toEqual([4, 7]);
  field.setSelectionRange(7, 7);
  deck.type("ArrowDown");
  expect(field.selectionStart).toBe(field.value.length);
});

test("pairs hover events, recognizes double clicks and releases a drag on disposal", () => {
  const events: string[] = [];
  for (const name of ["mouseover", "mouseout", "mousemove", "click", "dblclick", "mouseup"]) {
    root.addEventListener(name, e => {
      const mouse = e as MouseEvent;
      events.push(`${mouse.type}:${mouse.buttons}:${mouse.detail}`);
    });
  }
  deck.pointer("move");
  deck.pointer("click");
  deck.pointer("click");
  deck.pointer("down");
  hit = root;
  deck.pointer("move", 15, 5);
  deck.dispose();
  deck.pointer("click");
  expect(events).toEqual([
    "mouseover:0:0", "mousemove:0:0", "mouseup:0:1", "click:0:1", "mouseup:0:2",
    "click:0:2", "dblclick:0:2", "mouseout:1:0", "mouseover:1:0", "mousemove:1:0", "mouseup:0:1",
  ]);
});

test("scrolls the nearest scrollable ancestor only for unhandled wheels", () => {
  root.style.overflowY = "auto";
  Object.defineProperty(root, "scrollHeight", { value: 500 });
  const calls: unknown[][] = [];
  root.scrollBy = (...args: unknown[]) => { calls.push(args); };
  field.addEventListener("wheel", event => event.preventDefault(), { once: true });
  deck.pointer("scroll", 3, 4);
  deck.pointer("scroll", 5, -6);
  expect(calls).toEqual([[-5, 6]]);
});

test("the cursor scales with desktop pixels without changing movement or hit testing", () => {
  const svg = document.querySelector('div[aria-hidden="true"] > svg')!;
  expect(svg.getAttribute("width")).toBe("18");
  expect(svg.getAttribute("height")).toBe("23");
  const x = window.innerWidth / 2 + 9;
  const y = window.innerHeight / 2 - 3;
  const hits: number[][] = [];
  stub("elementFromPoint", (px: number, py: number) => { hits.push([px, py]); return field; });
  deck.pointer("move", 9, -3);
  deck.pointer("click");
  expect(hits).toEqual([[x, y], [x, y]]);
  expect(svg.parentElement?.style.transform).toBe(`translate(${x}px,${y}px)`);
});

for (const tag of ["input", "textarea"] as const) {
  test(`${tag} click and press-drag use the hit offset in both directions`, () => {
    const control = document.createElement(tag);
    control.value = "abcdefgh";
    root.append(control);
    hit = control;
    let offset = 4;
    stub("caretPositionFromPoint", () => ({ offsetNode: control, offset }));
    deck.pointer("click");
    expect(document.activeElement).toBe(control);
    expect(control.selectionStart).toBe(4);
    deck.pointer("down");
    offset = 1;
    deck.pointer("move", -20);
    expect([control.selectionStart, control.selectionEnd, control.selectionDirection]).toEqual([1, 4, "backward"]);
    offset = 7;
    deck.pointer("move", 40);
    deck.pointer("up");
    expect([control.selectionStart, control.selectionEnd, control.selectionDirection]).toEqual([4, 7, "forward"]);
    deck.type("Q");
    expect(edits).toEqual([["insertText", false, "Q"]]);
  });
}

test("TipTap keeps the host focused, types at the clicked caret and replaces a backwards cross-block selection", async () => {
  const { Editor } = await import("@tiptap/core");
  const { default: StarterKit } = await import("@tiptap/starter-kit");
  const editor = new Editor({ element: root, extensions: [StarterKit], content: "<p>blue skies</p><p>green grass</p>" });
  try {
    const host = editor.view.dom;
    const [first, second] = host.querySelectorAll("p");
    host.focus();
    hit = first;
    let offset = 5;
    stub("caretPositionFromPoint", () => null);
    stub("caretRangeFromPoint", () => {
      const range = document.createRange();
      range.setStart(hit.firstChild!, offset);
      range.collapse(true);
      return range;
    });
    deck.pointer("click");
    first.dispatchEvent(new window.FocusEvent("blur"));
    expect(host.getAttribute("inputmode")).toBe("none");
    expect(first.hasAttribute("inputmode")).toBe(false);
    expect(document.activeElement).toBe(host);
    expect(editor.state.selection.from).toBe(6);
    deck.type("X");
    expect(edits).toEqual([["insertText", false, "X"]]);
    hit = second;
    offset = 6;
    deck.pointer("down");
    hit = first;
    offset = 5;
    deck.pointer("move", -12, -22);
    deck.pointer("up");
    expect(editor.state.selection.anchor).toBeGreaterThan(editor.state.selection.head);
    deck.type("Y");
    expect(editor.getText()).toBe("blue Ygrass");
  } finally {
    editor.destroy();
  }
});
