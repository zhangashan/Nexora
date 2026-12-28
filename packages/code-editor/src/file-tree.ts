import type { CodeEditorDocument } from "@nexora/core-model";

export interface FileTreeNode {
  name: string;
  path: string;
  kind: "folder" | "file";
  zone: "generated" | "user" | "framework";
  readOnly: boolean;
  badge: string;
  readOnlyReason?: string;
  children?: FileTreeNode[];
}

export function inferDocumentZone(filePath: string): "generated" | "user" | "framework" {
  const norm = filePath.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
  if (norm === "generated" || norm.startsWith("generated/") || norm.includes("/generated/")) {
    return "generated";
  }
  if (norm === "user" || norm.startsWith("user/") || norm.includes("/user/")) {
    return "user";
  }
  return "framework";
}

export function inferDocumentLanguage(filePath: string): CodeEditorDocument["language"] {
  const lower = filePath.toLowerCase();
  if (lower.endsWith("cmakelists.txt") || lower.endsWith(".cmake")) return "cmake";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".cpp") || lower.endsWith(".hpp") || lower.endsWith(".cc")) return "cpp";
  return "c";
}

export function getZoneBadge(zone: CodeEditorDocument["zone"]): {
  badge: string;
  readOnlyReason?: string;
} {
  if (zone === "generated") {
    return { badge: "生成代码" };
  }
  if (zone === "user") {
    return { badge: "用户代码" };
  }
  return {
    badge: "只读框架",
    readOnlyReason: "框架与 SDK 源码为只读，请在 user/ 目录下编写自定义扩展代码",
  };
}

/**
 * 构建工程三区分类文件树：清晰区分 generated/、user/ 与只读框架代码。
 */
export function buildProjectFileTree(docs: CodeEditorDocument[]): FileTreeNode[] {
  const groups: Record<"user" | "generated" | "framework", FileTreeNode> = {
    user: {
      name: "user (用户代码)",
      path: "user",
      kind: "folder",
      zone: "user",
      readOnly: false,
      badge: "受保护",
      children: [],
    },
    generated: {
      name: "generated (生成代码)",
      path: "generated",
      kind: "folder",
      zone: "generated",
      readOnly: false,
      badge: "双向同步",
      children: [],
    },
    framework: {
      name: "framework (只读框架)",
      path: "framework",
      kind: "folder",
      zone: "framework",
      readOnly: true,
      badge: "只读锁定",
      readOnlyReason: "只读框架代码禁止编辑",
      children: [],
    },
  };

  for (const doc of docs) {
    const normalized = doc.filePath.replace(/\\/g, "/");
    const name = normalized.split("/").pop() ?? normalized;
    const { badge, readOnlyReason } = getZoneBadge(doc.zone);
    groups[doc.zone].children!.push({
      name,
      path: normalized,
      kind: "file",
      zone: doc.zone,
      readOnly: doc.readOnly || doc.zone === "framework",
      badge,
      readOnlyReason,
    });
  }

  for (const g of Object.values(groups)) {
    g.children!.sort((a, b) => a.path.localeCompare(b.path));
  }

  return [groups.user, groups.generated, groups.framework];
}

export function getBreadcrumbs(filePath: string): string[] {
  return filePath.replace(/\\/g, "/").split("/").filter(Boolean);
}
