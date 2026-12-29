import assert from "node:assert/strict";
import { test } from "node:test";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import {
  completionResult,
  completionTransaction,
  completionTrigger,
  expandSnippet,
  type LspCompletionItem,
} from "../src/lib/lsp/completion.ts";
import { disabledFeatureRules } from "../src/lib/lsp/settings.ts";

const luaTriggers = [".", ":", "(", " "];

function complete(doc: string, item: LspCompletionItem) {
  const state = EditorState.create({ doc, selection: { anchor: doc.length } });
  const context = new CompletionContext(state, doc.length, false);
  const result = completionResult(context, [item], () => undefined);
  assert.ok(result);

  const option = result.options[0];
  const spec = completionTransaction(state, item, option, result.from, doc.length);
  const next = state.update(spec).state;

  return { option, text: next.doc.toString(), cursor: next.selection.main.head };
}

test("completing inside a call keeps the call prefix", () => {
  const { text, cursor } = complete("print(Enti", { label: "Entity" });

  assert.equal(text, "print(Entity");
  assert.equal(cursor, text.length);
});

test("completing after a keyword keeps the keyword", () => {
  const { text } = complete("if tru", { label: "true" });
  assert.equal(text, "if true");
});

test("method completion after a colon trigger keeps the receiver", () => {
  const state = EditorState.create({ doc: "ply:" });
  const context = new CompletionContext(state, 4, false);

  assert.deepEqual(completionTrigger(context, luaTriggers), { triggerKind: 2, triggerCharacter: ":" });
  assert.equal(complete("ply:", { label: "Nick", insertText: "Nick" }).text, "ply:Nick");
});

test("plain whitespace without a trigger character does not request completions", () => {
  const state = EditorState.create({ doc: "x =\n" });
  const context = new CompletionContext(state, 4, false);

  assert.equal(completionTrigger(context, luaTriggers), null);
});

test("snippet items insert their text instead of the display label", () => {
  const item = { label: "if .. then", insertText: "if $1 then\n\t$0\nend", insertTextFormat: 2 };
  const { text, cursor } = complete("  if", item);

  assert.equal(text, "  if  then\n  \t\n  end");
  assert.equal(cursor, "  if ".length);
});

test("filter text is matched while the server label is displayed", () => {
  const { option } = complete("fo", { label: "for .. in", filterText: "for", insertText: "for" });

  assert.equal(option.label, "for");
  assert.equal(option.displayLabel, "for .. in");
});

test("server text edits are refreshed after a backspace and preserve punctuation", () => {
  const state = EditorState.create({ doc: "print(t.has, 42)" });
  const context = new CompletionContext(state, 11, false);
  const start = { line: 0, character: 7 };
  const end = { line: 0, character: 11 };
  const newText = '["has-hyphen"]';
  const item = { label: "has-hyphen", textEdit: { range: { start, end }, newText } };
  const result = completionResult(context, [item], () => undefined);
  assert.ok(result?.map);

  const deletion = state.update({ changes: { from: 10, to: 11 } });
  assert.equal(result.map(result, deletion.changes), null);

  const freshItem = { ...item, textEdit: { range: { start, end: { line: 0, character: 10 } }, newText } };
  const freshContext = new CompletionContext(deletion.state, 10, false);
  const freshResult = completionResult(freshContext, [freshItem], () => undefined);
  assert.ok(freshResult);

  const spec = completionTransaction(deletion.state, freshItem, freshResult.options[0], freshResult.from, 10);
  assert.equal(deletion.state.update(spec).newDoc.toString(), 'print(t["has-hyphen"], 42)');
});

test("additional edits keep the cursor after the main insertion", () => {
  const start = { line: 0, character: 0 };
  const item = { label: "util", additionalTextEdits: [{ range: { start, end: start }, newText: "local util = require(\"util\")\n" }] };
  const { text, cursor } = complete("ut", item);

  assert.equal(text, "local util = require(\"util\")\nutil");
  assert.equal(cursor, text.length);
});

test("snippet expansion handles placeholders, choices, variables and escapes", () => {
  assert.deepEqual(expandSnippet("hook.Add(${1:\"Think\"}, $2)"), { text: "hook.Add(\"Think\", )", cursor: 9 });
  assert.deepEqual(expandSnippet("${1|a,b|} \\$x $TM_FILENAME"), { text: "a $x ", cursor: 0 });
  assert.deepEqual(expandSnippet("end"), { text: "end", cursor: 3 });
});

test("postfix snippets preserve Lua string escapes", () => {
  const text = 'pcall(print, "first\\nsecond")';

  assert.deepEqual(expandSnippet(text), { text, cursor: text.length });
});

test("hover and diagnostic settings hide independent tooltip content", () => {
  const all = { hover: true, completionDocs: true, diagnostics: true };
  const hoverOff = Object.keys(disabledFeatureRules({ ...all, hover: false }));
  const diagnosticsOff = Object.keys(disabledFeatureRules({ ...all, diagnostics: false })).join(",");

  assert.deepEqual(hoverOff, []);
  assert.match(diagnosticsOff, /\.cm-lintPoint/);
  assert.match(diagnosticsOff, /\.cm-tooltip-lint/);
  assert.doesNotMatch(diagnosticsOff, /\.cm-tooltip-hover(,|$)/);
});
