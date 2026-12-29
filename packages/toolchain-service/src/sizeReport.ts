import type { NexoraProject } from "@nexora/core-model";

export interface ComponentSizeBreakdown {
  component: string;
  flashBytes: number;
  ramBytes: number;
}

export interface FirmwareSizeReport {
  firmwareBinPath: string;
  flashUsedBytes: number;
  flashTotalBytes: number;
  flashUsagePercent: number;
  ramUsedBytes: number;
  ramTotalBytes: number;
  ramUsagePercent: number;
  iramUsedBytes: number;
  dramUsedBytes: number;
  psramEnabled: boolean;
  components: ComponentSizeBreakdown[];
  isSimulated: boolean;
}

const ESP32_S3_INTERNAL_RAM_BYTES = 512 * 1024;

export function parseIdfSizeOutput(
  rawOutput: string,
  options: {
    flashSizeMB?: number;
    psramEnabled?: boolean;
    firmwareBinPath: string;
  }
): FirmwareSizeReport {
  const flashTotalBytes = (options.flashSizeMB ?? 16) * 1024 * 1024;
  let ramTotalBytes = ESP32_S3_INTERNAL_RAM_BYTES;

  const trimmed = rawOutput.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const flashUsed = Number(parsed.total_size ?? parsed.used_flash ?? 0);
      const dramUsed =
        Number(parsed.used_dram ?? parsed.dram_data ?? 0) + Number(parsed.dram_bss ?? 0);
      const iramUsed = Number(parsed.used_iram ?? 0);
      const ramUsed = dramUsed + iramUsed;
      return {
        firmwareBinPath: options.firmwareBinPath,
        flashUsedBytes: flashUsed,
        flashTotalBytes,
        flashUsagePercent: Number(((flashUsed / flashTotalBytes) * 100).toFixed(2)),
        ramUsedBytes: ramUsed,
        ramTotalBytes,
        ramUsagePercent: Number(((ramUsed / ramTotalBytes) * 100).toFixed(2)),
        iramUsedBytes: iramUsed,
        dramUsedBytes: dramUsed,
        psramEnabled: Boolean(options.psramEnabled),
        components: [],
        isSimulated: false,
      };
    } catch {
      // fall through
    }
  }

  const totalImgMatch = /Total image size:\s*(\d+)\s*bytes/i.exec(rawOutput);
  const dramDataMatch = /DRAM\s+\.data size:\s*(\d+)\s*bytes/i.exec(rawOutput);
  const dramBssMatch = /DRAM\s+\.bss\s+size:\s*(\d+)\s*bytes/i.exec(rawOutput);
  const iramMatch = /Used static IRAM:\s*(\d+)\s*bytes/i.exec(rawOutput);
  const dramTotalMatch = /Used static DRAM:\s*(\d+)\s*bytes/i.exec(rawOutput);

  // ESP-IDF 5.x 的 esp-idf-size 以表格输出：│ DIRAM │ 145323 │ 42.52 │ 196437 │ 341760 │
  const table = new Map<string, { used: number; total: number }>();
  for (const line of rawOutput.replace(/\u001b\[[0-9;]*m/g, "").split(/\r?\n/)) {
    const cells = line.split(/[│|]/).map((c) => c.trim());
    if (cells.length >= 4 && /^[A-Za-z][A-Za-z ]+$/.test(cells[1]) && /^\d+$/.test(cells[2])) {
      table.set(cells[1], { used: Number(cells[2]), total: Number(cells[5]) || 0 });
    }
  }
  const flashFromTable = (table.get("Flash Code")?.used ?? 0) + (table.get("Flash Data")?.used ?? 0);
  const flashUsedBytes = totalImgMatch ? Number.parseInt(totalImgMatch[1], 10) : flashFromTable;
  const tDram = table.get("DIRAM") ?? table.get("DRAM");
  const tIram = table.get("IRAM");
  if (tDram?.total) ramTotalBytes = tDram.total + (tIram?.total ?? 0);
  const dramUsedBytes = tDram ? tDram.used : dramTotalMatch
    ? Number.parseInt(dramTotalMatch[1], 10)
    : (dramDataMatch ? Number.parseInt(dramDataMatch[1], 10) : 0) +
      (dramBssMatch ? Number.parseInt(dramBssMatch[1], 10) : 0);
  const iramUsedBytes = tIram ? tIram.used : iramMatch ? Number.parseInt(iramMatch[1], 10) : 0;
  const ramUsedBytes = dramUsedBytes + iramUsedBytes;

  return {
    firmwareBinPath: options.firmwareBinPath,
    flashUsedBytes,
    flashTotalBytes,
    flashUsagePercent: Number(((flashUsedBytes / flashTotalBytes) * 100).toFixed(2)),
    ramUsedBytes,
    ramTotalBytes,
    ramUsagePercent: Number(((ramUsedBytes / ramTotalBytes) * 100).toFixed(2)),
    iramUsedBytes,
    dramUsedBytes,
    psramEnabled: Boolean(options.psramEnabled),
    components: [],
    isSimulated: false,
  };
}

export function buildSimulatedFirmwareSizeReport(
  project: NexoraProject | undefined,
  firmwareBinPath: string
): FirmwareSizeReport {
  const flashSizeMB = project?.hardware.board.flashSizeMB ?? 16;
  const psramEnabled = (project?.hardware.board.psramMode ?? "octal") !== "none";
  const widgetCount =
    project?.ui.pages.reduce((sum, p) => sum + p.widgets.length, 0) ?? 4;
  const assetBytes =
    project?.assets.entries.reduce((sum, a) => sum + a.sizeBytes, 0) ?? 0;
  const disp = project?.hardware.display;
  const bytesPerPixel = disp?.colorFormat === "RGB888" ? 3 : 2;
  const lvglBufBytes =
    (disp?.width ?? 240) *
    (disp?.bufferLines ?? 40) *
    bytesPerPixel *
    (disp?.doubleBuffer ? 2 : 1);

  const components: ComponentSizeBreakdown[] = [
    { component: "esp-idf-core", flashBytes: 268_000, ramBytes: 42_000 },
    { component: "lvgl", flashBytes: 184_000, ramBytes: 28_000 + (psramEnabled ? 0 : lvglBufBytes) },
    { component: "nexora_bsp", flashBytes: 24_500, ramBytes: 4_800 },
    { component: "nexora_ui", flashBytes: 6_400 + widgetCount * 1_200, ramBytes: 2_048 + widgetCount * 256 },
    { component: "nexora_logic", flashBytes: 4_200, ramBytes: 1_024 },
    { component: "nexora_assets", flashBytes: 1_024 + assetBytes, ramBytes: 512 },
    { component: "nexora_debug_agent", flashBytes: 14_800, ramBytes: 6_144 },
  ];

  const flashUsedBytes = components.reduce((s, c) => s + c.flashBytes, 0);
  const ramUsedBytes = components.reduce((s, c) => s + c.ramBytes, 0);
  const iramUsedBytes = Math.round(ramUsedBytes * 0.42);
  const dramUsedBytes = ramUsedBytes - iramUsedBytes;
  const flashTotalBytes = flashSizeMB * 1024 * 1024;
  const ramTotalBytes = ESP32_S3_INTERNAL_RAM_BYTES;

  return {
    firmwareBinPath,
    flashUsedBytes,
    flashTotalBytes,
    flashUsagePercent: Number(((flashUsedBytes / flashTotalBytes) * 100).toFixed(2)),
    ramUsedBytes,
    ramTotalBytes,
    ramUsagePercent: Number(((ramUsedBytes / ramTotalBytes) * 100).toFixed(2)),
    iramUsedBytes,
    dramUsedBytes,
    psramEnabled,
    components,
    isSimulated: true,
  };
}
