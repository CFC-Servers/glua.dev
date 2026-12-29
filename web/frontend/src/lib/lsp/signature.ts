export interface Parameter {
  name: string;
  optional: boolean;
  type: string;
}

export interface CallSignature {
  name: string;
  parameters: Parameter[];
  returns: string[];
}

const symbolKind = /^(?:\(\w+\) )+/;
const callStart = /^(?:local )?(?:function )?(?:_G\.)?([\w.:]*?)\s*(?:: fun)?\(/;
const parameterParts = /^(\.\.\.|\w+)(\?)?:?\s*([\s\S]*)$/;
const nextReturn = /\n(?=\s*\d+\. )/;
const returnPrefix = /^\s*(?:->|\d+\.)\s*/;

const classFields = /^(.+: (?!table\b)[\w.|]+) \{\n[\s\S]*\}$/;
const libraryFields = /^(.+): \{\n(?:\s+(?:\w+: function,|\.\.\.\(\+\d+\))\n)+\}$/;

export function parseCall(source: string): CallSignature | null {
  const [, declaration = "", returnTypes = ""] = /^(.*)\n?([\s\S]*)$/.exec(source.trim().replace(symbolKind, "")) ?? [];

  const start = callStart.exec(declaration);
  if (!start) return null;

  const { items, end } = readList(declaration, start[0].length);
  const inlineReturn = declaration.slice(end + 1);
  if (inlineReturn && !inlineReturn.startsWith(":")) return null;

  const returns = inlineReturn
    ? readList(inlineReturn, 1).items
    : returnTypes.split(nextReturn).map((type) => type.replace(returnPrefix, "")).filter(Boolean);

  return { name: start[1] || "function", parameters: items.map(parseParameter), returns };
}

export function simplifyDeclaration(source: string): string {
  return source.trim().replace(symbolKind, "").replace(classFields, "$1").replace(libraryFields, "$1");
}

// the server documents an uncalled hook.Add with the types of one arbitrary event
export function withoutEventTypes(call: CallSignature): CallSignature {
  const isEventOverload = call.parameters.some(({ type }) => type.startsWith('"'));
  if (!isEventOverload) return call;

  const parameters = call.parameters.map((parameter) => {
    const type = parameter.type.replace(/^".*"$/, "string").replace(/^fun\(.*$/, "function");
    return { ...parameter, type };
  });

  return { ...call, parameters };
}

function parseParameter(source: string): Parameter {
  const [, name = source, optional, type = ""] = parameterParts.exec(source) ?? [];
  return { name, optional: optional === "?", type: type.replaceAll(/\):(?=\S)/g, "): ") };
}

function readList(source: string, from: number): { items: string[]; end: number } {
  const items = [""];
  let depth = 1;
  let end = from;

  for (; end < source.length; end++) {
    const char = source[end];
    if ("([{<".includes(char)) depth++;
    if (")]}>".includes(char)) depth--;
    if (depth === 0) break;

    if (char === "," && depth === 1) items.push("");
    else items[items.length - 1] += char;
  }

  return { items: items.map((item) => item.trim()).filter(Boolean), end };
}
