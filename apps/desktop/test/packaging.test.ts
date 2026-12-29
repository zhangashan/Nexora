import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildPowerShellCommand,
  defaultToolchainConfigPath,
  parseToolchainConfig,
  resolveGuiRoot,
  resolveWindowsScript,
  resolveWindowsScriptsDir,
  validateBuilderConfig,
} from "../src/packaging-config.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, "..");
const repoRoot = path.resolve(desktopDir, "..", "..");
const winScripts = path.join(repoRoot, "scripts", "windows");

function readUtf8Strict(file: string): string {
  const buf = readFileSync(file);
  return new TextDecoder("utf-8", { fatal: true }).decode(buf);
}

const builder = JSON.parse(readFileSync(path.join(desktopDir, "electron-builder.json"), "utf8"));
const lock = JSON.parse(readFileSync(path.join(repoRoot, "toolchain.lock.json"), "utf8"));

describe("electron-builder Windows 打包配置", () => {
  it("整体配置通过校验", () => {
    expect(validateBuilderConfig(builder, { baseDir: desktopDir })).toEqual([]);
  });

  it("基本字段与输出目录", () => {
    expect(builder.appId).toBeTruthy();
    expect(builder.productName).toBe("Nexora");
    expect(builder.asar).toBe(true);
    expect(builder.directories.output).toBe("release");
  });

  it("Windows 目标为 NSIS x64 与 portable x64，图标为 icon.ico", () => {
    expect(builder.win.target).toEqual(expect.arrayContaining([
      { target: "nsis", arch: ["x64"] },
      { target: "portable", arch: ["x64"] },
    ]));
    expect(builder.win.icon).toBe("assets/icon.ico");
  });

  it("asarUnpack 覆盖 serialport、@serialport、node-gyp-build 与 .node", () => {
    const unpack: string[] = builder.asarUnpack;
    expect(unpack.some((p) => p.includes("node_modules/serialport/"))).toBe(true);
    expect(unpack.some((p) => p.includes("@serialport/**"))).toBe(true);
    expect(unpack.some((p) => p.includes("node-gyp-build"))).toBe(true);
    expect(unpack).toContain("**/*.node");
  });

  it("NSIS 与 portable 选项", () => {
    expect(builder.nsis).toMatchObject({
      oneClick: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: "Nexora",
    });
    expect(builder.nsis.installerLanguages).toEqual(expect.arrayContaining(["zh_CN", "en_US"]));
    expect(builder.portable.artifactName).toBe("Nexora-\${version}-win-x64-portable.exe");
  });

  it("extraResources 打包 GUI 构建产物与 Windows 脚本", () => {
    expect(builder.extraResources).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: "../gui/build", to: "gui-build" }),
      expect.objectContaining({ from: "../../scripts/windows", to: "scripts/windows" }),
    ]));
    for (const e of builder.extraResources as Array<{ from: string }>) {
      expect(e.from.startsWith("..")).toBe(true);
    }
  });

  it("校验函数能发现不合规配置", () => {
    const bad = { ...builder, asar: false, asarUnpack: [], win: { icon: "x.png", target: [] } };
    const issues = validateBuilderConfig(bad);
    expect(issues.length).toBeGreaterThan(3);
    expect(issues.join("\n")).toMatch(/asar/);
  });

  it("package.json 提供打包脚本且不改变 build", () => {
    const pkg = JSON.parse(readFileSync(path.join(desktopDir, "package.json"), "utf8"));
    expect(pkg.scripts.build).toBe("node build.mjs");
    for (const s of ["pack:win:dir", "dist:win", "dist:win:nsis", "dist:win:portable"]) {
      expect(pkg.scripts[s]).toContain("run-electron-builder.mjs");
    }
    expect(existsSync(path.join(desktopDir, "tools", "run-electron-builder.mjs"))).toBe(true);
  });
});

describe("应用图标", () => {
  it("icon.png 为 256x256 PNG", () => {
    const png = readFileSync(path.join(desktopDir, "assets", "icon.png"));
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(png.readUInt32BE(16)).toBe(256);
    expect(png.readUInt32BE(20)).toBe(256);
  });

  it("icon.ico 头部为 00 00 01 00 且包含 16/32/48/64/128/256", () => {
    const ico = readFileSync(path.join(desktopDir, "assets", "icon.ico"));
    expect([...ico.subarray(0, 4)]).toEqual([0x00, 0x00, 0x01, 0x00]);
    const count = ico.readUInt16LE(4);
    const sizes: number[] = [];
    for (let i = 0; i < count; i++) {
      const off = 6 + i * 16;
      const w = ico[off] === 0 ? 256 : ico[off];
      const h = ico[off + 1] === 0 ? 256 : ico[off + 1];
      expect(w).toBe(h);
      const bytes = ico.readUInt32LE(off + 8);
      const dataOff = ico.readUInt32LE(off + 12);
      expect(dataOff + bytes).toBeLessThanOrEqual(ico.length);
      expect(bytes).toBeGreaterThan(0);
      sizes.push(w);
    }
    expect(sizes.sort((a, b) => a - b)).toEqual([16, 32, 48, 64, 128, 256]);
  });
});

describe("打包路径解析", () => {
  const appDir = path.join(repoRoot, "apps", "desktop", "lib");
  it("开发模式指向 apps/gui/build", () => {
    expect(resolveGuiRoot({ isPackaged: false, appDir })).toBe(path.join(repoRoot, "apps", "gui", "build"));
  });
  it("打包模式优先 resources/gui-build，缺失时回退 resources/gui", () => {
    const res = path.join(path.sep, "opt", "Nexora", "resources");
    expect(resolveGuiRoot({ isPackaged: true, resourcesPath: res, appDir, exists: () => true })).toBe(path.join(res, "gui-build"));
    expect(resolveGuiRoot({ isPackaged: true, resourcesPath: res, appDir, exists: (p) => p.endsWith(path.sep + "gui") })).toBe(path.join(res, "gui"));
    expect(resolveGuiRoot({ isPackaged: true, resourcesPath: res, appDir, exists: () => false })).toBe(path.join(res, "gui-build"));
  });
  it("NEXORA_GUI_ROOT 覆盖优先", () => {
    expect(resolveGuiRoot({ isPackaged: true, resourcesPath: "/r", appDir, override: "custom/gui" })).toBe(path.resolve("custom/gui"));
  });
  it("Windows 脚本目录", () => {
    expect(resolveWindowsScriptsDir({ isPackaged: false, appDir })).toBe(winScripts);
    expect(resolveWindowsScript({ isPackaged: true, resourcesPath: "/r", appDir }, "verify-hardware.ps1")).toBe(path.join("/r", "scripts", "windows", "verify-hardware.ps1"));
  });
  it("生成 PowerShell 命令并正确引用含空格路径", () => {
    expect(buildPowerShellCommand("C:\\Program Files\\Nexora\\detect-toolchain.ps1", ["-Pretty"])).toBe(
      "powershell.exe -NoProfile -ExecutionPolicy Bypass -File 'C:\\Program Files\\Nexora\\detect-toolchain.ps1' -Pretty",
    );
  });
  it("解析工具链配置", () => {
    const cfg = parseToolchainConfig('\uFEFF{"idfPath":"C:\\\\Espressif\\\\frameworks\\\\esp-idf-v5.5.7","idfVersion":"5.5.7","ready":true}');
    expect(cfg).toMatchObject({ idfVersion: "5.5.7", ready: true, esptoolPath: null });
    expect(parseToolchainConfig("not json")).toBeNull();
    expect(parseToolchainConfig("[]")).toBeNull();
    expect(defaultToolchainConfigPath("win32", { USERPROFILE: "C:\\Users\\u" }, "C:\\Users\\u")).toBe(["C:", "Users", "u", ".nexora", "toolchain.json"].join("\\"));
  });
  it("main.ts 使用 resolveGuiRoot", () => {
    const main = readFileSync(path.join(desktopDir, "src", "main.ts"), "utf8");
    expect(main).toContain("resolveGuiRoot(");
  });
});

describe("Windows 工具链与真机验收脚本", () => {
  const files = ["detect-toolchain.ps1", "setup-espidf.ps1", "verify-hardware.ps1"];
  const target = "v" + lock.espIdf.version;

  it("锁定版本为 5.5.7", () => {
    expect(lock.espIdf.version).toBe("5.5.7");
    expect(lock.tools.esptool).toBe("4.14.0");
  });

  for (const f of files) {
    it(f + " 存在、为合法 UTF-8、带 BOM（兼容 PowerShell 5.1 中文）", () => {
      const p = path.join(winScripts, f);
      expect(existsSync(p)).toBe(true);
      const buf = readFileSync(p);
      expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      expect(readUtf8Strict(p).length).toBeGreaterThan(500);
    });
  }

  it("detect-toolchain.ps1 参数、扫描来源与 JSON 字段齐全", () => {
    const s = readUtf8Strict(path.join(winScripts, "detect-toolchain.ps1"));
    for (const p of ["$Pretty", "$TargetVersion", "$WriteConfig", "$ConfigPath"]) expect(s).toContain(p);
    expect(s).toContain('[string]$TargetVersion = "' + target + '"');
    for (const k of ["IDF_PATH", "IDF_TOOLS_PATH", "IDF_PYTHON_ENV_PATH", "NEXORA_IDF_PATH", "NEXORA_ESPTOOL_PATH"]) expect(s).toContain(k);
    for (const k of ["HKCU:\\Environment", "Session Manager\\Environment", "WOW6432Node", "CurrentVersion\\Uninstall"]) expect(s).toContain(k);
    for (const k of ["C:\\Espressif\\frameworks\\esp-idf-v5.5.7", "esp\\esp-idf*", "D:\\Espressif\\frameworks\\esp-idf*", "C:\\esp\\esp-idf*", "python_env"]) expect(s).toContain(k);
    for (const k of ["idfPath", "idfVersion", "versionMatchesTarget", "idfPy", "pythonPath", "esptoolPath", "esptoolVersion", "gitPath", "cmakePath", "ninjaPath", "xtensaGccPath", "ready", "issues", "sources"]) {
      expect(s).toMatch(new RegExp("\\b" + k + "\\s*="));
    }
    expect(s).toContain(".nexora");
    expect(s).toContain("toolchain.json");
    expect(s).toContain("ConvertTo-Json");
  });

  it("setup-espidf.ps1 参数与流程", () => {
    const s = readUtf8Strict(path.join(winScripts, "setup-espidf.ps1"));
    for (const p of ["$InstallDir", "$ToolsDir", "$Mirror", "$Mode", "$DryRun", "$Force", "$SkipConfigWrite"]) expect(s).toContain(p);
    expect(s).toContain("C:\\Espressif\\frameworks\\esp-idf-v5.5.7");
    expect(s).toContain('"' + target + '"');
    expect(s).toContain("detect-toolchain.ps1");
    expect(s).toContain("-WriteConfig");
    expect(s).toContain("install.ps1");
    expect(s).toContain("esp32s3");
    expect(s).toContain("gitee.com/EspressifSystems/esp-idf");
    expect(s).toContain("esp-idf-tools-setup-offline-5.5.7.exe");
    expect(s).toContain("esptool");
  });

  it("verify-hardware.ps1 参数、VID/PID、产物与日志标记", () => {
    const s = readUtf8Strict(path.join(winScripts, "verify-hardware.ps1"));
    for (const p of ["$BuildDir", "$Port", "$Baud = 460800", "$MonitorBaud = 115200", "$MonitorSeconds = 15", "$EsptoolPath", "$SkipFlash", "$DryRun", "$ReportPath"]) expect(s).toContain(p);
    for (const v of ["303A:1001", "1A86:7523", "1A86:55D4", "10C4:EA60", "0403:6001"]) expect(s).toContain(v);
    expect(s).toContain("Win32_PnPEntity");
    for (const k of ["flasher_args.json", "flash_args", "bootloader", "partition-table.bin", "0x8000", "0x10000", "0xE9"]) expect(s).toContain(k);
    for (const k of ["chip_id", "write_flash", "--chip", "esp32s3", "System.IO.Ports.SerialPort"]) expect(s).toContain(k);
    for (const k of ["ESP-ROM:esp32s3", "nexora_main", "Booting Nexora project", "ST7789 SPI display ready", "Guru Meditation"]) expect(s).toContain(k);
  });

  it("验收文档存在且内容完整", () => {
    const p = path.join(repoRoot, "docs", "hardware-verification.md");
    expect(existsSync(p)).toBe(true);
    const s = readUtf8Strict(p);
    for (const k of [target, "GPIO12", "GPIO11", "GPIO10", "GPIO9", "GPIO14", "GPIO21", "ST7789", "detect-toolchain.ps1", "setup-espidf.ps1", "verify-hardware.ps1", "-DryRun", "-SkipFlash", "BOOT", "RST", "0x8000", "0x10000", "中文"]) {
      expect(s).toContain(k);
    }
  });

  const pwsh = ["pwsh", process.env.NEXORA_PWSH ?? ""].filter(Boolean).find((c) => spawnSync(c, ["-NoProfile", "-Command", "1"], { encoding: "utf8" }).status === 0);
  it.skipIf(!pwsh)("PowerShell 解析器语法检查通过", () => {
    for (const f of files) {
      const p = path.join(winScripts, f).replace(/'/g, "''");
      const cmd = "$t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('" + p + "',[ref]$t,[ref]$e); if($e.Count){$e | ForEach-Object { $_.Message }; exit 1 }";
      const r = spawnSync(pwsh!, ["-NoProfile", "-Command", cmd], { encoding: "utf8" });
      expect(r.status, f + ": " + r.stdout + r.stderr).toBe(0);
    }
  });

  it.skipIf(!pwsh)("detect-toolchain.ps1 输出合法 JSON 并包含必需字段", () => {
    const r = spawnSync(pwsh!, ["-NoProfile", "-File", path.join(winScripts, "detect-toolchain.ps1")], { encoding: "utf8" });
    expect(r.status).toBe(0);
    const j = JSON.parse(r.stdout.replace(/^\uFEFF/, ""));
    for (const k of ["idfPath", "idfVersion", "versionMatchesTarget", "idfPy", "pythonPath", "esptoolPath", "esptoolVersion", "gitPath", "cmakePath", "ninjaPath", "xtensaGccPath", "ready", "issues", "sources"]) {
      expect(j).toHaveProperty(k);
    }
    expect(j.targetVersion).toBe(target);
    expect(Array.isArray(j.issues)).toBe(true);
  });
});
