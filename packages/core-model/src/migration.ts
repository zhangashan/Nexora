import { createEmptyIrGraph } from "./ir.js";
import { PROJECT_SCHEMA_VERSION, type NexoraProject } from "./schema.js";

/**
 * 项目模型版本迁移器
 * 支持将旧版本 JSON 项目模型平滑升级至当前 PROJECT_SCHEMA_VERSION。
 */

export interface MigrationStep {
  fromVersion: string;
  toVersion: string;
  description: string;
  migrate: (raw: Record<string, unknown>) => Record<string, unknown>;
}

export interface MigrationResult {
  project: NexoraProject;
  migrated: boolean;
  fromVersion: string;
  toVersion: string;
  appliedSteps: string[];
}

const MIGRATION_STEPS: MigrationStep[] = [
  {
    fromVersion: "0.9.0",
    toVersion: "1.0.0",
    description: "将 0.9.0 草案模型升级至 1.0.0：规范化 ui.screens -> ui.pages，补齐 ir/user/generated/debug 默认节点",
    migrate(raw) {
      const next = structuredClone(raw);
      const meta = (next.meta ?? {}) as Record<string, unknown>;
      meta.schemaVersion = "1.0.0";
      meta.updatedAt = new Date().toISOString();
      if (!meta.toolchain) {
        meta.toolchain = { espIdfVersion: "5.3.1", lvglVersion: "9.2.0" };
      }
      if (!meta.settings) {
        meta.settings = {
          autoSave: true,
          gridSize: 8,
          snapToGrid: true,
          defaultTheme: "dark",
        };
      }
      next.meta = meta;

      // ui.screens -> ui.pages
      const ui = (next.ui ?? {}) as Record<string, unknown>;
      if (!ui.pages && Array.isArray(ui.screens)) {
        ui.pages = ui.screens;
        delete ui.screens;
      }
      if (!Array.isArray(ui.styles)) {
        ui.styles = [];
      }
      if (!ui.theme) {
        ui.theme = {
          name: "Nexora Dark",
          primaryColor: "#3B82F6",
          secondaryColor: "#10B981",
          backgroundColor: "#0F172A",
          surfaceColor: "#1E293B",
          textColor: "#F8FAFC",
          dangerColor: "#EF4444",
          successColor: "#22C55E",
          warningColor: "#F59E0B",
        };
      }
      next.ui = ui;

      // logic defaults
      const logic = (next.logic ?? {}) as Record<string, unknown>;
      if (!Array.isArray(logic.variables)) logic.variables = [];
      if (!Array.isArray(logic.functions)) logic.functions = [];
      if (!Array.isArray(logic.events)) logic.events = [];
      if (!logic.blockly) {
        logic.blockly = { version: "1.0.0", workspace: { blocks: { languageVersion: 0, blocks: [] } } };
      }
      if (!logic.ir) {
        logic.ir = createEmptyIrGraph();
      }
      next.logic = logic;

      // assets / user / generated / debug defaults
      if (!next.assets) {
        next.assets = { entries: [] };
      }
      if (!next.user) {
        next.user = { customNodes: [] };
      }
      if (!next.generated) {
        next.generated = {
          schemaVersion: "1.0.0",
          generatedAt: null,
          projectModelHash: null,
          firmwareVersion: "0.1.0",
          files: [],
        };
      }
      if (!next.debug) {
        next.debug = {
          watch: { variableIds: [], widgetIds: [], peripheralIds: [] },
          session: {
            lastPort: null,
            baudRate: 115200,
            protocolVersion: 1,
            syncMode: "design_sync",
          },
        };
      }

      return next;
    },
  },
];

export function migrateProjectModel(
  rawProject: Record<string, unknown>,
  targetVersion: string = PROJECT_SCHEMA_VERSION
): MigrationResult {
  const meta = rawProject.meta as Record<string, unknown> | undefined;
  const startVersion =
    meta && typeof meta.schemaVersion === "string" ? meta.schemaVersion : "0.9.0";

  if (startVersion === targetVersion) {
    return {
      project: rawProject as unknown as NexoraProject,
      migrated: false,
      fromVersion: startVersion,
      toVersion: targetVersion,
      appliedSteps: [],
    };
  }

  let current = structuredClone(rawProject);
  let currentVersion = startVersion;
  const appliedSteps: string[] = [];

  while (currentVersion !== targetVersion) {
    const step = MIGRATION_STEPS.find((s) => s.fromVersion === currentVersion);
    if (!step) {
      throw new Error(
        `无法找到从项目模型版本 "${currentVersion}" 迁移到 "${targetVersion}" 的升级路径`
      );
    }
    current = step.migrate(current);
    appliedSteps.push(`${step.fromVersion} -> ${step.toVersion}: ${step.description}`);
    currentVersion = step.toVersion;
  }

  return {
    project: current as unknown as NexoraProject,
    migrated: true,
    fromVersion: startVersion,
    toVersion: currentVersion,
    appliedSteps,
  };
}
