import type { StreamParser, StringStream } from "@codemirror/language";

interface LuaState {
  basecol: number;
  indentDepth: number;
  cur: (stream: StringStream, state: LuaState) => string | null;
}

const keywords = /^(and|break|continue|do|else|elseif|end|false|for|function|if|in|local|nil|not|or|repeat|return|then|true|until|while)$/;
const builtins = /^(_G|assert|collectgarbage|dofile|error|getfenv|getmetatable|ipairs|load|loadfile|loadstring|module|next|pairs|pcall|print|rawequal|rawget|rawset|require|select|setfenv|setmetatable|tonumber|tostring|type|unpack|xpcall|coroutine|table|io|os|string|math|debug|package|hook|timer|util|net|surface|sound|game|engine|concommand|http|team|weapons|ammo|effects|duplicator|mesh|physenv|render|scripted_ents|spawnmenu|sql|undo|usermessage|constraint|nav|player|ents|input|cookie|file|jit|killicon|language|notification|IsValid|PrintMessage|CurTime|FrameTime|RealTime|SysTime|Entity|Player|Color|Vector|Angle|Material|CLIENT|SERVER|GAMEMODE)$/;
const specials = /^(self|_VERSION)$/;
const indentTokens = /^(function|for|if|repeat|while|do)$/;
const dedentTokens = /^(end|until)$/;
const dedentPartial = /^\s*(end|until|else|elseif)\b/;
const indentUnit = 2;

function normal(stream: StringStream, state: LuaState): string | null {
  const ch = stream.next();
  if (ch == null) return null;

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
    state.cur = (s, st) => {
      let c: string | void;
      while ((c = s.next()) != null) {
        if (c === "*" && s.eat("/")) {
          st.cur = normal;
          break;
        }
      }
      return "comment";
    };
    return "comment";
  }
  if (ch === "\"" || ch === "'") return string(ch)(stream, state);
  if (ch === "[" && stream.match(/=*\[/, false)) return longBracket(stream, state, "string");
  if (/\d/.test(ch)) {
    stream.eatWhile(/[\w.]/);
    if (/[eE]/.test(stream.current().slice(-1)) && /^[+-]$/.test(stream.peek() ?? "")) {
      stream.next();
      stream.eatWhile(/\w/);
    }
    return "number";
  }
  if (ch === "." && /\d/.test(stream.peek() ?? "")) {
    stream.eatWhile(/[\w.]/);
    return "number";
  }
  if (/[\w_]/.test(ch)) {
    stream.eatWhile(/[\w_]/);
    return "variable";
  }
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
    if (!escaped) state.cur = normal;
    return "string";
  };
}

// positioned right after the first "[" of a long bracket
function longBracket(stream: StringStream, state: LuaState, style: string): string {
  let level = 0;
  while (stream.eat("=")) level++;
  if (!stream.eat("[")) return style;
  const stop = "]" + "=".repeat(level) + "]";
  state.cur = (s, st) => {
    let ch: string | void;
    while ((ch = s.next()) != null) {
      if (ch === "]" && s.current().endsWith(stop)) {
        st.cur = normal;
        break;
      }
    }
    return style;
  };
  return style;
}

export const lua: StreamParser<LuaState> = {
  name: "lua",
  startState: () => ({ basecol: 0, indentDepth: 0, cur: normal }),
  token(stream, state) {
    if (stream.eatSpace()) return null;
    let style = state.cur(stream, state);
    const word = stream.current();
    if (style === "variable") {
      if (keywords.test(word)) style = "keyword";
      else if (builtins.test(word)) style = "builtin";
      else if (specials.test(word)) style = "variable-2";
    }
    if (style !== "comment" && style !== "string") {
      if (indentTokens.test(word)) {
        // the do of a for/while header doesn't open its own block
        const isLoopDo = word === "do" && /\b(?:for|while)\b/.test(stream.string.slice(0, stream.start));
        if (!isLoopDo) ++state.indentDepth;
      } else if (dedentTokens.test(word)) --state.indentDepth;
    }
    return style;
  },
  indent(state, textAfter) {
    const closing = dedentPartial.test(textAfter);
    return state.basecol + indentUnit * (state.indentDepth - (closing ? 1 : 0));
  },
  languageData: {
    commentTokens: { line: "--", block: { open: "--[[", close: "]]" } },
    closeBrackets: { brackets: ["(", "[", "{", "'", "\""] },
    indentOnInput: /^\s*(?:end|else|elseif|until)\s*$/,
  },
};
