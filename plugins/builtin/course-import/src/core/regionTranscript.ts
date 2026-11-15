// PDF 页/区域人工转录 → 作息草稿（pure core，SPEC-3.2 §6.3 / U2.3）。
//
// 边界：
// - 不做 OCR：图片型 PDF 不承诺识别；只有用户看得见的文本（文本层或人工转录）才进入这里；
// - 选区预览与截图由壳层在本机完成，本模块只接收坐标元数据与文本行；
// - 识别不出时返回 `draft: null` + 作息问题，**绝不编造钟点**。

import type { ImportIssue, SourceEvidence, TimeConfigDraft } from "./importDraft";
import type { TimeSlotLike } from "./types";

export interface RegionSelection {
  pageNo: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TimeConfigParseResult {
  draft: TimeConfigDraft | null;
  issues: ImportIssue[];
}

const HHMM = /([01]\d|2[0-3]):([0-5]\d)/g;

/**
 * 解析「第 N 节 08:00 08:45」这类行（文本层与人工转录共用）。
 * `weekday` 是选中的星期列，由调用方显式给出（1..7）。
 */
export function parseTimeConfigLines(
  name: string,
  lines: readonly string[],
  weekday: number,
  sourceKind: "text" | "region" = "region",
): TimeConfigParseResult {
  if (weekday < 1 || weekday > 7) {
    return {
      draft: null,
      issues: [
        {
          kind: "timeConfig",
          code: "TIME_CONFIG_BAD_WEEKDAY",
          message: `星期必须为 1..7，实际 ${weekday}`,
          reviewOnly: false,
        },
      ],
    };
  }

  const slots: TimeSlotLike[] = [];
  let unparsed = 0;
  const seen = new Set<number>();

  for (const raw of lines) {
    const text = raw.trim();
    if (!text) continue;
    const times = [...text.matchAll(HHMM)].map((m) => m[0]);
    const slotMatch = text.match(/(?:第\s*)?(\d{1,2})\s*节/);
    if (times.length < 2 || !slotMatch) {
      unparsed += 1;
      continue;
    }
    const slotNo = Number(slotMatch[1]);
    if (!Number.isInteger(slotNo) || slotNo < 1 || slotNo > 30 || seen.has(slotNo)) {
      unparsed += 1;
      continue;
    }
    seen.add(slotNo);
    slots.push({
      weekday,
      slot_no: slotNo,
      label: `第${slotNo}节`,
      start_time: times[0],
      end_time: times[1],
    });
  }

  if (slots.length === 0) {
    return {
      draft: null,
      issues: [
        {
          kind: "timeConfig",
          code: "TIME_CONFIG_UNREADABLE",
          message: `${sourceKind === "region" ? "选区内" : "文本层里"}没有可识别的「第 N 节 + 起止钟点」行，请手工录入。`,
          reviewOnly: true,
        },
      ],
    };
  }

  slots.sort((a, b) => a.slot_no - b.slot_no);
  const issues: ImportIssue[] = [];
  if (unparsed > 0) {
    issues.push({
      kind: "timeConfig",
      code: "TIME_CONFIG_PARTIAL",
      message: `有 ${unparsed} 行未能识别，已跳过；请复核后再保存。`,
      reviewOnly: true,
    });
  }
  return { draft: { name, slots }, issues };
}

/** 区域证据：只记录页码与坐标，截图/预览留在本机，不上传。 */
export function regionEvidence(selection: RegionSelection): SourceEvidence {
  return {
    kind: "region",
    ref: `page ${selection.pageNo} @ ${Math.round(selection.x)},${Math.round(selection.y)} ${Math.round(selection.width)}x${Math.round(selection.height)}`,
    excerpt: "本机预览与截图，未上传",
    localOnly: true,
  };
}
