import { Sha256 } from "../../packages/core-model/src/sha256.ts";
export function createHash(alg) {
  if (String(alg).toLowerCase() !== "sha256") throw new Error("浏览器环境仅支持 sha256");
  const h = new Sha256();
  const api = { update: (d) => (h.update(d), api), digest: () => h.digestHex() };
  return api;
}
export default { createHash };
