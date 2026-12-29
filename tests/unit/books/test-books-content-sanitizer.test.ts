import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { sanitizeEpubSectionDocument } from "../../../src/apps/books/utils/booksContentSanitizer";
import { installHappyDom, uninstallHappyDom } from "../../helpers/register-happy-dom";

let installedHappyDom = false; // pragma: allowlist secret

beforeAll(() => {
  if (typeof document === "undefined") {
    installedHappyDom = installHappyDom();
  }
});

afterAll(async () => {
  await uninstallHappyDom(installedHappyDom);
});

function createSectionDocument(bodyHtml: string, headHtml = ""): Document {
  const sectionDocument = document.implementation.createHTMLDocument("Section");
  sectionDocument.head.innerHTML = headHtml;
  sectionDocument.body.innerHTML = bodyHtml;
  return sectionDocument;
}

describe("sanitizeEpubSectionDocument", () => {
  test("removes script elements from head and body", () => {
    const doc = createSectionDocument(
      "<p>Hello</p><script>window.stolen = localStorage.token;</script>",
      "<script src='evil.js'></script>"
    );

    const removed = sanitizeEpubSectionDocument(doc);

    expect(removed).toBeGreaterThanOrEqual(2);
    expect(doc.querySelectorAll("script").length).toBe(0);
    expect(doc.body.querySelector("p")?.textContent).toBe("Hello");
  });

  test("removes nested browsing contexts and plugin elements", () => {
    const doc = createSectionDocument(
      "<iframe src='https://evil.example'></iframe>" +
        "<object data='x.swf'></object>" +
        "<embed src='x.swf'>" +
        "<p>Kept</p>"
    );

    sanitizeEpubSectionDocument(doc);

    expect(doc.querySelectorAll("iframe, object, embed").length).toBe(0);
    expect(doc.body.querySelector("p")?.textContent).toBe("Kept");
  });

  test("strips inline event handler attributes", () => {
    const doc = createSectionDocument(
      "<p onclick=\"alert(1)\" onmouseover=\"alert(2)\" class=\"kept\">Text</p>" +
        "<img src=\"cover.png\" onerror=\"alert(3)\" alt=\"\" />"
    );

    const removed = sanitizeEpubSectionDocument(doc);

    expect(removed).toBe(3);
    const p = doc.body.querySelector("p");
    expect(p?.getAttribute("onclick")).toBeNull();
    expect(p?.getAttribute("onmouseover")).toBeNull();
    expect(p?.getAttribute("class")).toBe("kept");
    expect(doc.body.querySelector("img")?.getAttribute("onerror")).toBeNull();
    expect(doc.body.querySelector("img")?.getAttribute("src")).toBe(
      "cover.png"
    );
  });

  test("neutralizes javascript: URLs, including obfuscated ones", () => {
    const doc = createSectionDocument(
      "<a href=\"javascript:alert(1)\">bad</a>" +
        "<a href=\"JaVa\tScRiPt:alert(2)\">sneaky</a>" +
        "<a href=\"chapter2.xhtml\">good</a>" +
        "<form action=\"javascript:alert(3)\"><input formaction=\"javascript:alert(4)\" /></form>"
    );

    sanitizeEpubSectionDocument(doc);

    const anchors = Array.from(doc.body.querySelectorAll("a"));
    expect(anchors[0].getAttribute("href")).toBeNull();
    expect(anchors[1].getAttribute("href")).toBeNull();
    expect(anchors[2].getAttribute("href")).toBe("chapter2.xhtml");
    expect(doc.body.querySelector("form")?.getAttribute("action")).toBeNull();
    expect(
      doc.body.querySelector("input")?.getAttribute("formaction")
    ).toBeNull();
  });

  test("neutralizes vbscript: and scriptable data: URLs, keeps raster data: images", () => {
    const doc = createSectionDocument(
      "<a href=\"vbscript:msgbox(1)\">vb</a>" +
        "<a href=\"data:text/html,<script>alert(1)</script>\">html</a>" +
        "<img src=\"data:image/svg+xml,<svg onload='alert(1)'/>\" alt=\"svg\" />" +
        "<img src=\"data:image/png;base64,iVBORw0KGgo=\" alt=\"png\" />"
    );

    sanitizeEpubSectionDocument(doc);

    const anchors = Array.from(doc.body.querySelectorAll("a"));
    expect(anchors[0].getAttribute("href")).toBeNull();
    expect(anchors[1].getAttribute("href")).toBeNull();
    const images = Array.from(doc.body.querySelectorAll("img"));
    expect(images[0].getAttribute("src")).toBeNull();
    expect(images[1].getAttribute("src")).toBe(
      "data:image/png;base64,iVBORw0KGgo="
    );
  });

  test("returns 0 and leaves a clean document untouched", () => {
    const doc = createSectionDocument(
      "<h1>Chapter 1</h1><p>Once upon a time…</p>" +
        "<img src=\"art.png\" alt=\"art\" /><a href=\"#note-1\">note</a>"
    );
    const before = doc.body.innerHTML;

    expect(sanitizeEpubSectionDocument(doc)).toBe(0);
    expect(doc.body.innerHTML).toBe(before);
    const cspMeta = doc.head.querySelector('meta[http-equiv="Content-Security-Policy"]');
    expect(cspMeta?.getAttribute("content")).toContain("script-src 'none'");
  });

  test("strips SVG SMIL animations, meta refresh, base, and custom-prefixed XLink javascript URLs", () => {
    const doc = createSectionDocument(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xlink">' +
        '<a x:href="javascript:alert(1)"><text>click</text></a>' +
        '<set attributeName="href" to="javascript:alert(2)" />' +
        '<animate attributeName="href" values="javascript:alert(3)" />' +
        '<foreignObject><div>hidden</div></foreignObject>' +
        "</svg>" +
        '<div style="background:url(javascript:alert(4))">styled</div>',
      '<meta http-equiv="refresh" content="0;url=javascript:alert(5)" />' +
        '<base href="https://evil.example/" />'
    );

    const removed = sanitizeEpubSectionDocument(doc);
    expect(removed).toBeGreaterThanOrEqual(6);
    expect(doc.querySelectorAll("set, animate, foreignObject, base").length).toBe(0);
    expect(doc.head.querySelector('meta[http-equiv="refresh"]')).toBeNull();
    expect(doc.querySelector("a")?.getAttribute("x:href")).toBeNull();
    expect(doc.querySelector("div")?.getAttribute("style")).toBeNull();
    expect(
      doc.head
        .querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute("content")
    ).toContain("script-src 'none'");
  });
});
