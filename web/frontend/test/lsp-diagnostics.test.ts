import assert from "node:assert/strict";
import { test } from "node:test";
import { forEachDiagnostic, linter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { EditorState } from "@codemirror/state";
import { blankLiterals, calmDiagnostics, finishedWriting, readableMessage } from "../src/lib/lsp/diagnostics.ts";

const missing = "This function requires 3 argument(s) but instead it is receiving 1.";
const extra = "This function expects a maximum of 2 argument(s) but instead it is receiving 3.";

function read(source: string, reported: string, message: string) {
  const from = source.lastIndexOf(reported);
  return readableMessage({ from, to: from + reported.length, message }, blankLiterals(source));
}

test("method calls do not count the implicit self", () => {
  for (const call of ["ent:Set()", "ent:Set ()", "Entity(1):Set()", 'ent:Set(")", a.b(1), "(") ', "ent:Set({ f(1) } -- )\n)"]) {
    assert.equal(read(call, call.trim(), missing), "This function needs at least 2 arguments but gets 0.", call);
  }

  assert.equal(read("ent:Set(f(1), 2, g(3))", "g(3)", extra), "This function takes at most 1 argument but gets 2.");
});

test("plain calls keep the server's count", () => {
  for (const call of ["ent.Set(ent)", "net.Set(ent:Get())", 'Set("a:b")']) {
    assert.equal(read(call, call, missing), "This function needs at least 3 arguments but gets 1.", call);
  }

  assert.equal(read("ent:Run(math.abs(1, 2))", "2", extra), "This function takes at most 2 arguments but gets 3.");
});

test("deprecation reasons read as a sentence and other messages stay as they are", () => {
  assert.equal(read("a()", "a()", "Deprecated.(Use b instead.)"), "Deprecated. Use b instead.");
  assert.equal(read("a()", "a()", "Unused local `a`."), "Unused local `a`.");
});

function problem(from: number, message: string, severity: Diagnostic["severity"] = "warning"): Diagnostic {
  return { from, to: from + 1, message, severity };
}

function editor(doc: string) {
  let state = EditorState.create({ doc, extensions: [linter(null), calmDiagnostics(() => document.createTextNode(""))] });

  return {
    type: (at: number, insert: string) => {
      state = state.update({ changes: { from: at, insert }, userEvent: "input.type" }).state;
    },
    report: (...problems: Diagnostic[]) => {
      state = state.update(setDiagnostics(state, problems)).state;
    },
    finish: () => {
      state = state.update({ effects: finishedWriting.of(null) }).state;
    },
    visible: () => {
      const messages: string[] = [];
      forEachDiagnostic(state, ({ message }) => messages.push(message));
      return messages;
    },
  };
}

test("new problems wait until writing has finished", () => {
  const { type, report, finish, visible } = editor("one\ntwo\n");

  report(problem(0, "old"), problem(1, "fixable"));
  assert.deepEqual(visible(), ["old", "fixable"]);

  type(8, "x");
  report(problem(0, "old"), problem(8, "new"));
  assert.deepEqual(visible(), ["old"]);

  finish();
  assert.deepEqual(visible(), ["old", "new"]);
});

test("one mistake shows one error", () => {
  const { report, visible } = editor("one\ntwo\n");

  report(problem(0, "first", "error"), problem(2, "warning"), problem(4, "second", "error"));
  assert.deepEqual(visible(), ["first"]);

  report(problem(2, "warning"));
  assert.deepEqual(visible(), ["warning"]);
});

test("style hints are dropped and unused code is kept", () => {
  const { report, visible } = editor("one\ntwo\n");

  report(problem(0, "Line with spaces only.", "info"), problem(1, "Empty block.", "info"), problem(4, "Unused local `a`.", "info"));
  assert.deepEqual(visible(), ["Unused local `a`."]);
});
