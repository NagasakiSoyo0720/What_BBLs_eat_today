import { describe, expect, it } from "vitest";
import { bodyField, explainCode, parseWriteResult, reasonText } from "./core/api";

describe("write result parsing (§7.7)", () => {
  it("recognizes success and extracts data", () => {
    const result = parseWriteResult({ status: 201, body: { schedule: { id: "s1" } } });
    expect(result.ok).toBe(true);
    expect((bodyField({ status: 201, body: { schedule: { id: "s1" } } }, "schedule") as { id: string }).id).toBe("s1");
  });

  it("surfaces code, message and field issues", () => {
    const result = parseWriteResult({
      status: 400,
      body: {
        code: "VALIDATION_ERROR",
        message: "validation failed",
        fields: [{ field: "title", message: "must not be empty" }],
        requestId: "r1",
      },
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("VALIDATION_ERROR");
    expect(result.fields).toEqual([{ field: "title", message: "must not be empty" }]);
    expect(reasonText(result)).toBe("title：must not be empty");
  });

  it("falls back for non-JSON bodies", () => {
    const result = parseWriteResult({ status: 502, body: null });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("HTTP_ERROR");
    expect(reasonText(result)).toContain("服务器返回 502");
  });

  it("explains known error codes", () => {
    expect(explainCode("USERNAME_TAKEN")).toContain("NFC");
    expect(explainCode("AUTH_REQUIRED")).toContain("重新登录");
    // U1.4：满员与登录即占坑文案（§4.1 / §6.1）。
    expect(explainCode("USER_LIMIT_REACHED")).toContain("6 人名额已满");
    expect(explainCode("USER_LIMIT_REACHED")).toContain("已有账号仍可登录");
    expect(explainCode("SOMETHING_NEW")).toContain("SOMETHING_NEW");
    expect(reasonText(parseWriteResult({ status: 401, body: { code: "AUTH_REQUIRED", message: "authentication required" } }))).toContain(
      "重新登录",
    );
  });
});
