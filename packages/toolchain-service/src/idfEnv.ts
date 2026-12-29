import { existsSync, readdirSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface ResolveEspIdfEnvOptions {
  idfPath?: string;
  idfToolsPath?: string;
  baseEnv?: NodeJS.ProcessEnv;
}

export interface ResolvedEspIdfEnvironment {
  idfPath?: string;
  idfToolsPath?: string;
  pythonEnvPath?: string;
  idfPyPath?: string;
  esptoolCommand?: string;
  extraPathDirs: string[];
  env: NodeJS.ProcessEnv;
}

const DEFAULT_IDF_CANDIDATES = [
  "/workspace/esp/esp-idf",
  path.join(os.homedir(), "esp", "esp-idf"),
];

const DEFAULT_TOOLS_CANDIDATES = [
  "/home/box/.espressif",
  path.join(os.homedir(), ".espressif"),
];

function firstExistingDir(candidates: Array<string | undefined>, markerRel?: string): string | undefined {
  for (const raw of candidates) {
    if (!raw) continue;
    const dir = path.resolve(raw);
    if (!existsSync(dir)) continue;
    if (markerRel && !existsSync(path.join(dir, markerRel))) continue;
    return dir;
  }
  return undefined;
}

function findPythonEnvDir(idfToolsPath: string): string | undefined {
  const pyRoot = path.join(idfToolsPath, "python_env");
  if (!existsSync(pyRoot)) return undefined;
  let entries: string[];
  try {
    entries = readdirSync(pyRoot);
  } catch {
    return undefined;
  }
  const envs = entries
    .filter((name) => name.endsWith("_env"))
    .sort((a, b) => {
      // 优先匹配 idf5.5_* 环境
      const a55 = a.startsWith("idf5.5_") ? 0 : 1;
      const b55 = b.startsWith("idf5.5_") ? 0 : 1;
      if (a55 !== b55) return a55 - b55;
      return b.localeCompare(a);
    });
  for (const name of envs) {
    const full = path.join(pyRoot, name);
    const binDir = path.join(full, process.platform === "win32" ? "Scripts" : "bin");
    if (existsSync(binDir)) return full;
  }
  return undefined;
}

/**
 * 扫描 IDF_TOOLS_PATH/tools 下最多 3 层的 bin 目录（如 xtensa-esp-elf/<ver>/xtensa-esp-elf/bin）。
 */
function collectToolBinDirs(toolsRoot: string): string[] {
  const bins: string[] = [];
  if (!existsSync(toolsRoot)) return bins;

  const visit = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      if (entry.name === "bin") {
        bins.push(full);
      } else if (depth < 3) {
        visit(full, depth + 1);
      }
    }
  };
  visit(toolsRoot, 0);
  return bins;
}

/**
 * 自动探测本机 ESP-IDF 路径与工具链目录，并构造带完整 PATH / IDF_PATH / IDF_TOOLS_PATH 的子进程环境。
 */

function findEspRomElfDir(idfToolsPath: string): string | undefined {
  const root = path.join(idfToolsPath, "tools", "esp-rom-elfs");
  if (!existsSync(root)) return undefined;
  try {
    const entries = readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
      .reverse();
    if (entries.length > 0) return path.join(root, entries[0]);
  } catch {
    return undefined;
  }
  return undefined;
}

export function resolveEspIdfEnvironment(
  options: ResolveEspIdfEnvOptions = {}
): ResolvedEspIdfEnvironment {
  const baseEnv = options.baseEnv ?? process.env;
  const idfPath = firstExistingDir(
    [options.idfPath, baseEnv.IDF_PATH, ...DEFAULT_IDF_CANDIDATES],
    path.join("tools", "idf.py")
  );
  const idfToolsPath = firstExistingDir([
    options.idfToolsPath,
    baseEnv.IDF_TOOLS_PATH,
    ...DEFAULT_TOOLS_CANDIDATES,
  ]);

  const extraPathDirs: string[] = [];
  let pythonEnvPath: string | undefined;
  let esptoolCommand: string | undefined;

  if (idfToolsPath) {
    pythonEnvPath = findPythonEnvDir(idfToolsPath);
    if (pythonEnvPath) {
      const pyBin = path.join(pythonEnvPath, process.platform === "win32" ? "Scripts" : "bin");
      extraPathDirs.push(pyBin);
      for (const candidate of ["esptool.py", "esptool"]) {
        const p = path.join(pyBin, candidate);
        if (existsSync(p)) {
          esptoolCommand = p;
          break;
        }
      }
    }
    extraPathDirs.push(...collectToolBinDirs(path.join(idfToolsPath, "tools")));
  }

  let idfPyPath: string | undefined;
  if (idfPath) {
    const toolsDir = path.join(idfPath, "tools");
    const candidateIdfPy = path.join(toolsDir, "idf.py");
    if (existsSync(candidateIdfPy)) {
      idfPyPath = candidateIdfPy;
      extraPathDirs.push(toolsDir);
    }
    if (!esptoolCommand) {
      const fallbackEsptool = path.join(idfPath, "components", "esptool_py", "esptool", "esptool.py");
      if (existsSync(fallbackEsptool)) {
        esptoolCommand = fallbackEsptool;
        extraPathDirs.push(path.dirname(fallbackEsptool));
      }
    }
  }

  const sep = path.delimiter;
  const existingPath = (baseEnv.PATH ?? "").split(sep).filter(Boolean);
  const seen = new Set<string>();
  const mergedPath: string[] = [];
  for (const dir of [...extraPathDirs, ...existingPath]) {
    if (!seen.has(dir)) {
      seen.add(dir);
      mergedPath.push(dir);
    }
  }

  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    PATH: mergedPath.join(sep),
  };
  if (idfPath) env.IDF_PATH = idfPath;
  if (idfToolsPath) {
    env.IDF_TOOLS_PATH = idfToolsPath;
    if (!env.ESP_ROM_ELF_DIR) {
      const romDir = findEspRomElfDir(idfToolsPath);
      if (romDir) env.ESP_ROM_ELF_DIR = romDir;
    }
  }
  if (pythonEnvPath) {
    env.IDF_PYTHON_ENV_PATH = pythonEnvPath;
    env.VIRTUAL_ENV = pythonEnvPath;
  }

  return {
    idfPath,
    idfToolsPath,
    pythonEnvPath,
    idfPyPath,
    esptoolCommand,
    extraPathDirs,
    env,
  };
}
