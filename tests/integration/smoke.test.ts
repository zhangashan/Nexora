import { describe, expect, it } from "vitest";
import {
  createEsp32S3MotorDemoProject,
  checkReferentialIntegrity,
  validateProjectModel,
} from "@nexora/core-model";

describe("Phase 1 集成冒烟测试", () => {
  it("基准演示工程模型校验与引用完整性应零错误通过", () => {
    const project = createEsp32S3MotorDemoProject();
    expect(validateProjectModel(project).valid).toBe(true);
    expect(checkReferentialIntegrity(project).valid).toBe(true);
  });
});
