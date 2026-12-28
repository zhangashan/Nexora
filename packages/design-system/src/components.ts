import type { NexoraIconName } from "./icons.js";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ComponentSize = "xs" | "sm" | "md" | "lg";
export type BadgeTone = "neutral" | "primary" | "success" | "warning" | "danger" | "info";

export interface TabItem {
  id: string;
  label: string;
  icon?: NexoraIconName;
  badge?: string | number;
  disabled?: boolean;
}

export interface SelectOption<T extends string | number = string> {
  label: string;
  value: T;
  disabled?: boolean;
}

export interface TreeNodeItem {
  id: string;
  label: string;
  sublabel?: string;
  icon?: NexoraIconName;
  depth: number;
  parentId?: string;
  hasChildren?: boolean;
  expanded?: boolean;
  selected?: boolean;
  locked?: boolean;
  visible?: boolean;
}

export interface DockablePanelState {
  id: string;
  title: string;
  visible: boolean;
  collapsed: boolean;
  size: number;
  minSize: number;
  maxSize: number;
}

export function clampPanelSize(size: number, minSize: number, maxSize: number): number {
  return Math.max(minSize, Math.min(maxSize, Math.round(size)));
}

export function buildTreeHierarchy<T extends { id: string; parentId?: string }>(
  items: T[],
  expandedIds: ReadonlySet<string>,
  selectedIds: ReadonlySet<string>,
  mapper: (item: T, depth: number, hasChildren: boolean) => Omit<TreeNodeItem, "depth" | "hasChildren" | "expanded" | "selected">
): TreeNodeItem[] {
  const childrenMap = new Map<string | undefined, T[]>();
  for (const item of items) {
    const key = item.parentId;
    const list = childrenMap.get(key) ?? [];
    list.push(item);
    childrenMap.set(key, list);
  }

  const result: TreeNodeItem[] = [];
  const visit = (parentId: string | undefined, depth: number) => {
    const children = childrenMap.get(parentId) ?? [];
    for (const item of children) {
      const grandChildren = childrenMap.get(item.id) ?? [];
      const hasChildren = grandChildren.length > 0;
      const expanded = expandedIds.has(item.id);
      result.push({
        ...mapper(item, depth, hasChildren),
        depth,
        hasChildren,
        expanded,
        selected: selectedIds.has(item.id),
      });
      if (hasChildren && expanded) {
        visit(item.id, depth + 1);
      }
    }
  };

  visit(undefined, 0);
  return result;
}
