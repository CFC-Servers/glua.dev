import { EditorView } from "@codemirror/view";

export const gluaTheme = EditorView.theme(
  {
    "&": {
      height: "100%",
      color: "#d1d5db",
      backgroundColor: "#1f2937 !important",
      fontFamily: '"Fira Code", ui-monospace, monospace',
      fontSize: "0.9rem",
      lineHeight: "1.6",
    },
    "@media (min-width: 1536px)": {
      "&": { fontSize: "0.9375rem" },
    },

    ".cm-scroller": { fontFamily: "inherit" },

    ".cm-content": { caretColor: "#60a5fa", paddingTop: "10px", paddingBottom: "10vh" },

    ".cm-gutters": {
      backgroundColor: "#1f2937 !important",
      color: "#6b7280",
      border: "none",
      borderRight: "1px solid #374151",
    },

    ".cm-activeLine": { backgroundColor: "#ffffff08" },
    ".cm-activeLineGutter": { backgroundColor: "#ffffff08", color: "#9ca3af" },

    "&.cm-focused .cm-cursor": { borderLeftColor: "#60a5fa", borderLeftWidth: "2px" },
    "&.cm-focused .cm-selectionBackground, ::selection": { backgroundColor: "#3b82f680" },
    "&.cm-focused .cm-matchingBracket": { backgroundColor: "#3b82f64d", outline: "none" },
  },
  { dark: true }
);
