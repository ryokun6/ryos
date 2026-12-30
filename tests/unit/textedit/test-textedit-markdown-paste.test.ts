#!/usr/bin/env bun

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";
import {
  installHappyDom,
  uninstallHappyDom,
} from "../../helpers/register-happy-dom";
import { ensureTestLocalStorage } from "../../setup";
import { handleMarkdownPaste } from "../../../src/apps/textedit/extensions/MarkdownPaste";
import {
  getMarkdownTextForPaste,
  isMeaningfulMarkdown,
  markdownToSafeHtml,
} from "../../../src/apps/textedit/utils/markdownPaste";
import {
  parseRichMarkdown,
  serializeRichMarkdown,
} from "../../../src/apps/textedit/utils/richMarkdown";
import { htmlToMarkdown } from "../../../src/utils/markdown";
import {
  generateHtmlFromJsonSync,
  generateJsonFromHtml,
} from "../../../src/utils/tiptapHtml";

const DEBUG_SNAPSHOT = `# Live Debug Dashboard

## Runtime

| Metric | Value |
| --- | --- |
| Log buffer | 41 / 1000 |
| Heap used | 24.6 MB |
| Viewport | 1440 × 900 |`;

function hasNodeType(content: unknown, type: string): boolean {
  if (!content || typeof content !== "object") {
    return false;
  }
  if ("type" in content && content.type === type) {
    return true;
  }
  if (!("content" in content) || !Array.isArray(content.content)) {
    return false;
  }

  return content.content.some((child) => hasNodeType(child, type));
}

function clipboardData(values: Record<string, string>) {
  return {
    getData(format: string): string {
      return values[format] || "";
    },
  };
}

let installedHappyDom = false; // pragma: allowlist secret

beforeAll(() => {
  installedHappyDom = installHappyDom();
});

afterAll(async () => {
  await uninstallHappyDom(installedHappyDom);
  ensureTestLocalStorage();
});

describe("TextEdit Markdown paste detection", () => {
  test("detects the Live debug dashboard snapshot and its GFM table", () => {
    expect(isMeaningfulMarkdown(DEBUG_SNAPSHOT)).toBe(true);

    const html = markdownToSafeHtml(DEBUG_SNAPSHOT);
    expect(html).toContain("<h1>Live Debug Dashboard</h1>");
    expect(html).toContain("<h2>Runtime</h2>");
    expect(html).toContain("<table>");
    expect(html).toContain("<th>Metric</th>");
    expect(html).toContain("<td>41 / 1000</td>");
  });

  test("leaves ordinary plain text on the native paste path", () => {
    const plainText =
      "Runtime status is healthy.\nPipes | and #hashtags are ordinary prose here.";
    expect(isMeaningfulMarkdown(plainText)).toBe(false);
    expect(
      getMarkdownTextForPaste(
        clipboardData({ "text/plain": plainText })
      )
    ).toBeNull();
  });

  test("detects lists, fenced code, blockquotes, and links", () => {
    const markdown = `- first
- second

> quoted

\`\`\`ts
const ready = true;
\`\`\`

[ryOS](https://os.ryo.lu)`;

    expect(isMeaningfulMarkdown(markdown)).toBe(true);
    const html = markdownToSafeHtml(markdown);
    expect(html).toContain("<ul>");
    expect(html).toContain("<blockquote>");
    expect(html).toContain("<pre><code>");
    expect(html).toContain('href="https://os.ryo.lu"');
  });

  test("does not override a clipboard's existing rich HTML", () => {
    expect(
      getMarkdownTextForPaste(
        clipboardData({
          "text/html": "<h1>Already rich</h1>",
          "text/plain": "# Already rich",
        })
      )
    ).toBeNull();

    expect(
      getMarkdownTextForPaste(
        clipboardData({ "text/plain": "# Plain Markdown" })
      )
    ).toBe("# Plain Markdown");
  });

  test("inserts parsed Markdown through the TipTap paste handler", () => {
    const editor = new Editor({
      content: "<p>Before</p>",
      // StarterKit v3 bundles Link.
      extensions: [
        StarterKit,
        Table,
        TableRow,
        TableHeader,
        TableCell,
      ],
    });

    try {
      editor.commands.setTextSelection(editor.state.doc.content.size);
      const data = new DataTransfer();
      data.setData("text/plain", DEBUG_SNAPSHOT);
      const event = new ClipboardEvent("paste", { clipboardData: data });

      expect(handleMarkdownPaste(editor.view, event)).toBe(true);
      expect(hasNodeType(editor.getJSON(), "table")).toBe(true);
      expect(editor.getHTML()).toContain("<h1>Live Debug Dashboard</h1>");
    } finally {
      editor.destroy();
    }
  });

  test("keeps a Markdown link inline at the current cursor", () => {
    const editor = new Editor({
      content: "<p>Visit:</p>",
      extensions: [StarterKit],
    });

    try {
      editor.commands.setTextSelection(editor.state.doc.content.size);
      const data = new DataTransfer();
      data.setData("text/plain", "[ryOS](https://os.ryo.lu)");
      const event = new ClipboardEvent("paste", { clipboardData: data });

      expect(handleMarkdownPaste(editor.view, event)).toBe(true);
      expect(editor.getHTML()).toBe(
        '<p>Visit:<a target="_blank" rel="noopener noreferrer nofollow" href="https://os.ryo.lu">ryOS</a></p>'
      );
    } finally {
      editor.destroy();
    }
  });
});

describe("TextEdit Markdown paste security and persistence", () => {
  test("preserves leading block tags when DOMPurify runs against happy-dom", async () => {
    const nodeNameGetter = Object.getOwnPropertyDescriptor(
      Node.prototype,
      "nodeName"
    )?.get;
    expect(nodeNameGetter?.call(document.createElement("h1"))).toBe("H1");
    expect(nodeNameGetter?.call(document.createTextNode("hi"))).toBe("#text");

    const { default: DOMPurify } = await import("dompurify");
    const purifier =
      typeof DOMPurify.sanitize === "function"
        ? DOMPurify
        : (DOMPurify as unknown as (win: Window) => typeof DOMPurify)(window);
    expect(purifier.sanitize("<h1>Title</h1>\n<ul><li>Item</li></ul>")).toBe(
      "<h1>Title</h1>\n<ul><li>Item</li></ul>"
    );
  });

  test("drops raw HTML, event handlers, and unsafe link protocols", () => {
    const html = markdownToSafeHtml(`# Safe

<script>alert("script")</script>
<img src="x" onerror="alert('event')">
<a href="javascript:alert('raw')" onclick="alert('event')">raw link</a>

[unsafe](javascript:alert('markdown'))
[data](data:text/html;base64,PHNjcmlwdD4=)
[safe](https://os.ryo.lu)`);

    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text/html");
    expect(html).toContain('href="https://os.ryo.lu"');
  });

  test("converts tables into TipTap JSON and round-trips rich metadata", async () => {
    const editorJson = await generateJsonFromHtml(
      markdownToSafeHtml(DEBUG_SNAPSHOT)
    );
    expect(hasNodeType(editorJson, "table")).toBe(true);
    expect(hasNodeType(editorJson, "tableHeader")).toBe(true);
    expect(hasNodeType(editorJson, "tableCell")).toBe(true);

    const persisted = serializeRichMarkdown(
      htmlToMarkdown(generateHtmlFromJsonSync(editorJson) || ""),
      editorJson
    );
    const reopened = parseRichMarkdown(persisted);
    expect(hasNodeType(reopened.editorJson, "table")).toBe(true);

    const exportedMarkdown = reopened.markdown;
    expect(exportedMarkdown).toContain(
      "| Metric | Value |\n| --- | --- |\n| Log buffer | 41 / 1000 |"
    );
  });
});

describe("AI tool markdown-to-editor pipeline", () => {
  // The AI write/edit tools convert markdown through markdownToSafeHtml +
  // generateJsonFromHtml before pushing it into an open TextEdit instance.
  // GFM tables and links must survive that conversion so AI-authored content
  // renders as rich content instead of raw markdown text.
  const AI_MARKDOWN = `# Notes

| Name | Age |
| --- | --- |
| Alice | 30 |

Visit the [ryOS site](https://os.ryo.lu) for more.`;

  test("AI markdown renders tables and links as rich editor content", async () => {
    const editorJson = await generateJsonFromHtml(
      markdownToSafeHtml(AI_MARKDOWN)
    );

    expect(hasNodeType(editorJson, "table")).toBe(true);

    const json = JSON.stringify(editorJson);
    expect(json).toContain('"type":"link"');
    expect(json).toContain("https://os.ryo.lu");
  });

  test("GFM markdown round-trips through the editor HTML pipeline", async () => {
    // Edit/write tools convert markdown -> HTML -> JSON for the editor, and
    // htmlToMarkdown must preserve tables/links when content is re-serialized.
    const editorJson = await generateJsonFromHtml(
      markdownToSafeHtml(AI_MARKDOWN)
    );

    const { generateHtmlFromJson } = await import("../../../src/utils/tiptapHtml");
    const bufferMarkdown = htmlToMarkdown(await generateHtmlFromJson(editorJson));

    expect(bufferMarkdown).toContain("| Name | Age |");
    expect(bufferMarkdown).toContain("[ryOS site](https://os.ryo.lu)");

    const updatedMarkdown = bufferMarkdown.replace("Alice", "Bob");
    const updatedJson = await generateJsonFromHtml(
      markdownToSafeHtml(updatedMarkdown)
    );

    expect(hasNodeType(updatedJson, "table")).toBe(true);
    expect(JSON.stringify(updatedJson)).toContain("Bob");
  });
});
