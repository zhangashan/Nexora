import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { decodeNexora, encodeNexora, HostError, NEXORA_FILE_EXTENSION, NEXORA_LIMITS, type HostRegistrar, type NexoraProjectV2, type ProjectHandle, type ProjectService, type RecentProject } from "@nexora/contracts";

interface RecentEntry extends RecentProject { file: string }

async function atomicWrite(file: string, data: Uint8Array | string) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try { await writeFile(tmp, data); await rename(tmp, file); } catch (e) { await rm(tmp, { force: true }); throw e; }
}

/** project 域：路径只来自原生对话框或最近列表。 */
export function register(host: HostRegistrar): void {
  const handles = new Map<string, string>();
  const recentFile = path.join(host.paths.dataDir, "recent-projects.json");
  const readRecent = async (): Promise<RecentEntry[]> => {
    try { const v = JSON.parse(await readFile(recentFile, "utf8")); return Array.isArray(v) ? v : []; } catch { return []; }
  };
  const remember = async (file: string): Promise<ProjectHandle> => {
    const displayName = path.basename(file);
    const recentId = createHash("sha256").update(file).digest("hex").slice(0, 16);
    const list = [{ recentId, displayName, openedAt: new Date().toISOString(), file }, ...(await readRecent()).filter((r) => r.file !== file)].slice(0, 10);
    await mkdir(host.paths.dataDir, { recursive: true });
    await atomicWrite(recentFile, JSON.stringify(list));
    let handleId = [...handles].find(([, f]) => f === file)?.[0];
    if (!handleId) { handleId = randomUUID(); handles.set(handleId, file); }
    return { handleId, displayName };
  };
  const encode = (project: NexoraProjectV2) => {
    try { return encodeNexora(project); } catch (e) { throw e instanceof HostError ? e : new HostError("INVALID_ARGUMENT", "项目数据无效"); }
  };
  const saveAs = async ({ project }: { project: NexoraProjectV2 }) => {
    const data = encode(project);
    let file = await host.getInternal("fileDialog").pickSave(String(project.meta.name).replace(/[\\/:*?"<>|]/g, "_") + NEXORA_FILE_EXTENSION);
    if (!file) return null;
    if (!file.toLowerCase().endsWith(NEXORA_FILE_EXTENSION)) file += NEXORA_FILE_EXTENSION;
    await atomicWrite(file, data);
    return remember(file);
  };
  const impl: Partial<ProjectService> = {
    open: async (req) => {
      let file: string | null | undefined;
      if (req?.recentId) {
        file = (await readRecent()).find((r) => r.recentId === req.recentId)?.file;
        if (!file) throw new HostError("NOT_FOUND", "最近项目不存在");
      } else file = await host.getInternal("fileDialog").pickOpen();
      if (!file) return null;
      const st = await stat(file).catch(() => { throw new HostError("NOT_FOUND", "找不到项目文件"); });
      if (st.size > NEXORA_LIMITS.maxArchiveBytes) throw new HostError("INVALID_ARGUMENT", "项目文件过大");
      const { project, diagnostics } = decodeNexora(new Uint8Array(await readFile(file)));
      return { handle: await remember(file), project, migrated: false, diagnostics };
    },
    save: async ({ handleId, project }) => {
      if (!handleId) return saveAs({ project });
      const file = handles.get(handleId);
      if (!file) throw new HostError("NOT_FOUND", "项目句柄无效");
      await atomicWrite(file, encode(project));
      return remember(file);
    },
    saveAs,
    listRecent: async () => (await readRecent()).map(({ file: _f, ...r }) => r),
  };
  host.provide("project", impl);
}
