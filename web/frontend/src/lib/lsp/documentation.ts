import { StreamLanguage } from "@codemirror/language";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import { highlightCode } from "@lezer/highlight";
import { lua } from "../lua-mode";
import { parseCall, simplifyDeclaration, withoutEventTypes, type CallSignature } from "./signature";

interface Tag {
  kind: "param" | "return";
  name: string;
  detail: Element[];
}

interface Section {
  declaration: string;
  prose: Element[];
  tags: Tag[];
}

interface Definition {
  name: string;
  type: string;
  detail: Element[];
}

interface CompletionTraits {
  deprecated: boolean;
}

const maxSignatureReturns = 3;
const typePosition = /(?:: |\|)$/;
const calloutLabel = /^(?:NOTE|WARNING|INTERNAL)$/;

const referenceTitles: Record<string, string> = { "View wiki": "Wiki ↗", "View documents": "Lua manual ↗" };

const declarationLanguage = StreamLanguage.define({
  ...lua,
  token(stream, state) {
    const style = lua.token(stream, state);
    const isName = style === "variable" || style === "builtin";
    const textBefore = stream.string.slice(0, stream.start);

    return isName && typePosition.test(textBefore) ? "typeName" : style;
  },
});

export function realmBadge(altText: string): string {
  const realm = altText.replaceAll(/[()]/g, "");
  return `<span class="glua-realm" data-realm="${realm.toLowerCase()}">${realm}</span>`;
}

export function layoutDocumentation(dom: HTMLElement, completion?: CompletionTraits): void {
  dom.querySelectorAll("p > strong").forEach(separateCallout);

  const sections = withoutLuaManual(readSections(dom));
  const tags = sections.flatMap((section) => section.tags);
  const calls = sections
    .map(({ declaration }) => parseCall(declaration))
    .filter((call) => call !== null)
    .map((call) => (completion ? withoutEventTypes(call) : call));

  dom.replaceChildren(
    ...renderDeclarations(sections, calls, tags),
    ...uniqueByText(sections.flatMap((section) => section.prose)),
    ...renderDefinitions("Parameters", documentedParameters(calls, tags)),
    ...renderDefinitions("Returns", documentedReturns(calls, tags)),
  );

  dom.querySelectorAll(":scope > pre > code").forEach((code) => highlight(code, code.textContent ?? ""));
  addReferenceHeader(dom, completion?.deprecated ?? false);
}

export function renderInlineCode(message: string): HTMLElement {
  const dom = document.createElement("span");

  message.split("`").forEach((text, index) => {
    const isCode = index % 2 === 1;
    dom.append(textElement(isCode ? "code" : "span", text));
  });

  return dom;
}

function textElement(tagName: string, text: string, className = ""): HTMLElement {
  const element = document.createElement(tagName);
  element.className = className;
  element.textContent = text;

  return element;
}

function readSections(dom: HTMLElement): Section[] {
  const sections: Section[] = [];
  let followsRule = true;

  for (const element of dom.children) {
    if (element.matches("hr")) {
      followsRule = true;
      continue;
    }

    const isDeclaration = followsRule && element.matches("pre");
    followsRule = false;

    if (isDeclaration || sections.length === 0) {
      sections.push({ declaration: isDeclaration ? (element.textContent ?? "") : "", prose: [], tags: [] });
    }

    if (!isDeclaration) addToSection(sections[sections.length - 1], element);
  }

  return sections;
}

function addToSection({ prose, tags }: Section, element: Element): void {
  const tag = readTag(element);
  const openTag = tags[tags.length - 1];

  if (tag) tags.push(tag);
  else if (openTag && !element.matches("pre")) openTag.detail.push(element);
  else prose.push(element);
}

function readTag(paragraph: Element): Tag | null {
  const label = paragraph.querySelector(":scope > em:first-child");
  const marker = label?.previousSibling;
  const kind = label?.textContent;
  if (!label || marker?.textContent !== "@" || (kind !== "param" && kind !== "return")) return null;

  marker.remove();
  label.remove();

  const code = paragraph.querySelector(":scope > code:first-child");
  const isName = !code?.previousSibling?.textContent?.trim();
  const name = isName ? (code?.textContent ?? "") : "";
  if (isName) code?.remove();

  trimLeading(paragraph, /^\s*—\s*/);

  return { kind, name, detail: paragraph.textContent?.trim() ? [paragraph] : [] };
}

function withoutLuaManual(sections: Section[]): Section[] {
  const fromWiki = sections.filter(({ prose }) => prose.some((element) => element.textContent?.includes("View wiki")));
  return fromWiki.length > 0 ? fromWiki : sections;
}

function uniqueByText(elements: Element[]): Element[] {
  const byText = new Map(elements.map((element) => [element.textContent, element]));
  return [...byText.values()];
}

function renderDeclarations(sections: Section[], calls: CallSignature[], tags: Tag[]): Element[] {
  const documented = new Set(tags.filter(({ detail }) => detail.length > 0).map(({ kind }) => kind));
  if (calls.length > 0) return uniqueByText(calls.map((call) => renderCall(call, documented)));

  const declaration = simplifyDeclaration(sections[0]?.declaration ?? "");
  if (!declaration) return [];

  const block = document.createElement("pre");
  block.className = "glua-signature";
  block.append(textElement("code", declaration));

  return [block];
}

function renderCall(call: CallSignature, documented: Set<Tag["kind"]>): Element {
  const code = document.createElement("code");

  // long names can wrap after a dot or colon
  for (const part of call.name.split(/(?<=[.:])/)) {
    code.append(textElement("span", part, "glua-name"), document.createElement("wbr"));
  }

  code.append("(");

  call.parameters.forEach(({ name, optional, type }, index) => {
    const parameter = document.createElement("span");
    parameter.append(textElement("span", optional ? `${name}?` : name, "glua-parameter"));
    if (type && !documented.has("param")) parameter.append(": ", textElement("span", type, "glua-type"));
    parameter.append(index < call.parameters.length - 1 ? "," : ")");

    code.append(parameter, " ");
  });

  if (call.parameters.length === 0) code.append(") ");

  if (call.returns.length > 0) {
    const isShortened = documented.has("return") && call.returns.length > maxSignatureReturns;
    const types = isShortened ? [...call.returns.slice(0, maxSignatureReturns), "…"] : call.returns;

    const returns = document.createElement("span");
    returns.append("→ ", textElement("span", types.join(", "), "glua-type"));
    code.append(returns);
  }

  const block = document.createElement("div");
  block.className = "glua-signature";
  block.append(code);

  return block;
}

function documentedParameters(calls: CallSignature[], tags: Tag[]): Definition[] {
  const details = new Map(tags.filter(({ kind }) => kind === "param").map(({ name, detail }) => [name, detail]));
  const definitions = new Map<string, Definition>();

  for (const { name, optional, type } of calls.flatMap((call) => call.parameters)) {
    if (definitions.has(name)) continue;
    definitions.set(name, { name: optional ? `${name}?` : name, type, detail: details.get(name) ?? [] });
  }

  return [...definitions.values()];
}

function documentedReturns(calls: CallSignature[], tags: Tag[]): Definition[] {
  const types = calls[0]?.returns ?? [];

  return tags
    .filter(({ kind }) => kind === "return")
    .slice(0, Math.max(types.length, 1))
    .map(({ name, detail }, index) => ({ name, type: types[index] ?? "", detail }));
}

function renderDefinitions(title: string, definitions: Definition[]): Element[] {
  if (!definitions.some(({ detail }) => detail.length > 0)) return [];

  const list = document.createElement("dl");

  for (const { name, type, detail } of definitions) {
    const term = document.createElement("dt");
    if (name) term.append(textElement("code", name, "glua-parameter"), " ");
    if (type) term.append(textElement("code", type, "glua-type"));

    const description = document.createElement("dd");
    description.append(...detail);

    const group = document.createElement("div");
    group.append(term, " ", description);
    list.append(group);
  }

  return [textElement("h4", title), list];
}

function highlight(code: Element, source: string): void {
  code.replaceChildren();

  highlightCode(
    source,
    declarationLanguage.parser.parse(source),
    oneDarkHighlightStyle,
    (text, classes) => code.append(textElement("span", text, classes)),
    () => code.append("\n"),
  );
}

function separateCallout(label: Element): void {
  const kind = label.textContent ?? "";
  const paragraph = label.parentElement;
  if (!paragraph || !calloutLabel.test(kind)) return;

  const range = document.createRange();
  range.setStartBefore(label);
  range.setEndAfter(paragraph.lastChild ?? label);

  const callout = document.createElement("p");
  callout.className = "glua-callout";
  callout.dataset.kind = kind.toLowerCase();
  callout.append(range.extractContents());

  trimLeading(callout, /^:\s*/);
  paragraph.after(callout);
  if (!paragraph.textContent?.trim()) paragraph.remove();
}

function trimLeading(parent: Element, pattern: RegExp): void {
  for (const node of parent.childNodes) {
    if (!(node instanceof Text) || !pattern.test(node.data)) continue;

    node.data = node.data.replace(pattern, "");

    return;
  }
}

function addReferenceHeader(dom: HTMLElement, deprecated: boolean): void {
  const realm = dom.querySelector(".glua-realm");
  const reference = [...dom.querySelectorAll("a")].find((link) => link.textContent && link.textContent in referenceTitles);
  if (reference) reference.rel = "help";
  if (!realm && !deprecated) return;

  const header = document.createElement("header");
  if (realm) header.append(realm);
  if (deprecated) header.append(textElement("strong", "Deprecated", "glua-deprecated"));

  if (reference) {
    const paragraph = reference.parentElement;
    reference.textContent = referenceTitles[reference.textContent ?? ""];
    header.append(reference);

    if (!paragraph?.textContent?.trim()) paragraph?.remove();
  }

  dom.prepend(header);
}
