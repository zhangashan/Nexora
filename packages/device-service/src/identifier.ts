import {
  DebugFrameFlags,
  DebugMsgType,
  decodeDebugFrame,
  encodeDebugFrame,
  type DeviceDescriptor,
  type SerialPortLeaseOwner,
} from "@nexora/core-model";
import type { RawPortDescriptor, SerialTransportProvider } from "./transport.js";

/**
 * 细分串口类型（兼容 ESP32-S3 原生 USB Serial/JTAG、USB CDC 与 CH343P USB-UART）。
 */
export type DetectedPortSubKind =
  | "esp32s3_usb_serial_jtag"
  | "esp32s3_usb_cdc"
  | "ch343p_uart"
  | "unknown_serial";

export type IdentificationSource = "vid_pid" | "descriptor" | "probe";

export interface PortProbeResult {
  responded: boolean;
  chip?: string;
  subKindHint?: DetectedPortSubKind;
  supportsDebugAgent: boolean;
  supportsJtag: boolean;
  firmwareVersion?: string;
  rawText?: string;
}

export interface ExtendedDeviceDescriptor extends DeviceDescriptor {
  subKind: DetectedPortSubKind;
  confidence: "high" | "medium" | "low";
  identifiedBy: IdentificationSource[];
  probe?: PortProbeResult;
}

function normalizeHexId(id?: string): string {
  if (!id) return "";
  return id.trim().toLowerCase().replace(/^0x/, "").padStart(4, "0");
}

function mapSubKindToConnectionKind(
  subKind: DetectedPortSubKind
): DeviceDescriptor["connectionKind"] {
  switch (subKind) {
    case "esp32s3_usb_serial_jtag":
    case "esp32s3_usb_cdc":
      return "esp32s3_native_usb";
    case "ch343p_uart":
      return "ch343p_uart";
    default:
      return "unknown_serial";
  }
}

function buildHumanLabel(raw: RawPortDescriptor, subKind: DetectedPortSubKind): string {
  const suffix =
    subKind === "esp32s3_usb_serial_jtag"
      ? "ESP32-S3 原生 USB Serial/JTAG"
      : subKind === "esp32s3_usb_cdc"
        ? "ESP32-S3 USB CDC"
        : subKind === "ch343p_uart"
          ? "CH343P USB-UART"
          : raw.friendlyName || raw.product || "通用串口设备";
  return `${raw.port} (${suffix})`;
}

/**
 * 结合 VID/PID 与厂商/产品/接口描述符特征进行静态识别（不单靠固定 VID/PID）。
 */
export function identifyPortByMetadata(
  raw: RawPortDescriptor,
  leasedBy: SerialPortLeaseOwner | null = null
): ExtendedDeviceDescriptor {
  const vid = normalizeHexId(raw.vendorId);
  const pid = normalizeHexId(raw.productId);
  const text = [
    raw.manufacturer ?? "",
    raw.product ?? "",
    raw.friendlyName ?? "",
    raw.interfaceDescription ?? "",
    raw.pnpId ?? "",
  ]
    .join(" ")
    .toLowerCase();

  let subKind: DetectedPortSubKind = "unknown_serial";
  const sources = new Set<IdentificationSource>();

  // 1. VID/PID 特征
  if (vid === "303a") {
    sources.add("vid_pid");
    if (pid === "1001") {
      subKind = "esp32s3_usb_serial_jtag";
    } else if (pid === "0002" || pid === "1002" || pid === "80c2") {
      subKind = "esp32s3_usb_cdc";
    } else {
      subKind = text.includes("jtag") ? "esp32s3_usb_serial_jtag" : "esp32s3_usb_cdc";
    }
  } else if (vid === "1a86" && (pid === "55d3" || pid === "55d4" || pid === "55d2")) {
    sources.add("vid_pid");
    subKind = "ch343p_uart";
  }

  // 2. 描述符与接口文本特征（即使 VID/PID 未知或为定制 OEM 也能识别）
  if (
    text.includes("usb jtag/serial debug unit") ||
    (text.includes("esp32-s3") && text.includes("jtag")) ||
    (text.includes("espressif") && text.includes("jtag"))
  ) {
    sources.add("descriptor");
    subKind = "esp32s3_usb_serial_jtag";
  } else if (
    text.includes("ch343") ||
    text.includes("usb-enhanced-serial ch343") ||
    (text.includes("wch") && text.includes("ch343"))
  ) {
    sources.add("descriptor");
    subKind = "ch343p_uart";
  } else if (
    (text.includes("esp32-s3") || text.includes("espressif")) &&
    (text.includes("cdc") || text.includes("acm") || text.includes("tinyusb"))
  ) {
    sources.add("descriptor");
    if (subKind === "unknown_serial") {
      subKind = "esp32s3_usb_cdc";
    }
  } else if (text.includes("esp32-s3") || text.includes("esp32s3")) {
    sources.add("descriptor");
    if (subKind === "unknown_serial") {
      subKind = "esp32s3_usb_cdc";
    }
  }

  const connectionKind = mapSubKindToConnectionKind(subKind);
  const isEsp32S3Likely =
    subKind === "esp32s3_usb_serial_jtag" ||
    subKind === "esp32s3_usb_cdc" ||
    subKind === "ch343p_uart";

  const confidence: ExtendedDeviceDescriptor["confidence"] =
    sources.size >= 2 ? "high" : sources.size === 1 ? "medium" : "low";

  return {
    port: raw.port,
    label: buildHumanLabel(raw, subKind),
    vendorId: raw.vendorId,
    productId: raw.productId,
    manufacturer: raw.manufacturer,
    serialNumber: raw.serialNumber,
    connectionKind,
    subKind,
    isEsp32S3Likely,
    leasedBy,
    confidence,
    identifiedBy: [...sources],
  };
}

export interface ProbeOptions {
  baudRate?: number;
  timeoutMs?: number;
}

/**
 * 主动通信探测：发送 Nexora DEVICE_INFO_REQ 协议帧 + 文本识别探测，
 * 在 VID/PID 未知或定制桥接场景下也能确认是否为 ESP32-S3 / Nexora 调试代理 / CH343P 通道。
 */
export async function probeSerialPort(
  transport: SerialTransportProvider,
  raw: RawPortDescriptor,
  options?: ProbeOptions
): Promise<PortProbeResult> {
  const baudRate = options?.baudRate ?? 115200;
  const timeoutMs = options?.timeoutMs ?? 120;

  let conn;
  try {
    conn = await transport.openPort(raw.port, { baudRate });
  } catch {
    return {
      responded: false,
      supportsDebugAgent: false,
      supportsJtag: false,
    };
  }

  const rxChunks: Uint8Array[] = [];
  const offData = conn.onData((chunk) => {
    rxChunks.push(chunk);
  });

  try {
    const probeFrame = encodeDebugFrame({
      msgType: DebugMsgType.DEVICE_INFO_REQ,
      seq: 1,
      flags: DebugFrameFlags.ACK_REQ,
      payload: new Uint8Array(0),
    });
    await conn.write(probeFrame);

    await new Promise<void>((resolve) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (rxChunks.length > 0 || Date.now() - started >= timeoutMs) {
          clearInterval(timer);
          resolve();
        }
      }, 10);
    });

    if (rxChunks.length === 0) {
      return {
        responded: false,
        supportsDebugAgent: false,
        supportsJtag: false,
      };
    }

    const totalLen = rxChunks.reduce((sum, c) => sum + c.byteLength, 0);
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of rxChunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }

    // 优先尝试解析 Nexora 二进制帧应答
    const decoded = decodeDebugFrame(merged);
    if (decoded.ok && (decoded.frame.msgType === DebugMsgType.DEVICE_INFO_RESP || decoded.frame.msgType === DebugMsgType.HANDSHAKE_RESP)) {
      const payloadText = new TextDecoder().decode(decoded.frame.payload);
      let chip: string | undefined;
      let firmwareVersion: string | undefined;
      let subKindHint: DetectedPortSubKind | undefined;
      let supportsJtag = false;
      try {
        const info = JSON.parse(payloadText) as {
          chip?: string;
          firmwareVersion?: string;
          transport?: string;
          supportsJtag?: boolean;
        };
        chip = info.chip;
        firmwareVersion = info.firmwareVersion;
        supportsJtag = Boolean(info.supportsJtag);
        if (info.transport === "usb_serial_jtag") {
          subKindHint = "esp32s3_usb_serial_jtag";
        } else if (info.transport === "usb_cdc") {
          subKindHint = "esp32s3_usb_cdc";
        } else if (info.transport === "ch343p_uart") {
          subKindHint = "ch343p_uart";
        }
      } catch {
        // 非 JSON 负载也说明支持 Nexora 调试代理协议
        if (payloadText.toLowerCase().includes("esp32-s3")) {
          chip = "esp32s3";
        }
      }

      return {
        responded: true,
        chip: chip ?? "esp32s3",
        subKindHint,
        supportsDebugAgent: true,
        supportsJtag,
        firmwareVersion,
        rawText: payloadText,
      };
    }

    // 回退解析纯文本启动日志 / Bootloader / AT 响应
    const text = new TextDecoder().decode(merged);
    const lower = text.toLowerCase();
    const isEsp32S3 = lower.includes("esp32-s3") || lower.includes("esp32s3");
    const isCh343 = lower.includes("ch343");
    const isJtag = lower.includes("usb_serial_jtag") || lower.includes("jtag");
    const isCdc = lower.includes("usb_cdc") || lower.includes("tinyusb");

    let subKindHint: DetectedPortSubKind | undefined;
    if (isJtag) subKindHint = "esp32s3_usb_serial_jtag";
    else if (isCdc) subKindHint = "esp32s3_usb_cdc";
    else if (isCh343) subKindHint = "ch343p_uart";
    else if (isEsp32S3) subKindHint = "esp32s3_usb_cdc";

    return {
      responded: true,
      chip: isEsp32S3 ? "esp32s3" : undefined,
      subKindHint,
      supportsDebugAgent: false,
      supportsJtag: isJtag,
      rawText: text,
    };
  } finally {
    offData();
    await conn.close().catch(() => undefined);
  }
}

/**
 * 合并静态识别与主动探测结果。
 */
export function mergeProbeIntoDescriptor(
  base: ExtendedDeviceDescriptor,
  probe: PortProbeResult
): ExtendedDeviceDescriptor {
  if (!probe.responded) {
    return { ...base, probe };
  }

  const subKind =
    base.subKind === "unknown_serial" && probe.subKindHint
      ? probe.subKindHint
      : probe.subKindHint && base.confidence === "low"
        ? probe.subKindHint
        : base.subKind;

  const sources = new Set<IdentificationSource>(base.identifiedBy);
  sources.add("probe");

  const isEsp32S3Likely =
    base.isEsp32S3Likely ||
    probe.chip?.toLowerCase() === "esp32s3" ||
    probe.chip?.toLowerCase() === "esp32-s3" ||
    probe.supportsDebugAgent;

  return {
    ...base,
    subKind,
    connectionKind: mapSubKindToConnectionKind(subKind),
    label: buildHumanLabel(
      {
        port: base.port,
        friendlyName: base.label,
        manufacturer: base.manufacturer,
      },
      subKind
    ),
    isEsp32S3Likely,
    confidence: "high",
    identifiedBy: [...sources],
    probe,
  };
}
