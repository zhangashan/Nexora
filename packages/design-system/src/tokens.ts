import type { DesignSystemTokens } from "@nexora/core-model";

export type ThemeMode = "light" | "dark";

export interface TypographyScale {
  sansFamily: string;
  monoFamily: string;
  sizes: {
    xs: number;
    sm: number;
    md: number;
    lg: number;
    xl: number;
    "2xl": number;
  };
  weights: {
    normal: number;
    medium: number;
    semibold: number;
    bold: number;
  };
  lineHeights: {
    tight: number;
    normal: number;
    relaxed: number;
  };
}

export interface ExtendedDesignTokens extends DesignSystemTokens {
  theme: ThemeMode;
  colors: {
    primary: string;
    primaryHover: string;
    primaryActive: string;
    primaryMuted: string;
    secondary: string;
    background: string;
    backgroundElevated: string;
    surface: string;
    surfaceHover: string;
    surfaceActive: string;
    canvasBackdrop: string;
    border: string;
    borderSubtle: string;
    borderFocus: string;
    text: string;
    textSecondary: string;
    textMuted: string;
    textInverse: string;
    success: string;
    successMuted: string;
    warning: string;
    warningMuted: string;
    danger: string;
    dangerMuted: string;
    info: string;
    infoMuted: string;
    guideLine: string;
    selectionStroke: string;
    selectionFill: string;
  };
  spacing: {
    xxs: number;
    xs: number;
    sm: number;
    md: number;
    lg: number;
    xl: number;
    "2xl": number;
  };
  radii: {
    none: number;
    xs: number;
    sm: number;
    md: number;
    lg: number;
    xl: number;
    full: number;
  };
  shadows: {
    sm: string;
    md: string;
    lg: string;
    canvas: string;
  };
  zIndex: {
    base: number;
    panel: number;
    toolbar: number;
    dropdown: number;
    modal: number;
    tooltip: number;
  };
  typography: TypographyScale;
}

const SHARED_TYPOGRAPHY: TypographyScale = {
  sansFamily: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif',
  monoFamily: '"JetBrains Mono", "Cascadia Code", "Fira Code", ui-monospace, monospace',
  sizes: {
    xs: 11,
    sm: 12,
    md: 13,
    lg: 15,
    xl: 18,
    "2xl": 22,
  },
  weights: {
    normal: 400,
    medium: 500,
    semibold: 600,
    bold: 700,
  },
  lineHeights: {
    tight: 1.25,
    normal: 1.45,
    relaxed: 1.65,
  },
};

const SHARED_SPACING = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  "2xl": 32,
} as const;

const SHARED_RADII = {
  none: 0,
  xs: 2,
  sm: 4,
  md: 6,
  lg: 10,
  xl: 14,
  full: 9999,
} as const;

const SHARED_Z_INDEX = {
  base: 0,
  panel: 10,
  toolbar: 20,
  dropdown: 40,
  modal: 60,
  tooltip: 80,
} as const;

export const DEFAULT_DARK_TOKENS: ExtendedDesignTokens = {
  theme: "dark",
  colors: {
    primary: "#3B82F6",
    primaryHover: "#60A5FA",
    primaryActive: "#2563EB",
    primaryMuted: "rgba(59, 130, 246, 0.16)",
    secondary: "#10B981",
    background: "#0B1120",
    backgroundElevated: "#111827",
    surface: "#1E293B",
    surfaceHover: "#263449",
    surfaceActive: "#334155",
    canvasBackdrop: "#070B14",
    border: "#334155",
    borderSubtle: "#1E293B",
    borderFocus: "#60A5FA",
    text: "#F8FAFC",
    textSecondary: "#CBD5E1",
    textMuted: "#94A3B8",
    textInverse: "#0F172A",
    success: "#22C55E",
    successMuted: "rgba(34, 197, 94, 0.15)",
    warning: "#F59E0B",
    warningMuted: "rgba(245, 158, 11, 0.15)",
    danger: "#EF4444",
    dangerMuted: "rgba(239, 68, 68, 0.15)",
    info: "#38BDF8",
    infoMuted: "rgba(56, 189, 248, 0.15)",
    guideLine: "#F43F5E",
    selectionStroke: "#38BDF8",
    selectionFill: "rgba(56, 189, 248, 0.14)",
  },
  spacing: { ...SHARED_SPACING },
  radii: { ...SHARED_RADII },
  shadows: {
    sm: "0 1px 2px rgba(0, 0, 0, 0.35)",
    md: "0 4px 12px rgba(0, 0, 0, 0.45)",
    lg: "0 12px 28px rgba(0, 0, 0, 0.55)",
    canvas: "0 16px 40px rgba(0, 0, 0, 0.65)",
  },
  zIndex: { ...SHARED_Z_INDEX },
  typography: SHARED_TYPOGRAPHY,
};

export const DEFAULT_LIGHT_TOKENS: ExtendedDesignTokens = {
  theme: "light",
  colors: {
    primary: "#2563EB",
    primaryHover: "#1D4ED8",
    primaryActive: "#1E40AF",
    primaryMuted: "rgba(37, 99, 235, 0.12)",
    secondary: "#059669",
    background: "#F1F5F9",
    backgroundElevated: "#FFFFFF",
    surface: "#FFFFFF",
    surfaceHover: "#F8FAFC",
    surfaceActive: "#E2E8F0",
    canvasBackdrop: "#E2E8F0",
    border: "#CBD5E1",
    borderSubtle: "#E2E8F0",
    borderFocus: "#2563EB",
    text: "#0F172A",
    textSecondary: "#334155",
    textMuted: "#64748B",
    textInverse: "#FFFFFF",
    success: "#16A34A",
    successMuted: "rgba(22, 163, 74, 0.12)",
    warning: "#D97706",
    warningMuted: "rgba(217, 119, 6, 0.12)",
    danger: "#DC2626",
    dangerMuted: "rgba(220, 38, 38, 0.12)",
    info: "#0284C7",
    infoMuted: "rgba(2, 132, 199, 0.12)",
    guideLine: "#E11D48",
    selectionStroke: "#2563EB",
    selectionFill: "rgba(37, 99, 235, 0.12)",
  },
  spacing: { ...SHARED_SPACING },
  radii: { ...SHARED_RADII },
  shadows: {
    sm: "0 1px 2px rgba(15, 23, 42, 0.08)",
    md: "0 4px 12px rgba(15, 23, 42, 0.12)",
    lg: "0 12px 28px rgba(15, 23, 42, 0.18)",
    canvas: "0 12px 32px rgba(15, 23, 42, 0.22)",
  },
  zIndex: { ...SHARED_Z_INDEX },
  typography: SHARED_TYPOGRAPHY,
};

export function getThemeTokens(theme: ThemeMode): ExtendedDesignTokens {
  return theme === "light" ? DEFAULT_LIGHT_TOKENS : DEFAULT_DARK_TOKENS;
}
