import path from "node:path";
import { expect, it } from "vitest";
import { isAllowedCall, isTrustedUrl, resolveAppAsset } from "../src/index.js";
it("来源、方法与资源路径校验", () => {
  expect(isTrustedUrl("app://nexora/index.html", "app://nexora/")).toBe(true);
  expect(isTrustedUrl("app://evil/", "app://nexora/")).toBe(false);
  expect(isTrustedUrl("https://example.com", "http://localhost:8602")).toBe(false);
  expect(isAllowedCall("project", "open")).toBe(true);
  expect(isAllowedCall("__proto__", "open")).toBe(false);
  const root = path.resolve("gui");
  expect(resolveAppAsset(root, "app://nexora/")).toBe(path.join(root, "index.html"));
  expect(resolveAppAsset(root, "app://nexora/..%2f..%2fetc%2fpasswd")).toBeNull();
});
