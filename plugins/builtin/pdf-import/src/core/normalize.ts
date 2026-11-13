// 第三步：文本规范化（§6.3）。保留原文，输出清理后的行数组。
import type { NormalizedText } from "./types";

const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;

/**
 * - 统一换行（CRLF/CR → LF）
 * - NFKC：全角字母/数字/标点转半角
 * - 去零宽字符、制表符、全角空格；行内多空格折叠
 * - 去行首尾空白与空行
 * - 分隔符两侧不留空格，便于字段切分
 *
 * rawText 原样返回，保证“保留 raw_text”可追溯。
 */
export function normalizeText(rawText: string): NormalizedText {
  const unified = rawText.replace(/\r\n?/g, "\n").normalize("NFKC").replace(ZERO_WIDTH, "");
  const lines: string[] = [];
  let removedEmptyLines = 0;

  for (const sourceLine of unified.split("\n")) {
    const cleaned = sourceLine
      .replace(/\t/g, " ")
      .replace(/\u00A0/g, " ")
      .replace(/[ \u3000]+/g, " ")
      .replace(/\s*([|,;:、])\s*/g, "$1")
      .trim();
    if (cleaned.length === 0) {
      removedEmptyLines += 1;
      continue;
    }
    lines.push(cleaned);
  }

  return {
    rawText,
    text: lines.join("\n"),
    lines,
    removedEmptyLines,
  };
}

/** 供 UI 展示：把多行文本折叠为单行摘要（不改变核心数据）。 */
export function summarizeLine(line: string, maxChars = 60): string {
  if (line.length <= maxChars) return line;
  return `${line.slice(0, maxChars)}…`;
}
