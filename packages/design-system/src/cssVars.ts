import {
  DEFAULT_DARK_TOKENS,
  DEFAULT_LIGHT_TOKENS,
  getThemeTokens,
  type ExtendedDesignTokens,
  type ThemeMode,
} from "./tokens.js";

function camelToKebab(input: string): string {
  return input.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

export function tokensToCssVariables(tokens: ExtendedDesignTokens): Record<string, string> {
  const vars: Record<string, string> = {};

  for (const [key, value] of Object.entries(tokens.colors)) {
    vars[`--nx-color-${camelToKebab(key)}`] = value;
  }
  for (const [key, value] of Object.entries(tokens.spacing)) {
    vars[`--nx-space-${camelToKebab(key)}`] = `${value}px`;
  }
  for (const [key, value] of Object.entries(tokens.radii)) {
    vars[`--nx-radius-${camelToKebab(key)}`] = `${value}px`;
  }
  for (const [key, value] of Object.entries(tokens.shadows)) {
    vars[`--nx-shadow-${camelToKebab(key)}`] = value;
  }
  for (const [key, value] of Object.entries(tokens.zIndex)) {
    vars[`--nx-z-${camelToKebab(key)}`] = String(value);
  }

  vars["--nx-font-sans"] = tokens.typography.sansFamily;
  vars["--nx-font-mono"] = tokens.typography.monoFamily;
  for (const [key, value] of Object.entries(tokens.typography.sizes)) {
    vars[`--nx-font-size-${camelToKebab(key)}`] = `${value}px`;
  }
  for (const [key, value] of Object.entries(tokens.typography.weights)) {
    vars[`--nx-font-weight-${camelToKebab(key)}`] = String(value);
  }
  for (const [key, value] of Object.entries(tokens.typography.lineHeights)) {
    vars[`--nx-line-height-${camelToKebab(key)}`] = String(value);
  }

  return vars;
}

export function formatCssVariableBlock(selector: string, tokens: ExtendedDesignTokens): string {
  const vars = tokensToCssVariables(tokens);
  const body = Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n");
  return `${selector} {\n${body}\n}`;
}

export function generateNexoraThemeStylesheet(): string {
  return [
    formatCssVariableBlock(':root, [data-nx-theme="dark"]', DEFAULT_DARK_TOKENS),
    formatCssVariableBlock('[data-nx-theme="light"]', DEFAULT_LIGHT_TOKENS),
    `
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  background: var(--nx-color-background);
  color: var(--nx-color-text);
  font-family: var(--nx-font-sans);
  font-size: var(--nx-font-size-md);
  line-height: var(--nx-line-height-normal);
  -webkit-font-smoothing: antialiased;
}
`.trim(),
  ].join("\n\n");
}

export function applyThemeToDocument(theme: ThemeMode, rootEl?: HTMLElement): void {
  if (typeof document === "undefined") {
    return;
  }
  const target = rootEl ?? document.documentElement;
  const tokens = getThemeTokens(theme);
  target.setAttribute("data-nx-theme", theme);
  const vars = tokensToCssVariables(tokens);
  for (const [key, value] of Object.entries(vars)) {
    target.style.setProperty(key, value);
  }
}
