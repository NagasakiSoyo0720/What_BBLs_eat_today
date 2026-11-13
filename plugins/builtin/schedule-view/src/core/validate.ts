// 节次时间配置校验 pure core（镜像 core/src/time.rs validate_time_config，§6.2）。
// 收集式：返回全部错误，非首错即停。无 DOM/宿主依赖。

import { parseIsoDate } from "./dates";
import { parseHhmm, resolveEntryInterval } from "./time";
import type {
  EntryInput,
  TimeSlotInput,
  ValidationError,
  ValidationErrorCode,
} from "./types";

function err(field: string, code: ValidationErrorCode, message: string): ValidationError {
  return { field, code, message };
}

interface DaySlot {
  label: string;
  slotNo: number;
  start: number | null;
  end: number | null;
}

function validateDaySlotNumbers(weekday: number, day: DaySlot[], errors: ValidationError[]): void {
  const seen: number[] = [];
  for (const slot of day) {
    if (seen.includes(slot.slotNo)) {
      errors.push(
        err(
          "slot_no",
          "CONSTRAINT_VIOLATION",
          `周${weekday} 节次序号 ${slot.slotNo} 重复（${slot.label}）`,
        ),
      );
    } else {
      seen.push(slot.slotNo);
    }
  }
  seen.sort((a, b) => a - b);
  let expected = 1;
  for (const no of seen) {
    if (no !== expected) {
      errors.push(
        err(
          "slot_no",
          "CONSTRAINT_VIOLATION",
          `周${weekday} 节次序号须从 1 连续递增：期望 ${expected}，实际 ${no}`,
        ),
      );
      return;
    }
    expected += 1;
  }
}

function validateDayLabels(weekday: number, day: DaySlot[], errors: ValidationError[]): void {
  const seen: string[] = [];
  for (const slot of day) {
    if (seen.includes(slot.label)) {
      errors.push(
        err(
          "label",
          "CONSTRAINT_VIOLATION",
          `周${weekday} 显示名「${slot.label}」重复（序号 ${slot.slotNo}）`,
        ),
      );
    } else {
      seen.push(slot.label);
    }
  }
}

function validateDayNoOverlap(weekday: number, day: DaySlot[], errors: ValidationError[]): void {
  const intervals: Array<[number, number, string]> = [];
  for (const slot of day) {
    if (slot.start !== null && slot.end !== null && slot.end > slot.start) {
      intervals.push([slot.start, slot.end, slot.label]);
    }
  }
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
  let anchor: { end: number; label: string } | null = null;
  for (const [start, end, label] of intervals) {
    if (anchor && start < anchor.end) {
      errors.push(
        err(
          "start_time",
          "CONSTRAINT_VIOLATION",
          `周${weekday}「${label}」从第 ${start} 分钟开始，与前节「${anchor.label}」重叠（前节至第 ${anchor.end} 分钟）；首尾相接允许`,
        ),
      );
    }
    if (!anchor || end > anchor.end) anchor = { end, label };
  }
}

/**
 * 校验节次时间配置，返回全部错误（§6.2 规则）：
 * 1. 不能为空；至少一天（weekday 1..=7）有节次；
 * 2. weekday 必须在 1..=7；
 * 3. 每节 end_time > start_time，不跨日；
 * 4. 时间必须是零填充 HH:mm；
 * 5. 同日 slot_no 从 1 连续、不重复；
 * 6. 同日 label 不重复；
 * 7. 同日任意两节不重叠，首尾相接允许（08:45 结束 / 08:45 开始不报错）。
 */
export function validateTimeConfig(slots: readonly TimeSlotInput[]): ValidationError[] {
  const errors: ValidationError[] = [];
  if (slots.length === 0) {
    errors.push(
      err("$record", "CONSTRAINT_VIOLATION", "节次时间配置至少需要一个有效节次"),
    );
    return errors;
  }

  const days = new Map<number, DaySlot[]>();
  for (const slot of slots) {
    if (!Number.isInteger(slot.weekday) || slot.weekday < 1 || slot.weekday > 7) {
      errors.push(
        err(
          "weekday",
          "OUT_OF_RANGE",
          `weekday 必须在 1..=7，实际 ${slot.weekday}（节次「${slot.label}」）`,
        ),
      );
    }
    const start = parseHhmm(slot.start_time);
    const end = parseHhmm(slot.end_time);
    if (start === null) {
      errors.push(
        err(
          "start_time",
          "INVALID_FORMAT",
          `开始时间必须是零填充 HH:mm，实际「${slot.start_time}」（周${slot.weekday} 第 ${slot.slot_no} 节）`,
        ),
      );
    }
    if (end === null) {
      errors.push(
        err(
          "end_time",
          "INVALID_FORMAT",
          `结束时间必须是零填充 HH:mm，实际「${slot.end_time}」（周${slot.weekday} 第 ${slot.slot_no} 节）`,
        ),
      );
    }
    if (start !== null && end !== null && end <= start) {
      errors.push(
        err(
          "end_time",
          "CONSTRAINT_VIOLATION",
          `结束时间「${slot.end_time}」必须晚于开始时间「${slot.start_time}」（周${slot.weekday} 第 ${slot.slot_no} 节，不跨日）`,
        ),
      );
    }
    const list = days.get(slot.weekday) ?? [];
    list.push({ label: slot.label, slotNo: slot.slot_no, start, end });
    days.set(slot.weekday, list);
  }

  const hasValidDay = [...days.keys()].some((w) => w >= 1 && w <= 7);
  if (!hasValidDay) {
    errors.push(
      err("$record", "CONSTRAINT_VIOLATION", "至少需要一天（周一至周日）配置有效节次"),
    );
  }

  const weekdays = [...days.keys()].sort((a, b) => a - b);
  for (const weekday of weekdays) {
    const day = days.get(weekday);
    if (!day) continue;
    validateDaySlotNumbers(weekday, day, errors);
    validateDayLabels(weekday, day, errors);
    validateDayNoOverlap(weekday, day, errors);
  }
  return errors;
}

export function hasErrors(errors: readonly ValidationError[]): boolean {
  return errors.length > 0;
}

function fieldError(
  field: string,
  code: ValidationErrorCode,
  message: string,
): ValidationError {
  return { field, code, message };
}

/**
 * 条目输入校验（镜像服务器 parse_entry_input + check_entry_semantics）：
 * 必填字段、课程名非空、节次在时间配置中完整存在、教学周落在 1..=totalWeeks。
 * 额外拒绝 end_slot_no < start_slot_no（客户端兜底，避免负时长）。
 */
export function validateEntryInput(
  input: EntryInput,
  totalWeeks: number,
  slots: readonly TimeSlotInput[],
): ValidationError[] {
  const errors: ValidationError[] = [];
  if (!Number.isInteger(input.weekday) || input.weekday < 1 || input.weekday > 7) {
    errors.push(fieldError("weekday", "OUT_OF_RANGE", "weekday 必须在 1..=7"));
  }
  if (!Number.isInteger(input.start_slot_no) || input.start_slot_no < 1) {
    errors.push(fieldError("start_slot_no", "OUT_OF_RANGE", "起始节次必须是 >=1 的整数"));
  }
  if (!Number.isInteger(input.end_slot_no) || input.end_slot_no < 1) {
    errors.push(fieldError("end_slot_no", "OUT_OF_RANGE", "结束节次必须是 >=1 的整数"));
  }
  if (!input.course_name || input.course_name.trim() === "") {
    errors.push(fieldError("course_name", "OUT_OF_RANGE", "课程名不能为空"));
  }
  if (input.start_slot_no > input.end_slot_no) {
    errors.push(fieldError("end_slot_no", "CONSTRAINT_VIOLATION", "结束节次不能早于起始节次"));
  }
  const probe = {
    weekday: input.weekday,
    start_slot_no: input.start_slot_no,
    end_slot_no: input.end_slot_no,
  };
  if (resolveEntryInterval(probe, slots as TimeSlotInput[]) === null) {
    errors.push(
      fieldError(
        "$record",
        "CONSTRAINT_VIOLATION",
        `周${input.weekday} 第 ${input.start_slot_no}–${input.end_slot_no} 节未在节次时间配置中完整定义`,
      ),
    );
  }
  if (!Array.isArray(input.weeks)) {
    errors.push(fieldError("weeks", "TYPE_ERROR", "weeks 必须是整数数组"));
  } else {
    for (const w of input.weeks) {
      if (!Number.isInteger(w) || w < 1 || w > totalWeeks) {
        errors.push(
          fieldError("weeks", "OUT_OF_RANGE", `教学周 ${w} 超出范围 1..=${totalWeeks}`),
        );
      }
    }
  }
  return errors;
}

export interface ScheduleDraftInput {
  term_name: string;
  term_start_date: string;
  term_end_date: string;
  total_weeks: number;
  time_config_id: string;
}

/** 新建课表草稿输入校验（镜像服务器 create_schedule 字段校验）。 */
export function validateScheduleDraftInput(input: ScheduleDraftInput): ValidationError[] {
  const errors: ValidationError[] = [];
  if (!input.term_name || input.term_name.trim() === "") {
    errors.push(fieldError("term_name", "MISSING_FIELD", "学期名称不能为空"));
  }
  const start = parseIsoDate(input.term_start_date);
  const end = parseIsoDate(input.term_end_date);
  if (!start) {
    errors.push(fieldError("term_start_date", "INVALID_FORMAT", "学期开始日必须是 YYYY-MM-DD"));
  }
  if (!end) {
    errors.push(fieldError("term_end_date", "INVALID_FORMAT", "学期结束日必须是 YYYY-MM-DD"));
  }
  if (start && end && input.term_end_date < input.term_start_date) {
    errors.push(
      fieldError("term_end_date", "CONSTRAINT_VIOLATION", "学期结束日不能早于开始日"),
    );
  }
  if (!Number.isInteger(input.total_weeks) || input.total_weeks < 1) {
    errors.push(fieldError("total_weeks", "OUT_OF_RANGE", "教学周总数必须是 >=1 的整数"));
  }
  if (!input.time_config_id) {
    errors.push(fieldError("time_config_id", "MISSING_FIELD", "必须选择一个节次时间配置"));
  }
  return errors;
}

/** 校验错误转纯文本（四态错误面板的 why）；最多列出前 5 条。 */
export function summarizeValidationErrors(errors: readonly ValidationError[]): string {
  if (errors.length === 0) return "";
  const shown = errors.slice(0, 5).map((e) => e.message);
  if (errors.length > 5) shown.push(`另有 ${errors.length - 5} 条错误`);
  return shown.join("；");
}
