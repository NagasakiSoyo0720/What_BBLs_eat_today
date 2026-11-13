import { describe, expect, it } from "vitest";
import { classifyThrownError, classifyWriteResult } from "./errors";

describe("写结果分类（错误三要素）", () => {
  it("2xx 视为成功", () => {
    expect(classifyWriteResult({ status: 200, body: {} })).toBeNull();
    expect(classifyWriteResult({ status: 201, body: null })).toBeNull();
  });

  it("409 并发冲突", () => {
    const failure = classifyWriteResult({
      status: 409,
      body: { code: "SCHEDULE_VERSION_CONFLICT", message: "version conflict" },
    });
    expect(failure).toMatchObject({ kind: "conflict", status: 409 });
    expect(failure?.what).toContain("冲突");
    expect(failure?.action).toContain("重新载入");
  });

  it("401 / 403 / 404 / 500", () => {
    expect(classifyWriteResult({ status: 401, body: { code: "AUTH_REQUIRED", message: "auth" } })?.kind).toBe("auth");
    expect(
      classifyWriteResult({ status: 403, body: { code: "PERMISSION_DENIED", message: "denied" } })?.kind,
    ).toBe("forbidden");
    expect(classifyWriteResult({ status: 404, body: {} })?.kind).toBe("not_found");
    expect(classifyWriteResult({ status: 500, body: {} })?.kind).toBe("server");
  });

  it("400 校验错误列出字段提示", () => {
    const failure = classifyWriteResult({
      status: 400,
      body: {
        code: "VALIDATION_ERROR",
        message: "validation failed",
        fields: [{ field: "content", message: "must be 1 to 2000 characters" }],
      },
    });
    expect(failure?.kind).toBe("validation");
    expect(failure?.why).toContain("内容");
    expect(failure?.why).toContain("1 to 2000");
  });

  it("未知状态仍给出可展示说明", () => {
    const failure = classifyWriteResult({ status: 418, body: { message: "teapot" } });
    expect(failure?.kind).toBe("server");
    expect(failure?.why).toContain("teapot");
  });

  it("宿主桥异常映射为连接失败", () => {
    const failure = classifyThrownError(new Error("HOST_UNAVAILABLE"));
    expect(failure.kind).toBe("network");
    expect(failure.why).toContain("HOST_UNAVAILABLE");
  });
});
