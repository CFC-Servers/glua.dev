import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCall, simplifyDeclaration, withoutEventTypes } from "../src/lib/lsp/signature.ts";

test("calls lose the server's prefixes and keep optional parameters", () => {
  assert.deepEqual(parseCall("(method) Entity:SetPos(position: Vector, teleport?: boolean)\n"), {
    name: "Entity:SetPos",
    parameters: [
      { name: "position", optional: false, type: "Vector" },
      { name: "teleport", optional: true, type: "boolean" },
    ],
    returns: [],
  });

  assert.equal(parseCall("function _G.print(...any)")?.name, "print");
  assert.deepEqual(parseCall("function _G.print(...any)")?.parameters, [{ name: "...", optional: false, type: "any" }]);
});

test("numbered return values are read as a list", () => {
  const call = parseCall("function net.ReadData()\n  -> string\n  2. table<string, number>\n 10. number");
  assert.deepEqual(call?.returns, ["string", "table<string, number>", "number"]);
});

test("commas inside callbacks and generic types do not split a parameter", () => {
  const callback = "fun(sender: Player, text: string):string?";
  const call = parseCall(`(global) hook.Add: fun(eventName: "PlayerSay", values: table<string, number>, func: ${callback})`);

  assert.equal(call?.name, "hook.Add");
  assert.deepEqual(call?.parameters.map(({ type }) => type), [
    '"PlayerSay"',
    "table<string, number>",
    "fun(sender: Player, text: string): string?",
  ]);
});

test("completions do not show the types of an arbitrary event", () => {
  const call = parseCall('function hook.Add(eventName: "Think", identifier: any, func: fun(num: number):any)');
  assert.ok(call);

  assert.deepEqual(withoutEventTypes(call).parameters.map(({ type }) => type), ["string", "any", "function"]);
});

test("values are not calls", () => {
  assert.equal(parseCall("(global) MASK_SOLID: integer = 33570827"), null);
  assert.equal(parseCall("local target: Entity {\n    Activate: function,\n}"), null);
});

test("class field dumps collapse while local table fields stay", () => {
  const table = "local foo: {\n    a: integer = 1,\n}";

  assert.equal(simplifyDeclaration("local target: Entity {\n    Activate: function,\n    ...(+545)\n}"), "local target: Entity");
  assert.equal(simplifyDeclaration("(global) player: {\n    GetAll: function,\n    ...(+2)\n}"), "player");
  assert.equal(simplifyDeclaration(table), table);
});
