/**
 * Script sanitizer for EPUB section documents.
 *
 * The reader renders sections with `allowScriptedContent: true` because WebKit
 * refuses to start the long-press text-selection gesture (and swallows other
 * events) inside a `sandbox="allow-same-origin"` iframe that lacks
 * `allow-scripts` — text selection in Books is simply dead on iOS otherwise
 * (https://bugs.webkit.org/show_bug.cgi?id=218086; Jellyfin and
 * epubjs-react-native ship the same workaround).
 *
 * `allow-scripts` + `allow-same-origin` would let a malicious EPUB run
 * publisher JavaScript with full access to the ryOS origin (localStorage,
 * auth token), so every section document is sanitized here BEFORE epub.js
 * serializes it into the iframe: active elements, SMIL animation elements,
 * `<meta>`/`<base>`, inline event handlers, namespace-prefixed URL attributes
 * (e.g. `xmlns:x="http://www.w3.org/1999/xlink" x:href="javascript:..."`), and
 * scriptable URL schemes are all removed, and a strict `script-src 'none'` CSP
 * meta tag is injected as defense in depth.
 */

const FORBIDDEN_TAG_LOCAL_NAMES = new Set([
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "portal",
  "base",
  "meta",
  "animate",
  "animatetransform",
  "animatemotion",
  "set",
  "foreignobject",
]);

const URL_ATTRIBUTE_LOCAL_NAMES = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "data",
  "poster",
  "background",
  "cite",
  "longdesc",
  "usemap",
]);

const FORBIDDEN_ATTRIBUTE_LOCAL_NAMES = new Set(["srcdoc"]);

const EPUB_CSP_CONTENT = "script-src 'none'; object-src 'none'; base-uri 'none';";

function hasBlockedUrlScheme(value: string | null): boolean {
  if (!value) return false;
  // Control/whitespace characters are stripped by URL parsers, so remove them
  // before matching (`java\nscript:` is a classic filter bypass).
  // eslint-disable-next-line no-control-regex
  const normalized = value.replace(/[\u0000-\u0020]/g, "").toLowerCase();
  if (
    normalized.startsWith("javascript:") ||
    normalized.startsWith("vbscript:")
  ) {
    return true;
  }
  // data: URLs can smuggle active documents (data:text/html,
  // data:image/svg+xml with embedded scripts). Raster data: images are
  // script-inert and some EPUBs legitimately inline them, so keep those.
  if (normalized.startsWith("data:")) {
    return (
      !normalized.startsWith("data:image/") ||
      normalized.startsWith("data:image/svg")
    );
  }
  return false;
}

function hasUnsafeStyle(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  const normalized = value.replace(/[\u0000-\u0020]/g, "").toLowerCase();
  return (
    normalized.includes("javascript:") ||
    normalized.includes("vbscript:") ||
    normalized.includes("expression(") ||
    normalized.includes("@import")
  );
}

function injectNoScriptCspMeta(document: Document): void {
  const htmlNs = "http://www.w3.org/1999/xhtml";
  const createEl = (tag: string): Element => {
    if (document.documentElement?.namespaceURI === htmlNs && document.createElementNS) {
      return document.createElementNS(htmlNs, tag);
    }
    return document.createElement(tag);
  };

  let head: Element | null =
    document.head ?? document.getElementsByTagName("head")[0] ?? null;
  if (!head && document.documentElement) {
    head = createEl("head");
    document.documentElement.insertBefore(head, document.documentElement.firstChild);
  }
  if (!head) return;

  const meta = createEl("meta");
  meta.setAttribute("http-equiv", "Content-Security-Policy");
  meta.setAttribute("content", EPUB_CSP_CONTENT);
  head.insertBefore(meta, head.firstChild);
}

/**
 * Strip active content from an EPUB section document in place. Returns the
 * number of removed/neutralized nodes and attributes (0 = document was clean).
 */
export function sanitizeEpubSectionDocument(document: Document): number {
  let removedCount = 0;

  // Walk all elements and match by localName so XML/SVG/XHTML namespace
  // prefixes (e.g. <svg:script>, <s:set>) cannot evade tag filtering.
  const allElements = Array.from(document.getElementsByTagName("*"));
  for (const element of allElements) {
    const localName = (element.localName || element.tagName).toLowerCase();
    if (FORBIDDEN_TAG_LOCAL_NAMES.has(localName)) {
      element.remove();
      removedCount += 1;
    }
  }

  for (const element of Array.from(document.getElementsByTagName("*"))) {
    for (const attr of Array.from(element.attributes)) {
      const attrName = attr.name.toLowerCase();
      const rawLocalName = (attr.localName || attr.name).toLowerCase();
      const colonIdx = rawLocalName.lastIndexOf(":");
      const attrLocalName =
        colonIdx >= 0 ? rawLocalName.slice(colonIdx + 1) : rawLocalName;
      const removeAttr = () => {
        if (attr.namespaceURI && typeof element.removeAttributeNS === "function") {
          element.removeAttributeNS(attr.namespaceURI, attr.localName);
        }
        element.removeAttribute(attr.name);
        removedCount += 1;
      };

      // Inline event handlers (onclick, onload, …) regardless of prefix.
      if (attrLocalName.startsWith("on") || attrName.startsWith("on")) {
        removeAttr();
        continue;
      }

      if (FORBIDDEN_ATTRIBUTE_LOCAL_NAMES.has(attrLocalName)) {
        removeAttr();
        continue;
      }

      // Check URL attributes by unprefixed localName so custom namespace
      // prefixes (e.g. xmlns:x="http://www.w3.org/1999/xlink" x:href="javascript:...")
      // are caught in both XML/XHTML and HTML parsing modes.
      if (URL_ATTRIBUTE_LOCAL_NAMES.has(attrLocalName)) {
        if (hasBlockedUrlScheme(attr.value)) {
          removeAttr();
          continue;
        }
      }

      if (attrLocalName === "style" && hasUnsafeStyle(attr.value)) {
        removeAttr();
      }
    }
  }

  injectNoScriptCspMeta(document);

  return removedCount;
}
