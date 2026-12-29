import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { NodeSerialTransportAdapter } from "../src/index.js";

/**
 * host-service 侧 serialport 加载检测。
 * 该用例记录事实，不因 serialport 未安装而失败：未安装时要求给出安装指引。
 */
describe("serialport 原生包加载检测（host-service 侧）", () => {
  it("从 packages/host-service 解析 serialport 并记录结果", async () => {
    const req = createRequire(new URL("../../host-service/package.json", import.meta.url));
    let resolved: string | null = null;
    try {
      resolved = req.resolve("serialport");
    } catch {
      resolved = null;
    }
    const info = await NodeSerialTransportAdapter.probeNativeSerialSupport();
    console.info("[serialport probe]", JSON.stringify({ resolvedFromHostService: resolved, ...info }));
    expect(info.packageName).toBe("serialport");
    if (resolved === null) {
      expect(info.available).toBe(false);
      expect(info.installGuide.length).toBeGreaterThan(0);
    } else {
      expect(info.available).toBe(true);
    }
  });
});
