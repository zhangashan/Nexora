import { describe, expect, it } from "vitest";
import {
  DEFAULT_DARK_TOKENS,
  DEFAULT_LIGHT_TOKENS,
  NEXORA_ICONS,
  buildTreeHierarchy,
  clampPanelSize,
  generateNexoraThemeStylesheet,
  getIconSvg,
  getThemeTokens,
  tokensToCssVariables,
} from "../src/index.js";

describe("@nexora/design-system", () => {
  it("provides complete dark and light tokens conforming to DesignSystemTokens", () => {
    expect(getThemeTokens("dark")).toBe(DEFAULT_DARK_TOKENS);
    expect(getThemeTokens("light")).toBe(DEFAULT_LIGHT_TOKENS);
    expect(DEFAULT_DARK_TOKENS.colors.primary).toMatch(/^#/);
    expect(DEFAULT_LIGHT_TOKENS.colors.background).not.toBe(DEFAULT_DARK_TOKENS.colors.background);
  });

  it("serializes tokens into --nx-* CSS custom properties and stylesheet", () => {
    const vars = tokensToCssVariables(DEFAULT_DARK_TOKENS);
    expect(vars["--nx-color-primary"]).toBe(DEFAULT_DARK_TOKENS.colors.primary);
    expect(vars["--nx-space-md"]).toBe("12px");
    expect(vars["--nx-radius-md"]).toBe("6px");
    expect(vars["--nx-font-mono"]).toContain("JetBrains Mono");

    const css = generateNexoraThemeStylesheet();
    expect(css).toContain('[data-nx-theme="dark"]');
    expect(css).toContain('[data-nx-theme="light"]');
  });

  it("provides SVG icon strings for all named icons", () => {
    expect(Object.keys(NEXORA_ICONS).length).toBeGreaterThanOrEqual(30);
    const svg = getIconSvg("zoomFit", 18);
    expect(svg).toContain('width="18"');
    expect(svg).toContain("<svg");
  });

  it("builds flat tree hierarchy with expand/collapse and clamps panel sizes", () => {
    const items = [
      { id: "c1", name: "Container" },
      { id: "b1", name: "Btn", parentId: "c1" },
      { id: "l1", name: "Label" },
    ];
    const collapsed = buildTreeHierarchy(items, new Set(), new Set(["l1"]), (i) => ({
      id: i.id,
      label: i.name,
      parentId: i.parentId,
    }));
    expect(collapsed.map((n) => n.id)).toEqual(["c1", "l1"]);
    expect(collapsed[1].selected).toBe(true);

    const expanded = buildTreeHierarchy(items, new Set(["c1"]), new Set(), (i) => ({
      id: i.id,
      label: i.name,
      parentId: i.parentId,
    }));
    expect(expanded.map((n) => [n.id, n.depth])).toEqual([
      ["c1", 0],
      ["b1", 1],
      ["l1", 0],
    ]);

    expect(clampPanelSize(100, 180, 480)).toBe(180);
    expect(clampPanelSize(600, 180, 480)).toBe(480);
  });
});
