import {
  pickedCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import type { EditorState, Text, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

export interface LspPosition {
  line: number;
  character: number;
}

interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

interface LspTextEdit {
  range: LspRange;
  newText: string;
}

interface LspInsertReplaceEdit {
  insert: LspRange;
  replace: LspRange;
  newText: string;
}

export interface LspCompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  deprecated?: boolean;
  filterText?: string;
  insertText?: string;
  insertTextFormat?: number;
  textEdit?: LspTextEdit | LspInsertReplaceEdit;
  additionalTextEdits?: LspTextEdit[];
}

type LspCompletionResponse<T> = T[] | { isIncomplete: boolean; items: T[] } | null;

export interface CompletionTrigger {
  triggerKind: 1 | 2;
  triggerCharacter?: string;
}

interface PlainInsert {
  text: string;
  cursor: number;
}

const INVOKED = 1;
const TRIGGER_CHARACTER = 2;
const SNIPPET_FORMAT = 2;

const identifierBeforeCursor = /\w*$/;
const identifierPrefix = /^\w*$/;
const callableLabel = /^([\w.:]+)(\(.*\))$/;

const completionKinds = [
  "text", "method", "function", "constructor", "field", "variable", "class", "interface", "module",
  "property", "unit", "value", "enum", "keyword", "snippet", "color", "file", "reference", "folder",
  "enummember", "constant", "struct", "event", "operator", "typeparameter",
];

export function lspPosition(doc: Text, offset: number): LspPosition {
  const line = doc.lineAt(offset);
  return { line: line.number - 1, character: offset - line.from };
}

function documentOffset(doc: Text, position: LspPosition): number {
  const lineNumber = Math.min(position.line + 1, doc.lines);
  const line = doc.line(lineNumber);

  return Math.min(line.from + position.character, line.to);
}

export function completionTrigger(context: CompletionContext, triggerCharacters: string[] = []): CompletionTrigger | null {
  if (context.explicit) return { triggerKind: INVOKED };

  const previous = context.state.sliceDoc(context.pos - 1, context.pos);
  if (triggerCharacters.includes(previous)) return { triggerKind: TRIGGER_CHARACTER, triggerCharacter: previous };

  return context.matchBefore(/\w+$/) ? { triggerKind: INVOKED } : null;
}

export function completionResult<T extends LspCompletionItem>(
  context: CompletionContext,
  response: LspCompletionResponse<T>,
  attachDocs: (completion: Completion, items: T[]) => void,
): CompletionResult | null {
  if (!response) return null;

  const items = Array.isArray(response) ? response : response.items;
  const isIncomplete = !Array.isArray(response) && response.isIncomplete;
  if (items.length === 0) return null;

  const word = context.matchBefore(identifierBeforeCursor);
  const hasDocumentEdits = items.some((item) => item.textEdit || item.additionalTextEdits?.length);

  const options = groupOverloads(items).map((overloads) => {
    const completion = toCompletion(overloads);
    attachDocs(completion, overloads);

    return completion;
  });

  return {
    from: word?.from ?? context.pos,
    options,
    validFor: isIncomplete || hasDocumentEdits ? undefined : identifierPrefix,
    map: hasDocumentEdits ? () => null : undefined,
  };
}

function groupOverloads<T extends LspCompletionItem>(items: T[]): T[][] {
  const groups = new Map<string | T, T[]>();

  for (const item of items) {
    const name = callableLabel.exec(item.label)?.[1];
    const key = name && !item.textEdit ? JSON.stringify([name, item.insertText, item.kind]) : item;
    const group = groups.get(key);

    if (group) group.push(item);
    else groups.set(key, [item]);
  }

  return [...groups.values()];
}

function toCompletion(overloads: LspCompletionItem[]): Completion {
  const item = overloads.reduce((longest, other) => (other.label.length > longest.label.length ? other : longest));
  const kind = item.kind ? completionKinds[item.kind - 1] : undefined;
  const isDeprecated = overloads.every(({ deprecated }) => deprecated);

  const [, name = item.label, parameters] = callableLabel.exec(item.label) ?? [];
  const label = item.filterText ?? name;

  const completion: Completion = {
    label,
    displayLabel: label === name ? undefined : name,
    detail: parameters ?? item.detail,
    type: isDeprecated ? `${kind} deprecated` : kind,
    apply: (view: EditorView, _completion: Completion, from: number, to: number) => {
      view.dispatch(completionTransaction(view.state, item, completion, from, to));
    },
  };

  return completion;
}

export function completionTransaction(
  state: EditorState,
  item: LspCompletionItem,
  completion: Completion,
  from: number,
  to: number,
): TransactionSpec {
  const edit = item.textEdit;
  const range = edit && ("range" in edit ? edit.range : edit.replace);
  const editFrom = range ? documentOffset(state.doc, range.start) : from;
  const editTo = range ? documentOffset(state.doc, range.end) : to;

  const raw = edit?.newText ?? item.insertText ?? item.label;
  const plain = item.insertTextFormat === SNIPPET_FORMAT ? expandSnippet(raw) : { text: raw, cursor: raw.length };
  const indent = /^\s*/.exec(state.doc.lineAt(editFrom).text)?.[0] ?? "";
  const insert = indentContinuationLines(plain, indent);

  const additional = (item.additionalTextEdits ?? []).map((extra) => ({
    from: documentOffset(state.doc, extra.range.start),
    to: documentOffset(state.doc, extra.range.end),
    insert: extra.newText,
  }));

  const main = state.changes({ from: editFrom, to: editTo, insert: insert.text });
  const extra = state.changes(additional).map(main, true);
  const anchor = extra.mapPos(main.mapPos(editFrom, -1) + insert.cursor, 1);

  return {
    changes: main.compose(extra),
    selection: { anchor },
    scrollIntoView: true,
    userEvent: "input.complete",
    annotations: pickedCompletion.of(completion),
  };
}

function indentContinuationLines({ text, cursor }: PlainInsert, indent: string): PlainInsert {
  const before = text.slice(0, cursor).replaceAll("\n", `\n${indent}`);
  const after = text.slice(cursor).replaceAll("\n", `\n${indent}`);

  return { text: before + after, cursor: before.length };
}

export function expandSnippet(snippet: string): PlainInsert {
  const tabstops = new Map<number, number>();
  let text = "";
  let index = 0;

  function readNumber(): number | null {
    const digits = /^\d+/.exec(snippet.slice(index))?.[0];
    if (!digits) return null;

    index += digits.length;

    return Number(digits);
  }

  function readName(): void {
    index += /^[A-Za-z_]\w*/.exec(snippet.slice(index))?.[0].length ?? 0;
  }

  function recordTabstop(tabstop: number | null): void {
    if (tabstop !== null && !tabstops.has(tabstop)) tabstops.set(tabstop, text.length);
  }

  function readChoice(): void {
    const close = snippet.indexOf("|}", index);
    const end = close === -1 ? snippet.length : close;
    const choices = snippet.slice(index, end);

    text += choices.split(",")[0].replaceAll(/\\(.)/g, "$1");
    index = end + 1;
  }

  function readUntil(stop: string | null): void {
    while (index < snippet.length) {
      const char = snippet[index];
      if (char === stop) return;

      const next = snippet[index + 1];
      if (char === "\\" && (next === "\\" || next === "$" || next === "}")) {
        text += next;
        index += 2;
        continue;
      }

      if (char !== "$") {
        text += char;
        index++;
        continue;
      }

      index++;

      if (snippet[index] !== "{") {
        const tabstop = readNumber();
        if (tabstop === null) readName();
        recordTabstop(tabstop);
        continue;
      }

      index++;

      const tabstop = readNumber();
      if (tabstop === null) readName();
      recordTabstop(tabstop);

      if (snippet[index] === ":") {
        index++;
        readUntil("}");
      } else if (snippet[index] === "|") {
        index++;
        readChoice();
      }

      index++;
    }
  }

  readUntil(null);

  const firstTabstop = [...tabstops.keys()].filter((tabstop) => tabstop > 0).sort((a, b) => a - b)[0];
  const cursor = tabstops.get(firstTabstop ?? 0) ?? text.length;

  return { text, cursor };
}
