import {
  createObjectId,
  type AssetEntry,
  type AssetId,
  type AssetKind,
  type AssetManagerService,
  type NexoraProject,
} from "@nexora/core-model";
import { estimateResourceBudget } from "./budgetEstimator.js";
import { checkAssetRemoval, findUnusedAssets } from "./references.js";

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  gif: "image/gif",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  bin: "application/octet-stream",
};

function inferMimeType(fileName: string, kind: AssetKind): string {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (ext && MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  switch (kind) {
    case "image":
      return "image/png";
    case "icon":
      return "image/svg+xml";
    case "font":
      return "font/ttf";
    case "audio":
      return "audio/wav";
    default:
      return "application/octet-stream";
  }
}

function getBaseName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const parts = normalized.split("/");
  return parts[parts.length - 1] || "asset";
}

export interface AssetMetadataInput {
  name: string;
  kind: AssetKind;
  sizeBytes: number;
  mimeType?: string;
  width?: number;
  height?: number;
  colorFormat?: AssetEntry["colorFormat"];
  charset?: string;
  relativePath?: string;
}

export function createAssetEntryFromMetadata(input: AssetMetadataInput): AssetEntry {
  const safeSlug = input.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32) || input.kind;

  const folder =
    input.kind === "image"
      ? "images"
      : input.kind === "icon"
        ? "icons"
        : input.kind === "font"
          ? "fonts"
          : input.kind === "audio"
            ? "audio"
            : "bin";

  return {
    id: createObjectId("asset", safeSlug),
    name: input.name,
    kind: input.kind,
    relativePath: (input.relativePath ?? `${folder}/${input.name}`).replace(/\\/g, "/"),
    mimeType: input.mimeType ?? inferMimeType(input.name, input.kind),
    sizeBytes: Math.max(0, Math.round(input.sizeBytes)),
    width: input.width,
    height: input.height,
    colorFormat:
      input.colorFormat ??
      (input.kind === "image" || input.kind === "icon" ? "RGB565" : undefined),
    charset: input.charset,
  };
}

export function createAssetManagerService(): AssetManagerService {
  return {
    listAssets(project: NexoraProject): AssetEntry[] {
      return [...project.assets.entries];
    },

    async importAsset(
      _projectDir: string,
      sourceFilePath: string,
      kind: AssetEntry["kind"]
    ): Promise<AssetEntry> {
      const fileName = getBaseName(sourceFilePath);
      return createAssetEntryFromMetadata({
        name: fileName,
        kind,
        sizeBytes: 0,
      });
    },

    async removeAsset(
      project: NexoraProject,
      assetId: AssetId
    ): Promise<{ removed: boolean; blockedBy: string[] }> {
      const check = checkAssetRemoval(project, assetId);
      if (!check.canRemove) {
        return { removed: false, blockedBy: check.blockedBy };
      }
      const idx = project.assets.entries.findIndex((e) => e.id === assetId);
      if (idx === -1) {
        return { removed: false, blockedBy: [] };
      }
      project.assets.entries.splice(idx, 1);
      return { removed: true, blockedBy: [] };
    },

    findUnusedAssets(project: NexoraProject): AssetId[] {
      return findUnusedAssets(project);
    },

    estimateResourceBudget(project: NexoraProject) {
      return estimateResourceBudget(project);
    },
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
