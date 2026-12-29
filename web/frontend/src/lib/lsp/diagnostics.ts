interface ServerDiagnostic {
  from: number;
  to: number;
  message: string;
}

const deprecation = /^Deprecated\.\((.*)\)$/s;
const argumentCount = /^This function (requires|expects a maximum of) (\d+) argument\(s\) but instead it is receiving (\d+)\.$/;

const luaLiterals = /--\[(=*)\[[\s\S]*?\]\1\]|(?:--|\/\/).*|\/\*[\s\S]*?\*\/|\[(=*)\[[\s\S]*?\]\2\]|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g;
const methodName = /:\s*\w+\s*$/;

export function blankLiterals(source: string): string {
  return source.replace(luaLiterals, (literal) => " ".repeat(literal.length));
}

export function readableMessage({ from, to, message }: ServerDiagnostic, code: string): string {
  const [, kind, limit, received] = argumentCount.exec(message) ?? [];
  if (!kind) return message.replace(deprecation, "Deprecated. $1");

  // a missing argument is reported on the whole call, an extra one on the argument itself
  const isMissing = kind === "requires";
  const callee = code.slice(0, enclosingParenthesis(code, isMissing ? to - 1 : from));

  // the server counts the implicit self
  const implicit = methodName.test(callee) ? 1 : 0;
  const expected = Number(limit) - implicit;
  const noun = expected === 1 ? "argument" : "arguments";

  return `This function ${isMissing ? "needs at least" : "takes at most"} ${expected} ${noun} but gets ${Number(received) - implicit}.`;
}

function enclosingParenthesis(code: string, position: number): number {
  let depth = 0;

  for (let index = position - 1; index >= 0; index--) {
    if (")]}".includes(code[index])) depth++;
    if ("([{".includes(code[index]) && depth-- === 0) return index;
  }

  return 0;
}
