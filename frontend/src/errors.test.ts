// U1.4：登录错误归因——401 统一为凭据失败，409 USER_LIMIT_REACHED 进入容量阶段。
// 纯函数，无 DOM/IO。
import { describe, expect, it } from "vitest";
import { classifyError, stageOf } from "./errors";

describe("登录错误归因（SPEC-3.2 §4.1 / U1.4）", () => {
  it("6 人满员 → capacity 阶段，并给出可执行下一步", () => {
    const h = classifyError(
      "http 409: USER_LIMIT_REACHED server user capacity reached (6 accounts)",
    );
    expect(h.stage).toBe("capacity");
    expect(h.title).toContain("6 人名额已满");
    expect(h.next).toContain("已有账号仍可");
  });

  it("401 保持统一凭据失败文案，不暴露用户名是否存在", () => {
    for (const raw of [
      "http 401: AUTH_REQUIRED authentication required",
      "http 401: ACCOUNT_DISABLED account disabled",
    ]) {
      const h = classifyError(raw);
      expect(h.stage).toBe("credential");
      expect(h.title).toContain("用户名或固定密码不对");
    }
  });

  it("课表版本冲突不会被误判为容量问题", () => {
    expect(stageOf("http 409: SCHEDULE_VERSION_CONFLICT schedule version conflict")).toBe("http");
  });
});
