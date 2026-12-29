import type { Diagnostic } from "./common.js";
import type { NexoraProjectV2 } from "./model.js";

/** 项目句柄由本地服务签发；渲染进程不传任意路径。 */
export interface ProjectHandle {
  handleId: string;
  displayName: string;
}

export interface OpenedProject {
  handle: ProjectHandle;
  project: NexoraProjectV2;
  migrated: boolean;
  diagnostics: Diagnostic[];
}

export interface RecentProject {
  recentId: string;
  displayName: string;
  openedAt: string;
}

export interface ProjectService {
  /** 不传 recentId 时弹出原生打开对话框；用户取消返回 null。 */
  open(req?: { recentId?: string }): Promise<OpenedProject | null>;
  /** 无 handleId 时等同 saveAs。 */
  save(req: { handleId?: string; project: NexoraProjectV2 }): Promise<ProjectHandle | null>;
  saveAs(req: { project: NexoraProjectV2 }): Promise<ProjectHandle | null>;
  listRecent(): Promise<RecentProject[]>;
  importLegacy(): Promise<OpenedProject | null>;
  exportFirmwareProject(req: { project: NexoraProjectV2 }): Promise<{ displayName: string } | null>;
}
