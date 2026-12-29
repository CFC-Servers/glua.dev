import { forEachDiagnostic, setDiagnosticsEffect, type Diagnostic } from "@codemirror/lint";
import { EditorState, Prec, StateEffect, StateField, type Extension, type Transaction } from "@codemirror/state";
import { keymap, ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";

interface ServerDiagnostic {
  from: number;
  to: number;
  message: string;
}

interface Draft {
  isWriting: boolean;
  problems: readonly Diagnostic[];
}

// long enough for the server to check the last edit
const settleDelay = 1500;

const inertCode = /^(Unused|Unreachable code|Unable to execute code)/;
const argumentCount = /^This function (requires|expects a maximum of) (\d+) argument\(s\) but instead it is receiving (\d+)\.$/;

const rewrites: [RegExp, string][] = [
  [/^Deprecated\.\((.*)\)$/s, "Deprecated. $1"],
  [/^Missed symbol (`.+`)\.$/, "Missing $1."],
  [/^Miss corresponding (`.+`) \.$/, "This has no matching $1."],
  [/^Unexpected <exp> \.$/, "This is not a complete statement."],
  [/^<exp> expected\.$/, "A value is missing here."],
];

const luaLiterals = /--\[(=*)\[[\s\S]*?\]\1\]|(?:--|\/\/).*|\/\*[\s\S]*?\*\/|\[(=*)\[[\s\S]*?\]\2\]|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g;
const methodName = /:\s*\w+\s*$/;

const problemsReceived = StateEffect.define<readonly Diagnostic[]>();
export const finishedWriting = StateEffect.define<null>();

const draft = StateField.define<Draft>({
  create: () => ({ isWriting: false, problems: [] }),

  update({ isWriting, problems }, transaction) {
    if (transaction.docChanged) problems = problems.map((problem) => mapProblem(problem, transaction));

    for (const effect of transaction.effects) {
      if (effect.is(problemsReceived)) problems = effect.value;
      if (effect.is(finishedWriting)) isWriting = false;
    }

    if (isTyping(transaction)) isWriting = true;

    return { isWriting, problems };
  },
});

const writingObserver = ViewPlugin.fromClass(
  class {
    private readonly view: EditorView;
    private timer?: ReturnType<typeof setTimeout>;

    constructor(view: EditorView) {
      this.view = view;
    }

    update(update: ViewUpdate): void {
      if (update.docChanged) clearTimeout(this.timer);
      if (hasPasted(update) || hasLeftLine(update)) this.settle();
    }

    settle(): void {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => showHeldProblems(this.view), settleDelay);
    }

    destroy(): void {
      clearTimeout(this.timer);
    }
  },
  {
    eventObservers: {
      blur(_event, view) {
        // switching to another window keeps the editor as the active element
        if (view.root.activeElement !== view.contentDOM) this.settle();
      },
    },
  },
);

// the editor's own bindings for these keys still run
const revealingKeys = Prec.highest(keymap.of([
  { key: "Mod-Enter", run: settleProblems },
  { key: "Ctrl-Enter", run: settleProblems },
  { key: "Mod-Shift-m", run: showHeldProblems },
  { key: "F8", run: showHeldProblems },
]));

export function calmDiagnostics(renderMessage: (message: string) => Node): Extension {
  const filter = EditorState.transactionFilter.of((transaction) => {
    const { startState } = transaction;
    const reported = reportedProblems(transaction);

    if (reported) {
      const code = blankLiterals(startState.doc.toString());

      const problems = reported.filter(isWorthShowing).map((problem) => {
        const message = readableMessage(problem, code);
        return { ...problem, message, renderMessage: () => renderMessage(message) };
      });

      const visible = visibleProblems(startState, problems, startState.field(draft).isWriting);

      return [transaction, { effects: [problemsReceived.of(problems), setDiagnosticsEffect.of(visible)] }];
    }

    if (transaction.effects.some((effect) => effect.is(finishedWriting))) {
      const visible = visibleProblems(startState, startState.field(draft).problems, false);
      return [transaction, { effects: setDiagnosticsEffect.of(visible) }];
    }

    return transaction;
  });

  return [draft, filter, writingObserver, revealingKeys];
}

function settleProblems(view: EditorView): boolean {
  view.plugin(writingObserver)?.settle();
  return false;
}

function showHeldProblems(view: EditorView): boolean {
  view.dispatch({ effects: finishedWriting.of(null) });
  return false;
}

function reportedProblems(transaction: Transaction): readonly Diagnostic[] | undefined {
  return transaction.effects.flatMap((effect) => (effect.is(setDiagnosticsEffect) ? [effect.value] : [])).at(-1);
}

function isWorthShowing({ severity, message }: Diagnostic): boolean {
  return severity === "error" || severity === "warning" || inertCode.test(message);
}

function visibleProblems(state: EditorState, problems: readonly Diagnostic[], isWriting: boolean): Diagnostic[] {
  const lineAndMessage = (from: number, message: string) => `${state.doc.lineAt(from).number}:${message}`;

  const alreadyVisible = new Set<string>();
  forEachDiagnostic(state, ({ message }, from) => alreadyVisible.add(lineAndMessage(from, message)));

  // one syntax error makes the server misread the code after it
  const syntaxError = problems.find(({ severity }) => severity === "error");

  return problems.filter((problem) => {
    if (alreadyVisible.has(lineAndMessage(problem.from, problem.message))) return true;
    if (isWriting) return false;

    return !syntaxError || problem === syntaxError;
  });
}

function mapProblem(problem: Diagnostic, { changes }: Transaction): Diagnostic {
  const from = changes.mapPos(problem.from, 1);
  const to = Math.max(from, changes.mapPos(problem.to, -1));

  return { ...problem, from, to };
}

function isTyping(transaction: Transaction): boolean {
  return transaction.docChanged && (transaction.isUserEvent("input") || transaction.isUserEvent("delete"));
}

function hasPasted({ transactions }: ViewUpdate): boolean {
  return transactions.some((transaction) => transaction.isUserEvent("input.paste"));
}

function hasLeftLine({ docChanged, selectionSet, startState, state }: ViewUpdate): boolean {
  if (docChanged || !selectionSet) return false;

  const previousLine = state.doc.lineAt(startState.selection.main.head);
  const currentLine = state.doc.lineAt(state.selection.main.head);

  return previousLine.number !== currentLine.number;
}

export function blankLiterals(source: string): string {
  return source.replace(luaLiterals, (literal) => " ".repeat(literal.length));
}

export function readableMessage({ from, to, message }: ServerDiagnostic, code: string): string {
  const [, kind, limit, received] = argumentCount.exec(message) ?? [];
  if (!kind) return rewrites.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), message);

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
