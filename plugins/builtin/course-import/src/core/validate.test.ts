import { describe, expect, it } from "vitest";
import {
  classifyTextLayer,
  describeIssues,
  formatBytes,
  noTextLayerIssue,
  validatePdfMeta,
} from "./validate";
import type { PdfMeta } from "./types";
import { PDF_LIMITS } from "./types";
import { normalizeText, summarizeLine } from "./normalize";

function meta(overrides: Partial<PdfMeta> = {}): PdfMeta {
  return {
    fileName: "课表.pdf",
    mimeType: "application/pdf",
    byteLength: 1024,
    signature: "%PDF-1.7",
    pageCount: 2,
    encrypted: false,
    ...overrides,
  };
}

describe("validatePdfMeta", () => {
  it("接受合法 PDF", () => {
    const result = validatePdfMeta(meta());
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.limits.maxBytes).toBe(PDF_LIMITS.maxBytes);
  });

  it("拒绝非 .pdf 扩展名", () => {
    const result = validatePdfMeta(meta({ fileName: "课表.txt" }));
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("FILE_EXTENSION");
  });

  it("拒绝 MIME 明确不是 PDF 的文件", () => {
    const result = validatePdfMeta(meta({ mimeType: "image/png" }));
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("MIME_MISMATCH");
  });

  it("通用二进制 MIME 仅警告，按签名继续", () => {
    const result = validatePdfMeta(meta({ mimeType: "application/octet-stream" }));
    expect(result.ok).toBe(true);
    expect(result.issues.map((i) => i.code)).toContain("MIME_GENERIC");
  });

  it("拒绝坏文件签名（改扩展名）", () => {
    const result = validatePdfMeta(meta({ signature: "PK\u0003\u0004" }));
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("BAD_SIGNATURE");
  });

  it("拒绝空文件", () => {
    const result = validatePdfMeta(meta({ byteLength: 0, signature: "" }));
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("EMPTY_FILE");
  });

  it("拒绝超过 20MB 的文件", () => {
    const result = validatePdfMeta(meta({ byteLength: PDF_LIMITS.maxBytes + 1 }));
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("FILE_TOO_LARGE");
    expect(result.issues.find((i) => i.code === "FILE_TOO_LARGE")?.message).toContain("20.0 MB");
  });

  it("拒绝超过 50 页", () => {
    const result = validatePdfMeta(meta({ pageCount: 51 }));
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("PAGE_LIMIT");
  });

  it("允许恰好 50 页 / 恰好 20MB", () => {
    const result = validatePdfMeta(meta({ pageCount: 50, byteLength: PDF_LIMITS.maxBytes }));
    expect(result.ok).toBe(true);
  });

  it("拒绝加密 PDF", () => {
    const result = validatePdfMeta(meta({ encrypted: true }));
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("ENCRYPTED");
  });

  it("未打开前 pageCount 为 null 时跳过页数检查", () => {
    expect(validatePdfMeta(meta({ pageCount: null })).ok).toBe(true);
  });

  it("0 页视为损坏", () => {
    const result = validatePdfMeta(meta({ pageCount: 0 }));
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("CORRUPTED_PAGE_COUNT");
  });

  it("一次列出多个问题而不是只报第一个", () => {
    const result = validatePdfMeta(
      meta({ fileName: "x.docx", signature: "NOPE", byteLength: 0, pageCount: 51 }),
    );
    const codes = result.issues.map((i) => i.code);
    expect(codes).toEqual(
      expect.arrayContaining(["FILE_EXTENSION", "BAD_SIGNATURE", "EMPTY_FILE", "PAGE_LIMIT"]),
    );
    expect(describeIssues(result.issues)).toContain("文件头");
  });
});

describe("classifyTextLayer", () => {
  it("所有页面为空 → 无文本层", () => {
    const info = classifyTextLayer([0, 0, 3]);
    expect(info.hasTextLayer).toBe(false);
    expect(info.emptyPageCount).toBe(3);
    const issue = noTextLayerIssue(info);
    expect(issue.code).toBe("NO_TEXT_LAYER");
    expect(issue.severity).toBe("error");
    expect(issue.message).toContain("扫描件");
  });

  it("部分页面有文本 → 有文本层", () => {
    const info = classifyTextLayer([120, 0]);
    expect(info.hasTextLayer).toBe(true);
    expect(info.totalChars).toBe(120);
  });

  it("没有页面 → 无文本层", () => {
    expect(classifyTextLayer([]).hasTextLayer).toBe(false);
  });
});

describe("normalizeText", () => {
  it("统一换行、全角转半角、折叠空白，并保留 rawText", () => {
    const raw = "周一\t第１－２节　高等数学\r\n\r\n  张三    教A101  \r单周";
    const result = normalizeText(raw);
    expect(result.rawText).toBe(raw);
    expect(result.lines).toEqual(["周一 第1-2节 高等数学", "张三 教A101", "单周"]);
    expect(result.removedEmptyLines).toBe(1);
  });

  it("分隔符两侧不留空格", () => {
    const result = normalizeText("课程 : 高等数学 , 教师 : 张三");
    expect(result.lines[0]).toBe("课程:高等数学,教师:张三");
  });

  it("去掉零宽字符", () => {
    expect(normalizeText("周\u200b一").lines[0]).toBe("周一");
  });

  it("summarizeLine 截断长行", () => {
    expect(summarizeLine("abcdef", 3)).toBe("abc…");
    expect(summarizeLine("abc", 3)).toBe("abc");
  });
});

describe("formatBytes", () => {
  it("按量级显示", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(20 * 1024 * 1024)).toBe("20.0 MB");
  });
});
