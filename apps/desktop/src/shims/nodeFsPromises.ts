/**
 * In-memory filesystem used by PluginPackageManager in browser / renderer.
 * Vite aliases `node:fs/promises` to this module for desktop builds.
 *
 * The previous stub threw on every read/write; Phase 4B needs a working
 * persistence layer so PluginPackageManager.saveInstalled/loadInstalled work.
 */
type DirEntry = { kind: "dir" };
type FileEntry = { kind: "file"; content: string };
type Entry = DirEntry | FileEntry;

const store = new Map<string, Entry>();

function norm(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+/g, "/");
}

export async function mkdir(dirPath: string, _opts?: { recursive?: boolean }): Promise<void> {
  const n = norm(dirPath);
  if (!store.has(n)) store.set(n, { kind: "dir" });
}

export async function readFile(filePath: string, _encoding?: string): Promise<string> {
  const n = norm(filePath);
  const entry = store.get(n);
  if (!entry || entry.kind !== "file") {
    const err = new Error(`ENOENT: no such file, open '${n}'`) as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  }
  return entry.content;
}

export async function writeFile(filePath: string, content: string | Uint8Array, _encoding?: string): Promise<void> {
  const n = norm(filePath);
  const text = typeof content === "string" ? content : new TextDecoder().decode(content);
  // ensure parent dirs exist
  const parts = n.split("/").filter(Boolean);
  let cur = n.startsWith("/") ? "/" : "";
  for (let i = 0; i < parts.length - 1; i++) {
    cur = cur === "/" ? `/${parts[i]}` : cur ? `${cur}/${parts[i]}` : parts[i];
    if (!store.has(cur)) store.set(cur, { kind: "dir" });
  }
  store.set(n, { kind: "file", content: text });
}

export async function access(filePath: string): Promise<void> {
  const n = norm(filePath);
  if (!store.has(n)) {
    const err = new Error(`ENOENT: no such file or directory, access '${n}'`) as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  }
}

export async function readdir(dirPath: string): Promise<string[]> {
  const n = norm(dirPath).replace(/\/$/, "");
  const prefix = n.endsWith("/") ? n : `${n}/`;
  const names = new Set<string>();
  for (const key of store.keys()) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    const seg = rest.split("/")[0];
    if (seg) names.add(seg);
  }
  return Array.from(names).sort();
}

export async function rm(target: string, opts?: { recursive?: boolean; force?: boolean }): Promise<void> {
  const n = norm(target);
  const entry = store.get(n);
  if (!entry) {
    if (opts?.force) return;
    const err = new Error(`ENOENT: no such file or directory, rm '${n}'`) as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  }
  if (entry.kind === "dir" && opts?.recursive) {
    for (const key of [...store.keys()]) {
      if (key === n || key.startsWith(`${n}/`)) store.delete(key);
    }
  } else {
    store.delete(n);
  }
}

/** Test helper: wipe memory FS between Vitest cases. */
export function __resetMemoryFs(): void {
  store.clear();
}

export default { mkdir, readFile, writeFile, access, readdir, rm, __resetMemoryFs };
