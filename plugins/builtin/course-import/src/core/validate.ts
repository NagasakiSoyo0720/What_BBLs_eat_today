// 第一步：文件校验（§6.3）与文本层分类。纯函数，不接触文件系统。
import type {
  PdfMeta,
  TextLayerInfo,
  ValidationIssue,
  ValidationResult,
} from "./types";
import { PDF_LIMITS } from "./types";

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function basename(fileName: string): string {
  const parts = fileName.split(/[\\/]/);
  return parts[parts.length - 1] ?? "";
}

/**
 * 校验 .pdf 扩展名、MIME、%PDF 文件签名、大小上限、页数上限与加密状态。
 * pageCount 在打开 PDF 前为 null，此时跳过页数检查，打开后必须再次调用。
 */
export function validatePdfMeta(
  meta: PdfMeta,
  limits: { maxBytes: number; maxPages: number } = PDF_LIMITS,
): ValidationResult {
  const issues: ValidationIssue[] = [];
  const add = (severity: SeverityLike, code: string, field: string, message: string): void => {
    issues.push({ severity, code, field, message });
  };

  const name = basename(meta.fileName);
  if (!/\.pdf$/i.test(name)) {
    add("error", "FILE_EXTENSION", "fileName", "只接受 .pdf 文件；请确认文件扩展名。");
  }

  const mime = (meta.mimeType || "").split(";")[0].trim().toLowerCase();
  if (mime === "") {
    add(
      "warning",
      "MIME_MISSING",
      "mimeType",
      "系统未报告文件类型；已按文件签名继续校验。",
    );
  } else if (mime === "application/octet-stream") {
    add(
      "warning",
      "MIME_GENERIC",
      "mimeType",
      "文件类型被报告为通用二进制；已按文件签名继续校验。",
    );
  } else if (mime !== "application/pdf") {
    add("error", "MIME_MISMATCH", "mimeType", `文件类型为 ${mime}，不是 application/pdf。`);
  }

  if (!meta.signature.startsWith("%PDF")) {
    add(
      "error",
      "BAD_SIGNATURE",
      "signature",
      "文件头不是 %PDF，可能已损坏或被改扩展名。",
    );
  }

  if (meta.byteLength <= 0) {
    add("error", "EMPTY_FILE", "byteLength", "文件为空（0 字节）。");
  } else if (meta.byteLength > limits.maxBytes) {
    add(
      "error",
      "FILE_TOO_LARGE",
      "byteLength",
      `文件大小 ${formatBytes(meta.byteLength)} 超过上限 ${formatBytes(limits.maxBytes)}。`,
    );
  }

  if (meta.pageCount !== null) {
    if (meta.pageCount <= 0) {
      add("error", "CORRUPTED_PAGE_COUNT", "pageCount", "PDF 报告 0 页，文件可能已损坏。");
    } else if (meta.pageCount > limits.maxPages) {
      add(
        "error",
        "PAGE_LIMIT",
        "pageCount",
        `共 ${meta.pageCount} 页，超过上限 ${limits.maxPages} 页。`,
      );
    }
  }

  if (meta.encrypted) {
    add("error", "ENCRYPTED", "encrypted", "PDF 已加密，需要密码才能读取文本层。");
  }

  return {
    ok: !issues.some((i) => i.severity === "error"),
    issues,
    limits,
  };
}

type SeverityLike = "error" | "warning" | "info";

/**
 * 文本层判定：所有页面都没有足够文本时视为无文本层（扫描件）。
 * 有文本层的页面即使有空白页也仍继续，由用户校正空行。
 */
export function classifyTextLayer(pageTextLengths: number[], minChars = 10): TextLayerInfo {
  const pageCount = pageTextLengths.length;
  let totalChars = 0;
  let emptyPageCount = 0;
  for (const length of pageTextLengths) {
    totalChars += Math.max(0, length);
    if (length < minChars) emptyPageCount += 1;
  }
  return {
    hasTextLayer: pageCount > 0 && totalChars >= minChars && emptyPageCount < pageCount,
    totalChars,
    emptyPageCount,
    pageCount,
  };
}

/** 无文本层时的统一提示（§6.3：明确转手工录入，不产生空课表/伪造课程）。 */
export function noTextLayerIssue(info: TextLayerInfo): ValidationIssue {
  return {
    code: "NO_TEXT_LAYER",
    severity: "error",
    message:
      info.pageCount === 0
        ? "未读取到任何页面，无法提取文本层。"
        : `共 ${info.pageCount} 页，只提取到 ${info.totalChars} 个字符；该 PDF 可能是扫描件或图片，没有可提取的文本层。`,
  };
}

/** 把校验问题拼成三要素中的“原因”文本（§6.7）。 */
export function describeIssues(issues: ValidationIssue[]): string {
  const errors = issues.filter((i) => i.severity === "error");
  const list = errors.length > 0 ? errors : issues;
  return list.map((i) => i.message).join("；");
}
