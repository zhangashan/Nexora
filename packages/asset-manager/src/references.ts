import {
  analyzeDeletionImpact,
  isValidObjectId,
  type AssetId,
  type NexoraProject,
} from "@nexora/core-model";

export interface AssetReferenceLocation {
  assetId: AssetId;
  ownerId: string;
  ownerKind: "widget" | "style";
  ownerName: string;
  location: string;
}

/**
 * 扫描统一项目模型中的所有资源引用（控件 assetRefs、字体 fontAssetId、状态图片/动画帧属性、全局样式）
 */
export function findAssetReferences(project: NexoraProject): AssetReferenceLocation[] {
  const refs: AssetReferenceLocation[] = [];

  for (const style of project.ui.styles) {
    if (style.style.fontAssetId) {
      refs.push({
        assetId: style.style.fontAssetId,
        ownerId: style.id,
        ownerKind: "style",
        ownerName: style.name,
        location: `ui.styles[${style.id}].style.fontAssetId`,
      });
    }
  }

  for (const page of project.ui.pages) {
    for (const widget of page.widgets) {
      for (const assetId of widget.assetRefs) {
        refs.push({
          assetId,
          ownerId: widget.id,
          ownerKind: "widget",
          ownerName: widget.name,
          location: `ui.pages[${page.id}].widgets[${widget.id}].assetRefs`,
        });
      }

      if (widget.style.fontAssetId) {
        refs.push({
          assetId: widget.style.fontAssetId,
          ownerId: widget.id,
          ownerKind: "widget",
          ownerName: widget.name,
          location: `ui.pages[${page.id}].widgets[${widget.id}].style.fontAssetId`,
        });
      }

      for (const [propKey, propVal] of Object.entries(widget.props)) {
        if (typeof propVal !== "string") continue;
        // 支持单个 asset_* ID 或逗号分隔的动画帧列表
        const tokens = propVal.split(",").map((s) => s.trim()).filter(Boolean);
        for (const token of tokens) {
          if (isValidObjectId(token, "asset")) {
            refs.push({
              assetId: token,
              ownerId: widget.id,
              ownerKind: "widget",
              ownerName: widget.name,
              location: `ui.pages[${page.id}].widgets[${widget.id}].props.${propKey}`,
            });
          }
        }
      }
    }
  }

  return refs;
}

export function groupAssetReferences(
  project: NexoraProject
): Map<AssetId, AssetReferenceLocation[]> {
  const map = new Map<AssetId, AssetReferenceLocation[]>();
  for (const entry of project.assets.entries) {
    map.set(entry.id, []);
  }
  for (const ref of findAssetReferences(project)) {
    const list = map.get(ref.assetId) ?? [];
    list.push(ref);
    map.set(ref.assetId, list);
  }
  return map;
}

export function findUnusedAssets(project: NexoraProject): AssetId[] {
  const grouped = groupAssetReferences(project);
  return project.assets.entries
    .filter((entry) => (grouped.get(entry.id)?.length ?? 0) === 0)
    .map((entry) => entry.id);
}

export function checkAssetRemoval(
  project: NexoraProject,
  assetId: AssetId
): { canRemove: boolean; blockedBy: string[] } {
  const impact = analyzeDeletionImpact(project, assetId);
  const refs = findAssetReferences(project).filter((r) => r.assetId === assetId);
  const blockedSet = new Set<string>([
    ...impact.impacts.map((i) => `${i.dependentName} (${i.location})`),
    ...refs.map((r) => `${r.ownerName} (${r.location})`),
  ]);
  const blockedBy = Array.from(blockedSet);
  return {
    canRemove: blockedBy.length === 0,
    blockedBy,
  };
}

export interface UnusedAssetCleanupResult {
  removedIds: AssetId[];
  reclaimedBytes: number;
  updatedProject: NexoraProject;
}

export function cleanupUnusedAssets(project: NexoraProject): UnusedAssetCleanupResult {
  const unused = findUnusedAssets(project);
  const unusedSet = new Set<AssetId>(unused);
  let reclaimedBytes = 0;
  const remaining = project.assets.entries.filter((entry) => {
    if (unusedSet.has(entry.id)) {
      reclaimedBytes += entry.sizeBytes;
      return false;
    }
    return true;
  });

  const updatedProject: NexoraProject = {
    ...structuredClone(project),
    assets: {
      entries: remaining,
    },
  };

  return {
    removedIds: unused,
    reclaimedBytes,
    updatedProject,
  };
}
