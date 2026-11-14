// 教务页面元信息提取（pure core）。
//
// 为什么单独一层：抓取层搬运的是「课表表格 + 整页可见文本 + 标题块」，
// 而学期、学号、班级在正方模板里常放在表格首行的 `<h6>`，在强智/URP 里
// 又常放在表格外的页头。只靠 grid 解析必然丢——页面上看得见，草稿里没有。
//
// 边界（§3.3 / §6.3 / §8.5）：
// - 只做「文本 → 字段」，不联网、不碰 DOM、不读文件，可在 node 里直测。
// - 返回值只用于界面预填与提示；学号/姓名不写入草稿、不进入发布数据（§5.1 白名单）。
// - 找不到就返回空串，不做推测、不补全（§0.3）。

export interface EduPageSnapshot {
  /** 整页可见文本（抓取层已截断）。 */
  text?: string;
  /** 标题类短文本与表单当前选中项，优先于整页正文参与匹配。 */
  heads?: readonly string[];
  /** 表单当前选中项（name/id/text），用于拆学年与学期序号。 */
  form?: readonly { name?: string; id?: string; text?: string }[];
}

export interface EduPageMeta {
  /** 页面明示的学期原文，如「2026-2027学年第1学期」；没找到为空串。 */
  termName: string;
  /** 命中的原句（截断），供界面说明「这个学期是从哪句话读出来的」。 */
  termEvidence: string;
  /** 学年下拉当前值，如 2026-2027；没找到为空串。 */
  academicYear: string;
  /** 学期序号下拉当前值，如 1；没找到为空串。 */
  termNo: string;
  studentName: string;
  studentId: string;
  className: string;
}

export const EMPTY_PAGE_META: EduPageMeta = {
  termName: "",
  termEvidence: "",
  academicYear: "",
  termNo: "",
  studentName: "",
  studentId: "",
  className: "",
};

/**
 * 学期写法（按优先级）：
 * 1. `2026-2027学年第1学期` / `2026—2027学年第一学期`
 * 2. `2026-2027学年 1学期`
 * 3. `2026-2027-1`（正方 URL/下拉框常见）
 * 4. `2026学年第一学期`（缺后一年，仍比没有强）
 */
const TERM_PATTERNS: readonly RegExp[] = [
  /(20\d{2}\s*[-—–－~～至]\s*20\d{2}\s*学年\s*第?\s*[一二三四五六七八九十1-9]\s*学期)/,
  /(20\d{2}\s*[-—–－~～至]\s*20\d{2}\s*学年\s*[12]\s*学期)/,
  /(20\d{2}\s*[-—–－]\s*20\d{2}\s*[-—–－]\s*[12](?:\s*学期)?)/,
  /(20\d{2}\s*学年\s*第?\s*[一二三四五六七八九十1-9]\s*学期)/,
];

const STUDENT_ID = /(?:学号|学生编号)\s*[:：]\s*([A-Za-z0-9]{4,24})/;
const STUDENT_NAME = /(?:姓名|学生姓名)\s*[:：]\s*([\u4e00-\u9fa5·]{2,12})/;
const NAME_FROM_TITLE = /([\u4e00-\u9fa5·]{2,8})的课表/;
const CLASS_NAME = /(?:班级|行政班)\s*[:：]\s*([^\s，,；;|]{2,40})/;

function normalize(value: string): string {
  return value.replace(/\u00a0/g, " ").replace(/[\t ]+/g, " ").trim();
}

function linesOf(snapshot: EduPageSnapshot): string[] {
  const heads = (snapshot.heads ?? []).map((line) => normalize(line)).filter((line) => line !== "");
  const body = normalize(snapshot.text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return [...heads, ...body];
}

function firstMatch(lines: readonly string[], pattern: RegExp): { value: string; evidence: string } {
  for (const line of lines) {
    const hit = pattern.exec(line);
    if (hit && typeof hit[1] === "string" && hit[1].trim() !== "") {
      return { value: normalize(hit[1]), evidence: line.slice(0, 120) };
    }
  }
  return { value: "", evidence: "" };
}

function findTerm(lines: readonly string[]): { termName: string; termEvidence: string } {
  for (const pattern of TERM_PATTERNS) {
    const hit = firstMatch(lines, pattern);
    if (hit.value !== "") return { termName: hit.value, termEvidence: hit.evidence };
  }
  return { termName: "", termEvidence: "" };
}

function formValue(
  form: EduPageSnapshot["form"],
  names: readonly string[],
  pattern: RegExp,
): string {
  for (const item of form ?? []) {
    const name = (item.name ?? "").trim();
    if (!names.includes(name)) continue;
    const value = normalize(item.text ?? "");
    if (value !== "" && pattern.test(value)) return value;
  }
  return "";
}

/**
 * 从抓取快照里读页面元信息。
 *
 * `heads` 先于正文：标题块和下拉框当前选中项才代表「这一页正在看哪个学期」，
 * 整页正文里可能还挂着历史学期选项。
 */
export function parseEduPageMeta(snapshot: EduPageSnapshot): EduPageMeta {
  const lines = linesOf(snapshot);
  if (lines.length === 0) return { ...EMPTY_PAGE_META };

  const term = findTerm(lines);
  const studentId = firstMatch(lines, STUDENT_ID);
  const className = firstMatch(lines, CLASS_NAME);
  // 学年/学期序号只认表单 name，避免把分页 select（currentPage=15）当学期。
  const academicYear = formValue(snapshot.form, ["xnm", "xn", "academicYear"], /^20\d{2}\s*[-—–－]\s*20\d{2}$/);
  const termNo = formValue(snapshot.form, ["xqm", "xq", "term"], /^[1-3]$/);

  let studentName = firstMatch(lines, STUDENT_NAME).value;
  if (studentName === "") studentName = firstMatch(lines, NAME_FROM_TITLE).value;

  return {
    termName: term.termName,
    termEvidence: term.termEvidence,
    academicYear,
    termNo,
    studentName,
    studentId: studentId.value,
    className: className.value,
  };
}
