/**
 * Nexora 稳定对象 ID 体系
 * 所有项目对象使用带类型前缀的稳定 ID，修改显示名称不改变 ID。
 */

export const ID_PREFIXES = [
  "page",
  "widget",
  "event",
  "var",
  "fn",
  "pin",
  "periph",
  "bus",
  "asset",
  "code",
  "plugin",
  "template",
  "ir",
  "style",
  "ai_profile",
  "patch",
] as const;

export type IdPrefix = (typeof ID_PREFIXES)[number];

export type ObjectId<P extends IdPrefix = IdPrefix> = `${P}_${string}`;

export type PageId = ObjectId<"page">;
export type WidgetId = ObjectId<"widget">;
export type EventId = ObjectId<"event">;
export type VariableId = ObjectId<"var">;
export type FunctionId = ObjectId<"fn">;
export type PinId = ObjectId<"pin">;
export type PeripheralId = ObjectId<"periph">;
export type BusId = ObjectId<"bus">;
export type AssetId = ObjectId<"asset">;
export type CodeNodeId = ObjectId<"code">;
export type PluginId = ObjectId<"plugin">;
export type TemplateId = ObjectId<"template">;
export type IrNodeId = ObjectId<"ir">;
export type StyleId = ObjectId<"style">;
export type AiProfileId = ObjectId<"ai_profile">;
export type PatchId = ObjectId<"patch">;

export type NexoraObjectId = ObjectId<IdPrefix>;

const ID_BODY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

let monotonicCounter = 0;

function randomSuffix(length = 8): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(length);
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    monotonicCounter += 1;
    const seed = Date.now() ^ (monotonicCounter * 2654435761);
    for (let i = 0; i < length; i++) {
      bytes[i] = (seed >> ((i % 4) * 8)) & 0xff;
    }
  }
  let out = "";
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function normalizeSlug(slug: string): string {
  return slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
}

/**
 * 生成稳定对象 ID。
 * 传入 slug 时生成可读确定性/半确定性 ID；未传 slug 时生成随机短 ID。
 */
export function createObjectId<P extends IdPrefix>(
  prefix: P,
  slug?: string,
  options?: { deterministic?: boolean }
): ObjectId<P> {
  const normalized = slug ? normalizeSlug(slug) : "";
  if (normalized && options?.deterministic) {
    return `${prefix}_${normalized}` as ObjectId<P>;
  }
  if (normalized) {
    return `${prefix}_${normalized}_${randomSuffix(6)}` as ObjectId<P>;
  }
  return `${prefix}_${randomSuffix(10)}` as ObjectId<P>;
}

/**
 * 解析对象 ID 的前缀与主体部分；不合法返回 null。
 */
export function parseObjectId(id: string): { prefix: IdPrefix; body: string } | null {
  if (typeof id !== "string" || id.length === 0) {
    return null;
  }
  // 按最长前缀优先匹配，确保 ai_profile_ 先于其它前缀
  const sortedPrefixes = [...ID_PREFIXES].sort((a, b) => b.length - a.length);
  for (const prefix of sortedPrefixes) {
    const marker = `${prefix}_`;
    if (id.startsWith(marker)) {
      const body = id.slice(marker.length);
      if (ID_BODY_PATTERN.test(body)) {
        return { prefix, body };
      }
      return null;
    }
  }
  return null;
}

/**
 * 校验对象 ID 格式及可选的前缀约束。
 */
export function isValidObjectId<P extends IdPrefix>(
  id: string,
  expectedPrefix?: P
): id is ObjectId<P> {
  const parsed = parseObjectId(id);
  if (!parsed) {
    return false;
  }
  if (expectedPrefix && parsed.prefix !== expectedPrefix) {
    return false;
  }
  return true;
}

/**
 * 对象 ID 注册表：用于单工程内的唯一性校验与快速按前缀查询。
 */
export class ObjectIdRegistry {
  private readonly ids = new Map<string, IdPrefix>();

  register(id: string): { ok: true } | { ok: false; reason: "invalid_format" | "duplicate" } {
    const parsed = parseObjectId(id);
    if (!parsed) {
      return { ok: false, reason: "invalid_format" };
    }
    if (this.ids.has(id)) {
      return { ok: false, reason: "duplicate" };
    }
    this.ids.set(id, parsed.prefix);
    return { ok: true };
  }

  has(id: string): boolean {
    return this.ids.has(id);
  }

  delete(id: string): boolean {
    return this.ids.delete(id);
  }

  listByPrefix<P extends IdPrefix>(prefix: P): ObjectId<P>[] {
    const result: ObjectId<P>[] = [];
    for (const [id, p] of this.ids.entries()) {
      if (p === prefix) {
        result.push(id as ObjectId<P>);
      }
    }
    return result;
  }

  size(): number {
    return this.ids.size;
  }

  clear(): void {
    this.ids.clear();
  }
}
