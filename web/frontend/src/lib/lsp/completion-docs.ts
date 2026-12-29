import {
  currentCompletions,
  selectedCompletionIndex,
  type Completion,
} from "@codemirror/autocomplete";
import type { Extension } from "@codemirror/state";
import { EditorView, type Command } from "@codemirror/view";

type FetchDocs = () => Promise<Node | null>;

interface DocsEntry {
  fetch: FetchDocs;
  request?: Promise<void>;
  content?: Node | null;
}

export interface CompletionDocs {
  attach: (completion: Completion, fetch: FetchDocs) => void;
  extension: Extension;
}

const rowsPreloadedBefore = 2;
const rowsPreloadedAfter = 6;
const scrollFraction = 0.75;

export function completionDocs(): CompletionDocs {
  const card = document.createElement("div");
  const entries = new WeakMap<Completion, DocsEntry>();
  let selected: Completion | null = null;

  function attach(completion: Completion, fetch: FetchDocs): void {
    entries.set(completion, { fetch });
    completion.info = () => show(completion);
  }

  // the previous docs stay visible until the next ones arrive
  function show(completion: Completion): Node | null {
    const entry = entries.get(completion);
    if (!entry) return null;

    selected = completion;

    if (entry.content !== undefined) fill(entry.content);
    else load(entry).then(() => selected === completion && fill(entry.content ?? null));

    return card;
  }

  function fill(content: Node | null): void {
    card.replaceChildren(...(content ? [content] : []));
  }

  const preload = EditorView.updateListener.of(({ state, startState }) => {
    const options = currentCompletions(state);

    if (options.length === 0) {
      selected = null;
      fill(null);

      return;
    }

    const index = selectedCompletionIndex(state) ?? 0;
    const isUnchanged = options === currentCompletions(startState) && index === selectedCompletionIndex(startState);
    if (isUnchanged) return;

    const nearby = options.slice(Math.max(0, index - rowsPreloadedBefore), index + rowsPreloadedAfter + 1);

    for (const completion of nearby) {
      const entry = entries.get(completion);
      if (entry) load(entry);
    }
  });

  return { attach, extension: preload };
}

function load(entry: DocsEntry): Promise<void> {
  entry.request ??= entry.fetch().then(
    (content) => {
      entry.content = content;
    },
    () => {
      entry.content = null;
    },
  );

  return entry.request;
}

function visibleCard(view: EditorView): HTMLElement | null {
  const card = view.dom.querySelector<HTMLElement>(".cm-completionInfo");
  return card?.clientHeight ? card : null;
}

export function scrollDocs(direction: 1 | -1): Command {
  return (view) => {
    const card = visibleCard(view);
    card?.scrollBy({ top: direction * card.clientHeight * scrollFraction });

    return card !== null;
  };
}

export function openDocsReference(view: EditorView): boolean {
  const link = visibleCard(view)?.querySelector<HTMLAnchorElement>("a[rel=help]");
  link?.click();

  return link instanceof HTMLAnchorElement;
}
