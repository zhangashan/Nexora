const SEP = "/";

function normalizeArray(parts: string[], allowAboveRoot: boolean): string[] {
  const res: string[] = [];
  for (const p of parts) {
    if (!p || p === ".") continue;
    if (p === "..") {
      if (res.length && res[res.length - 1] !== "..") res.pop();
      else if (allowAboveRoot) res.push("..");
    } else {
      res.push(p);
    }
  }
  return res;
}

export function join(...parts: string[]): string {
  return normalize(parts.filter((p) => p != null && p !== "").join(SEP));
}

export function normalize(path: string): string {
  const isAbs = path.startsWith("/");
  const trailing = path.endsWith("/") && path.length > 1;
  const parts = normalizeArray(path.split(/[/\\]+/), !isAbs);
  let out = parts.join(SEP);
  if (!out && !isAbs) out = ".";
  if (trailing && out !== ".") out += "/";
  return (isAbs ? "/" : "") + (out === "." && isAbs ? "" : out);
}

export function resolve(...paths: string[]): string {
  let resolved = "";
  let absolute = false;
  for (let i = paths.length - 1; i >= 0 && !absolute; i--) {
    const p = paths[i];
    if (!p) continue;
    resolved = p + "/" + resolved;
    absolute = p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p);
  }
  if (!absolute) resolved = "cwd/" + resolved;
  return normalize(resolved);
}

export function relative(from: string, to: string): string {
  const fromParts = normalize(from).split("/").filter(Boolean);
  const toParts = normalize(to).split("/").filter(Boolean);
  while (fromParts.length && toParts.length && fromParts[0] === toParts[0]) {
    fromParts.shift();
    toParts.shift();
  }
  return [...fromParts.map(() => ".."), ...toParts].join("/") || ".";
}

export function dirname(p: string): string {
  const n = normalize(p);
  const idx = n.lastIndexOf("/");
  if (idx <= 0) return n.startsWith("/") ? "/" : ".";
  return n.slice(0, idx) || "/";
}

export function basename(p: string, ext?: string): string {
  const n = normalize(p);
  const base = n.slice(n.lastIndexOf("/") + 1);
  if (ext && base.endsWith(ext)) return base.slice(0, -ext.length);
  return base;
}

export function extname(p: string): string {
  const base = basename(p);
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i) : "";
}

export function isAbsolute(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p);
}

export default { join, normalize, resolve, relative, dirname, basename, extname , isAbsolute};
