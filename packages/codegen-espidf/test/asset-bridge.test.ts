import { describe, expect, it } from "vitest";
import { planEspIdfProjectFiles } from "../src/index.js";
import { emitAssetsComponent, imageAssetSymbol, audioAssetSymbol } from "../src/assetsAndDebugEmitter.js";
import { loadFixture } from "./coverageProject.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
const wav = Buffer.from("524946462400000057415645666d7420", "hex");

function project(): any {
  const p = loadFixture();
  p.assets.entries = [];
  p.extraFiles = {};
  return p;
}

function image(fields: Record<string, unknown> = {}): any {
  return {
    id: "bridge_image",
    name: "image.png",
    kind: "image",
    relativePath: "images/bridge_image.png",
    mimeType: "image/png",
    sizeBytes: png.length,
    width: 1,
    height: 1,
    ...fields,
  };
}

function audio(fields: Record<string, unknown> = {}): any {
  return {
    id: "bridge_audio",
    name: "sound.wav",
    kind: "audio",
    relativePath: "audio/bridge_audio.wav",
    mimeType: "audio/wav",
    sizeBytes: wav.length,
    ...fields,
  };
}

function arrayBytes(source: string, symbol: string): number[] {
  const marker = "static const uint8_t " + symbol + "[";
  const start = source.indexOf(marker);
  if (start < 0) throw new Error("missing array " + symbol);
  const open = source.indexOf("{", start);
  const close = source.indexOf("};", open);
  const declared = Number(source.slice(start + marker.length, source.indexOf("]", start)));
  const bytes = [...source.slice(open + 1, close).matchAll(/0x([0-9A-F]{2})/g)].map((x) => parseInt(x[1]!, 16));
  expect(bytes.length).toBe(declared);
  return bytes;
}

function generated(p: any): string {
  return planEspIdfProjectFiles(p, "2026-12-29T00:00:00Z").files
    .find((f) => f.relativePath.endsWith("nexora_assets/nexora_assets.c"))!.content;
}

function generatedImage(entry: any, extraFiles: unknown = {}): number[] {
  const p = project();
  p.assets.entries = [image(entry)];
  p.extraFiles = extraFiles;
  return arrayBytes(generated(p), imageAssetSymbol("bridge_image") + "_map");
}

function generatedAudio(entry: any, extraFiles: unknown = {}): number[] {
  const p = project();
  p.assets.entries = [audio(entry)];
  p.extraFiles = extraFiles;
  return arrayBytes(generated(p), audioAssetSymbol("bridge_audio") + "_data");
}

describe("资源抽屉素材嵌入固件", () => {
  it("嵌入 dataUrl Base64 图片的真实字节", () => {
    const p = project();
    const dataUrl = "data:image/png;base64," + png.toString("base64");
    p.assets.entries = [image({ dataUrl })];
    p.extraFiles = { "assets/images/bridge_image.png": png.toString("base64") };
    const source = generated(p);
    const bytes = arrayBytes(source, "nexora_img_bridge_image_map");
    expect(Buffer.from(bytes).equals(png)).toBe(true);
    expect(generatedImage({ dataUrl })).toEqual([...png]);
    expect(bytes).not.toEqual(generatedImage({}));
  });

  it("嵌入 JPG Base64 与 URL 编码的 SVG Data URL", () => {
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    expect(generatedImage({
      mimeType: "image/jpeg",
      relativePath: "images/bridge_image.jpg",
      dataUrl: "data:image/jpeg;base64," + jpg.toString("base64"),
    })).toEqual([...jpg]);

    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>中文 + 1,2</text></svg>';
    expect(generatedImage({
      mimeType: "image/svg+xml",
      relativePath: "images/bridge_image.svg",
      dataUrl: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg),
    })).toEqual([...Buffer.from(svg, "utf8")]);
  });

  it("从资源抽屉的 project.extraFiles 嵌入真实音频字节", () => {
    const mp3 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0xff, 0xfb, 0x90]);
    expect(generatedAudio({}, { "assets/audio/bridge_audio.wav": wav.toString("base64") })).toEqual([...wav]);
    expect(generatedAudio(
      { mimeType: "audio/mpeg", relativePath: "audio/bridge_audio.mp3" },
      { "assets/audio/bridge_audio.mp3": mp3.toString("base64") }
    )).toEqual([...mp3]);
    expect(generatedAudio({ path: "custom/sound.wav" }, { "custom/sound.wav": wav.toString("base64") }))
      .toEqual([...wav]);
  });

  it("支持 extraFiles 的各种二进制和文本表示", () => {
    const key = "assets/audio/bridge_audio.wav";
    const padded = new Uint8Array([99, ...wav, 88]);
    const values: unknown[] = [
      new Uint8Array(wav),
      padded.subarray(1, padded.length - 1),
      Buffer.from(wav),
      new Uint8Array(wav).buffer,
      [...wav],
      wav.toString("base64"),
      "data:audio/wav;base64," + wav.toString("base64"),
    ];
    for (const value of values) {
      expect(generatedAudio({}, { [key]: value })).toEqual([...wav]);
    }
    const svg = "<svg>中文文本</svg>";
    expect(generatedImage({}, { "assets/images/bridge_image.png": svg })).toEqual([...Buffer.from(svg)]);
  });

  it("按 bytes、dataBase64、dataUrl、extraFiles 的顺序读取", () => {
    const all = {
      bytes: [1, 2],
      dataBase64: Buffer.from([3, 4]).toString("base64"),
      dataUrl: "data:audio/wav;base64," + Buffer.from([5, 6]).toString("base64"),
    };
    const extra = { "assets/audio/bridge_audio.wav": Buffer.from([7, 8]).toString("base64") };
    expect(generatedAudio(all, extra)).toEqual([1, 2]);
    expect(generatedAudio({ ...all, bytes: [] }, extra)).toEqual([3, 4]);
    expect(generatedAudio({ ...all, bytes: [], dataBase64: "" }, extra)).toEqual([5, 6]);
    expect(generatedAudio({ dataUrl: "" }, extra)).toEqual([7, 8]);
  });

  it("缺失、空或无效资源安全回退到占位数据", () => {
    const fallbackImage = generatedImage({});
    const fallbackAudio = generatedAudio({});
    expect(fallbackImage.length).toBeGreaterThan(0);
    expect(fallbackAudio.length).toBeGreaterThan(0);

    const p = project();
    p.assets.entries = [image(), audio()];
    delete p.extraFiles;
    expect(() => emitAssetsComponent(p)).not.toThrow();

    const cases: Array<[Record<string, unknown>, unknown]> = [
      [{ bytes: [], dataBase64: "", dataUrl: "" }, { "assets/images/bridge_image.png": "" }],
      [{ dataUrl: "data:image/png;base64," }, { "assets/images/bridge_image.png": [] }],
      [{ dataUrl: "data:image/svg+xml," }, { "assets/images/bridge_image.png": new Uint8Array() }],
      [{ dataUrl: "data:image/png;base64,***" }, { "assets/images/bridge_image.png": new ArrayBuffer(0) }],
      [{ dataUrl: "data:image/png" }, { "assets/images/bridge_image.png": null }],
      [{}, null],
      [{ path: "__proto__" }, {}],
    ];
    for (const [entry, extra] of cases) {
      expect(generatedImage(entry, extra)).toEqual(fallbackImage);
    }
    expect(generatedAudio({}, { "assets/audio/bridge_audio.wav": "" })).toEqual(fallbackAudio);
    expect(generatedImage(
      { dataUrl: "data:image/png;base64," },
      { "assets/images/bridge_image.png": png.toString("base64") }
    )).toEqual([...png]);
  });
});
