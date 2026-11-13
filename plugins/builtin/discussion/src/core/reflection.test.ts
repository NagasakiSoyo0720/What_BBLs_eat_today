import { describe, expect, it } from "vitest";
import {
  compareSnapshots,
  countChars,
  formatEntryLabel,
  isReflectionAlive,
  MESSAGE_CONTENT_MAX,
  pickLatestOwnerReflection,
  pickOwnerReflection,
  REFLECTION_CONTENT_MAX,
  reflectionStatusBadge,
  validateMessageDraft,
  validateReflectionDraft,
} from "./reflection";
import type { EntryRow, ReflectionRow } from "./types";

function reflection(partial: Partial<ReflectionRow> & { id: string }): ReflectionRow {
  return {
    author_id: "owner",
    logical_entry_id: "e1",
    entry_date: "2026-11-18",
    link_status: "active",
    content: "感想",
    created_at: "2026-11-18T01:00:00Z",
    updated_at: "2026-11-18T01:00:00Z",
    ...partial,
  };
}

const entry: EntryRow = {
  id: "rev2",
  logical_entry_id: "e1",
  schedule_id: "s1",
  weekday: 3,
  start_slot_no: 1,
  end_slot_no: 2,
  course_name: "高等数学",
  teacher: "李老师",
  location: "A101",
};

describe("草稿校验 1~2000 / 1~500", () => {
  it("边界值", () => {
    expect(validateReflectionDraft("a").ok).toBe(true);
    expect(validateReflectionDraft("a".repeat(REFLECTION_CONTENT_MAX)).ok).toBe(true);
    expect(validateReflectionDraft("a".repeat(REFLECTION_CONTENT_MAX + 1)).ok).toBe(false);
    expect(validateReflectionDraft("").ok).toBe(false);
    expect(validateMessageDraft("b".repeat(MESSAGE_CONTENT_MAX)).ok).toBe(true);
    expect(validateMessageDraft("b".repeat(MESSAGE_CONTENT_MAX + 1)).ok).toBe(false);
  });

  it("按 Unicode 码点计数（与服务器一致）", () => {
    expect(countChars("😀😀")).toBe(2);
    expect(validateMessageDraft("😀".repeat(MESSAGE_CONTENT_MAX)).ok).toBe(true);
    expect(validateMessageDraft("😀".repeat(MESSAGE_CONTENT_MAX + 1)).ok).toBe(false);
  });

  it("保留换行与纯文本内容，不做转义或裁剪", () => {
    const text = "第一行\n第二行 <b>不是标签</b>";
    expect(validateReflectionDraft(text).ok).toBe(true);
  });

  it("空内容给出可展示提示", () => {
    expect(validateReflectionDraft("").message).toContain("不能为空");
    expect(validateMessageDraft("x".repeat(MESSAGE_CONTENT_MAX + 1)).message).toContain("最多 500 字");
  });
});

describe("来源状态徽章", () => {
  it("ACTIVE / SOURCE_CHANGED / DETACHED 映射", () => {
    expect(reflectionStatusBadge("active")).toMatchObject({ label: "当前有效", tone: "success", action: null });
    expect(reflectionStatusBadge("source_changed")).toMatchObject({
      label: "来源已变更",
      tone: "warning",
      action: "重新关联",
    });
    expect(reflectionStatusBadge("detached")).toMatchObject({
      label: "已脱离",
      tone: "danger",
      action: "重新关联",
    });
  });
});

describe("快照对比", () => {
  it("逐字段列出创建时与当前修订差异", () => {
    const snapshot = JSON.stringify({ ...entry, teacher: "王老师", start_slot_no: 3 });
    const result = compareSnapshots(snapshot, entry);
    expect(result.available).toBe(true);
    expect(result.currentMissing).toBe(false);
    expect(result.changes.map((c) => c.field).sort()).toEqual(["start_slot_no", "teacher"]);
    const teacher = result.changes.find((c) => c.field === "teacher");
    expect(teacher).toMatchObject({ label: "教师", before: "王老师", after: "李老师" });
  });

  it("无差异返回空列表", () => {
    const result = compareSnapshots(JSON.stringify(entry), entry);
    expect(result.changes).toHaveLength(0);
  });

  it("当前修订缺失时 currentMissing=true", () => {
    const result = compareSnapshots(JSON.stringify(entry), null);
    expect(result.available).toBe(true);
    expect(result.currentMissing).toBe(true);
    expect(result.changes).toHaveLength(0);
  });

  it("快照不可解析时 available=false，不抛错", () => {
    const result = compareSnapshots("not-json", entry);
    expect(result.available).toBe(false);
  });
});

describe("唯一感想选取", () => {
  it("只取所有者未删除感想；软删除不参与唯一性", () => {
    const rows = [
      reflection({ id: "r1", deleted_at: "2026-11-18T03:00:00Z" }),
      reflection({ id: "r2", updated_at: "2026-11-18T04:00:00Z" }),
      reflection({ id: "r3", author_id: "other" }),
    ];
    expect(pickOwnerReflection(rows, "owner")?.id).toBe("r2");
  });

  it("多条未删除异常数据取 updated_at 最新，其次 id 最大", () => {
    const rows = [
      reflection({ id: "b", updated_at: "2026-11-18T04:00:00Z" }),
      reflection({ id: "a", updated_at: "2026-11-18T04:00:00Z" }),
    ];
    expect(pickOwnerReflection(rows, "owner")?.id).toBe("b");
  });

  it("最近一条含删除，用于判定“原感想已删除”", () => {
    const rows = [reflection({ id: "dead", deleted_at: "2026-11-18T03:00:00Z" })];
    expect(pickLatestOwnerReflection(rows, "owner")?.id).toBe("dead");
    expect(isReflectionAlive(rows[0])).toBe(false);
  });
});

describe("条目展示", () => {
  it("格式化星期与节次", () => {
    expect(formatEntryLabel(entry)).toBe("周三 第1-2节 · 高等数学");
    expect(formatEntryLabel({ ...entry, start_slot_no: 3, end_slot_no: 3 })).toBe(
      "周三 第3节 · 高等数学",
    );
    expect(formatEntryLabel(null)).toBe("—");
  });
});
