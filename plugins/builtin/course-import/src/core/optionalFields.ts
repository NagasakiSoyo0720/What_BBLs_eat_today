// 可选字段清单（按用户 2026-11-15 的勾选结果）。
//
// 规则：所有字段都是可选项；抓得到就填，不想上传/显示可以清空值或关掉开关，
// 字段框始终保留。`defaultEnabled=false` 是用户明确没勾的项。
//
// 不在这里的字段：CSRF/session key、分页控件、实验记录表、Bootstrap 行为属性、
// 导航按钮——这些不是课表信息，抓取层不采集。

export type FieldScope = "term" | "course" | "reserved";

export interface OptionalFieldDef {
  key: string;
  label: string;
  scope: FieldScope;
  defaultEnabled: boolean;
  /** true = 只在本机显示/保存，不随课表发布。 */
  localOnly?: boolean;
}

export const OPTIONAL_FIELDS: readonly OptionalFieldDef[] = [
  // 学期与归属（页面顶部/标题行）
  { key: "academic_year", label: "学年", scope: "term", defaultEnabled: true, localOnly: true },
  { key: "term_no", label: "学期序号", scope: "term", defaultEnabled: true, localOnly: true },
  { key: "term_name", label: "学期名称", scope: "term", defaultEnabled: true },
  { key: "term_start_date", label: "学期起始日", scope: "term", defaultEnabled: true },
  { key: "term_end_date", label: "学期结束日", scope: "term", defaultEnabled: true },
  { key: "total_weeks", label: "教学总周数", scope: "term", defaultEnabled: true },
  { key: "time_config_id", label: "作息配置", scope: "term", defaultEnabled: true, localOnly: true },
  { key: "student_name", label: "学生姓名", scope: "term", defaultEnabled: true, localOnly: true },
  { key: "student_id", label: "学号", scope: "term", defaultEnabled: true, localOnly: true },
  { key: "class_name", label: "班级", scope: "term", defaultEnabled: true, localOnly: true },
  { key: "college", label: "学院", scope: "term", defaultEnabled: true, localOnly: true },
  { key: "major", label: "专业", scope: "term", defaultEnabled: true, localOnly: true },

  // 课程条目
  { key: "teaching_class_name", label: "教学班名称", scope: "course", defaultEnabled: true },
  { key: "teaching_class_id", label: "教学班号", scope: "course", defaultEnabled: true },
  { key: "teaching_class_composition", label: "教学班组成", scope: "course", defaultEnabled: true },
  { key: "course_mark", label: "课程标记", scope: "course", defaultEnabled: true },
  { key: "assessment", label: "考核方式", scope: "course", defaultEnabled: true },
  { key: "credits", label: "学分", scope: "course", defaultEnabled: true },
  { key: "total_hours", label: "总学时", scope: "course", defaultEnabled: true },
  { key: "weekly_hours", label: "周学时", scope: "course", defaultEnabled: true },
  { key: "hour_composition", label: "学时组成", scope: "course", defaultEnabled: true },
  { key: "selection_note", label: "选课备注", scope: "course", defaultEnabled: true },
  { key: "qq_group", label: "QQ群号", scope: "course", defaultEnabled: false },
  { key: "course_type", label: "课程类型", scope: "course", defaultEnabled: true },
  { key: "adjust_flag", label: "调课标记", scope: "course", defaultEnabled: true },
  { key: "selection_status", label: "选课状态", scope: "course", defaultEnabled: true },
  { key: "campus", label: "校区", scope: "course", defaultEnabled: true },
  { key: "weeks_spec", label: "周次原文", scope: "course", defaultEnabled: false },
  { key: "raw_text", label: "原始文本", scope: "course", defaultEnabled: false, localOnly: true },
  { key: "source_view", label: "来源视图", scope: "course", defaultEnabled: false, localOnly: true },

  // 本页没有、领域预留（勾了 = 保留空框）
  { key: "course_code", label: "课程号", scope: "reserved", defaultEnabled: true },
  { key: "college_dept", label: "开课院系", scope: "reserved", defaultEnabled: true },
  { key: "course_nature", label: "课程性质", scope: "reserved", defaultEnabled: true },
  { key: "teacher_title", label: "教师职称", scope: "reserved", defaultEnabled: true },
  { key: "term_calendar", label: "校历 / 周起始日", scope: "reserved", defaultEnabled: true },
  { key: "print_time", label: "打印时间", scope: "reserved", defaultEnabled: true },
];

export const DEFAULT_FIELD_ENABLED: Record<string, boolean> = Object.fromEntries(
  OPTIONAL_FIELDS.map((field) => [field.key, field.defaultEnabled]),
);

export function fieldsFor(scope: FieldScope): readonly OptionalFieldDef[] {
  return OPTIONAL_FIELDS.filter((field) => field.scope === scope);
}

/** 只保留「开关打开且值非空」的字段；空串代表用户清空了值，不上传。 */
export function serializeExtras(
  extras: Record<string, string> | undefined,
  enabled: Record<string, boolean> = DEFAULT_FIELD_ENABLED,
): string | null {
  if (!extras) return null;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(extras)) {
    if (enabled[key] === false) continue;
    const trimmed = value.trim();
    if (trimmed === "") continue;
    out[key] = trimmed.slice(0, 500);
  }
  if (Object.keys(out).length === 0) return null;
  const json = JSON.stringify(out);
  return json.length <= 8192 ? json : null;
}
