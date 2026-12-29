import assert from "node:assert/strict";
import { test } from "node:test";
import { blankLiterals, readableMessage } from "../src/lib/lsp/diagnostics.ts";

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
