import type { DesignSystemTokens } from "@nexora/core-model";

export type { DesignSystemTokens };

export const PACKAGE_NAME = "@nexora/design-system" as const;

export const DEFAULT_DARK_TOKENS: DesignSystemTokens = {
  theme: "dark",
  colors: {
    primary: "#3B82F6",
    secondary: "#10B981",
    background: "#0F172A",
    surface: "#1E293B",
    border: "#334155",
    text: "#F8FAFC",
    textMuted: "#94A3B8",
    success: "#22C55E",
    warning: "#F59E0B",
    danger: "#EF4444",
  },
  spacing: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 },
  radii: { sm: 4, md: 8, lg: 12 },
  typography: {
    sansFamily: '"Inter", "PingFang SC", "Microsoft YaHei", sans-serif',
    monoFamily: '"JetBrains Mono", "Cascadia Code", monospace',
  },
};
