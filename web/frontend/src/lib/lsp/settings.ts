export interface LspSettings {
  hover: boolean;
  completionDocs: boolean;
  diagnostics: boolean;
}

export type ThemeRules = Record<string, Record<string, string>>;

export function disabledFeatureRules(settings: LspSettings): ThemeRules {
  const rules: ThemeRules = {};

  if (!settings.completionDocs) {
    rules[".cm-completionInfo"] = { display: "none" };
  }

  if (!settings.diagnostics) {
    rules[".cm-lintRange, .cm-lintRange-info, .cm-lintRange-warning, .cm-lintRange-error"] = {
      backgroundImage: "none",
      opacity: "1 !important",
    };

    rules[".cm-lintPoint, .cm-gutter-lint, .cm-tooltip-lint, .cm-panel-lint, .cm-tooltip-hover:has(> .cm-tooltip-lint:only-child)"] = {
      display: "none !important",
    };
  }

  return rules;
}
