import type { StreamParser, StringStream } from "@codemirror/language";
import { gluaGlobalNames, gluaLibraryNames } from "./glua-builtins.generated";

interface LuaState {
  tokenizer: (stream: StringStream, state: LuaState) => string | null;
  indentDepth: number;
}

const keywords = /^(and|break|continue|do|else|elseif|end|false|for|function|if|in|local|nil|not|or|repeat|return|then|true|until|while)$/;
const luaBuiltins = /^(_G|assert|collectgarbage|dofile|error|getfenv|getmetatable|ipairs|load|loadfile|loadstring|module|next|pairs|pcall|print|rawequal|rawget|rawset|require|select|setfenv|setmetatable|tonumber|tostring|type|unpack|xpcall|coroutine|table|io|os|string|math|debug|package)$/;
const gluaLibraries = new RegExp(`^(${gluaLibraryNames.join("|")})$`);
const gluaGlobals = new RegExp(`^(${gluaGlobalNames.join("|")})$`);
const specials = /^(self|_VERSION)$/;
const indentTokens = /^(function|for|if|repeat|while|do)$/;
const dedentTokens = /^(end|until)$/;
const dedentPartial = /^\s*(end|until|else|elseif)\b/;
const indentUnit = 2;

function normal(stream: StringStream, state: LuaState): string | null {
  const ch = stream.next();
  if (ch == null) return null;

  // comment forms: --, --[[ ]], // and /* */
  if (ch === "-" && stream.eat("-")) {
    if (stream.match(/\[=*\[/, false)) {
      stream.next();
      return longBracket(stream, state, "comment");
    }
    stream.skipToEnd();
    return "comment";
  }
  if (ch === "/" && stream.eat("/")) {
    stream.skipToEnd();
    return "comment";
  }
  if (ch === "/" && stream.eat("*")) {
    state.tokenizer = blockComment;
    return "comment";
  }

  // strings and long brackets
  if (ch === "\"" || ch === "'") return string(ch)(stream, state);
  if (ch === "[" && stream.match(/=*\[/, false)) return longBracket(stream, state, "string");

  // numbers, including exponents and leading-dot floats
  if (/\d/.test(ch)) {
    stream.eatWhile(/[\w.]/);

    const endsOnExponentMarker = /[eE]$/.test(stream.current());
    const nextIsSign = stream.peek() === "+" || stream.peek() === "-";
    if (endsOnExponentMarker && nextIsSign) {
      stream.next();
      stream.eatWhile(/\w/);
    }

    return "number";
  }
  if (ch === "." && /\d/.test(stream.peek() ?? "")) {
    stream.eatWhile(/[\w.]/);
    return "number";
  }

  // identifiers
  if (/[\w_]/.test(ch)) {
    stream.eatWhile(/[\w_]/);
    return "variable";
  }

  // operators and punctuation
  if (ch === "<" || ch === ">") {
    stream.eat("=");
    return "operator";
  }
  if ((ch === "=" || ch === "~" || ch === ":") && stream.eat("=")) {
    return "operator";
  }
  if (ch === "&" && stream.eat("&")) return "operator";
  if (ch === "|" && stream.eat("|")) return "operator";
  if (ch === "!") {
    stream.eat("=");
    return "operator";
  }
  if (/[{}(\[\].,;]/.test(ch)) return "bracket";

  return "operator";
}

function string(quote: string) {
  return (stream: StringStream, state: LuaState): string => {
    let escaped = false;
    let ch: string | void;
    while ((ch = stream.next()) != null) {
      if (ch === quote && !escaped) break;
      escaped = !escaped && ch === "\\";
    }
    if (!escaped) state.tokenizer = normal;
    return "string";
  };
}

function blockComment(stream: StringStream, state: LuaState): string {
  let ch: string | void;
  while ((ch = stream.next()) != null) {
    if (ch === "*" && stream.eat("/")) {
      state.tokenizer = normal;
      break;
    }
  }

  return "comment";
}

// positioned right after the first "[" of a long bracket
function longBracket(stream: StringStream, state: LuaState, style: string): string {
  let level = 0;
  while (stream.eat("=")) level++;
  if (!stream.eat("[")) return style;
  const stop = "]" + "=".repeat(level) + "]";
  state.tokenizer = (stream, state) => {
    let ch: string | void;
    while ((ch = stream.next()) != null) {
      if (ch === "]" && stream.current().endsWith(stop)) {
        state.tokenizer = normal;
        break;
      }
    }
    return style;
  };

  return style;
}

export const lua: StreamParser<LuaState> = {
  name: "lua",
  startState: () => ({ tokenizer: normal, indentDepth: 0 }),
  token(stream, state) {
    if (stream.eatSpace()) return null;

    let style = state.tokenizer(stream, state);
    const tokenText = stream.current();

    if (style === "variable") {
      if (keywords.test(tokenText)) style = "keyword";
      else if (luaBuiltins.test(tokenText) || gluaLibraries.test(tokenText) || gluaGlobals.test(tokenText)) style = "builtin";
      else if (specials.test(tokenText)) style = "variable-2";
    }

    if (style !== "comment" && style !== "string") {
      if (indentTokens.test(tokenText)) {
        // the do of a for/while header doesn't open its own block
        const textBeforeToken = stream.string.slice(0, stream.start);
        const isLoopDo = tokenText === "do" && /\b(?:for|while)\b/.test(textBeforeToken);
        if (!isLoopDo) ++state.indentDepth;
      } else if (dedentTokens.test(tokenText)) --state.indentDepth;
    }

    return style;
  },
  indent(state, textAfter) {
    const startsWithCloser = dedentPartial.test(textAfter);

    return indentUnit * (state.indentDepth - (startsWithCloser ? 1 : 0));
  },
  languageData: {
    commentTokens: { line: "--", block: { open: "--[[", close: "]]" } },
    closeBrackets: { brackets: ["(", "[", "{", "'", "\""] },
    indentOnInput: /^\s*(?:end|else|elseif|until)\s*$/,
  },
};
