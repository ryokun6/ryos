import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  Attr as HappyAttr,
  DocumentType as HappyDocumentType,
  Element as HappyElement,
  Node as HappyNode,
  ProcessingInstruction as HappyProcessingInstruction,
} from "happy-dom";

let patchedHappyDomNodeName = false; // pragma: allowlist secret

/**
 * Make happy-dom's `Node.prototype.nodeName` getter match the WHATWG DOM spec.
 *
 * happy-dom 21 defines `get nodeName() { return ""; }` on `Node.prototype` and
 * overrides it on subclasses (`Element`, `Text`, `Comment`, `Document`,
 * `DocumentType`). Libraries like DOMPurify 3.4+ cache the getter directly from
 * `Node.prototype` to defend against DOM clobbering, which reads `""` on every
 * element under happy-dom and causes DOMPurify to strip valid markup (`<h1>`,
 * `<ul>`, `<body>`).
 */
export function patchHappyDomNodeName(): void {
  if (patchedHappyDomNodeName) return;
  patchedHappyDomNodeName = true;

  const nodeTypeGetter = Object.getOwnPropertyDescriptor(
    HappyNode.prototype,
    "nodeType"
  )?.get;
  const elementNodeNameGetter = Object.getOwnPropertyDescriptor(
    HappyElement.prototype,
    "nodeName"
  )?.get;
  const attrNameGetter = Object.getOwnPropertyDescriptor(
    HappyAttr.prototype,
    "name"
  )?.get;
  const docTypeNameGetter = Object.getOwnPropertyDescriptor(
    HappyDocumentType.prototype,
    "name"
  )?.get;
  const piTargetGetter = Object.getOwnPropertyDescriptor(
    HappyProcessingInstruction.prototype,
    "target"
  )?.get;

  Object.defineProperty(HappyNode.prototype, "nodeName", {
    configurable: true,
    enumerable: true,
    get(this: HappyNode): string {
      const nodeType = nodeTypeGetter ? nodeTypeGetter.call(this) : this.nodeType;
      switch (nodeType) {
        case 1:
          return elementNodeNameGetter ? elementNodeNameGetter.call(this) : "";
        case 2:
          return attrNameGetter ? (attrNameGetter.call(this) ?? "") : "";
        case 3:
          return "#text";
        case 4:
          return "#cdata-section";
        case 7:
          return piTargetGetter ? (piTargetGetter.call(this) ?? "") : "";
        case 8:
          return "#comment";
        case 9:
          return "#document";
        case 10:
          return docTypeNameGetter ? (docTypeNameGetter.call(this) ?? "") : "";
        case 11:
          return "#document-fragment";
        default:
          return "";
      }
    },
  });
}

/**
 * Install happy-dom for the current test file.
 *
 * Returns whether this file performed the install. Pair it with
 * `uninstallHappyDom` from the file's last `afterAll`: Bun runs every unit
 * file in one process, and a leaked registrator replaces `URL`, `Request`,
 * and `fetch` for later files. Register the uninstall hook after any other
 * `afterAll` that still needs `window`.
 */
export function installHappyDom(): boolean {
  patchHappyDomNodeName();
  if (GlobalRegistrator.isRegistered) return false;
  GlobalRegistrator.register();
  return true;
}

export async function uninstallHappyDom(installedByFile: boolean): Promise<void> {
  if (installedByFile && GlobalRegistrator.isRegistered) {
    await GlobalRegistrator.unregister();
  }
}
