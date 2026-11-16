// 教务系统导入通道（pure core，§3.3 / §6.3）。
//
// 定位：与 PDF 通道、粘贴通道同权的第三条来源，产出仍是 `FieldRow[]`，
// 下一步同样进 createDraft → 质量检测 → 发布，不改内核、不改端点、不新增共享数据类型。
//
// 边界（ADR-2 / ADR-5 / §4.5 / §4.6）：
// - 本模块不联网、不持有凭据、不读文件；只做「纯文本 → 结构化行」的换算。
// - 教务系统的登录与取数由用户自己的 Agent（或用户本人）在浏览器里完成，
//   程序只负责给出一段可复制的操作说明，以及解析用户主动粘回来的表格文本。
// - 原 PDF / 原网页不出本机；凭据不进本程序、不进日志、不落盘。
//
// 学校无关：入口与菜单文字全部由用户填写，存在插件私有命名空间（§8.5）。
// 程序不预置任何具体学校的地址——换个学校、换套教务系统都不用改代码。

import { gridFromDelimited, rowsFromGrid, type GridResult } from "./grid";
import type { PasteIssue } from "./paste";

/** 教务系统常见的课表入口菜单文字。仅作默认值，用户可改。 */
export const DEFAULT_MENU_PATH = "信息查询 → 我的课表（或 推荐课表打印）";

export interface EduProfile {
  /** 学校名，仅用于说明文本抬头；可留空。 */
  school: string;
  /** 教务系统登录页地址；留空时说明文本退化为通用步骤。 */
  loginUrl: string;
  /** 课表入口的菜单文字。 */
  menuPath: string;
}

export const EMPTY_PROFILE: EduProfile = {
  school: "",
  loginUrl: "",
  menuPath: DEFAULT_MENU_PATH,
};

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}

/** 从插件私有存储读回的值可能是任意 JSON，一律防御式归一。 */
export function normalizeEduProfile(raw: unknown): EduProfile {
  const rec =
    raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  return {
    school: text(rec["school"]),
    loginUrl: text(rec["loginUrl"]),
    menuPath: text(rec["menuPath"], DEFAULT_MENU_PATH),
  };
}

export interface EduBriefInput {
  profile: EduProfile;
  termName: string;
  totalWeeks: number;
}

/**
 * 生成「AI 代为操作 / 本人照做」的说明文本。
 *
 * 为什么不内建自动化：客户端一旦代持教务账密并发起登录，就把第三方站点的凭据与
 * 反爬风险搬进了本程序（与 ADR-10 的诚实威胁模型冲突）；而且各校教务系统
 * （正方 jwglxt / 强智 / URP …）登录方式与动态校验各不相同，写死一套必然很快失效。
 * 把取数交给用户自己的 Agent / 本人，程序只消费结果，责任与凭据边界都清楚。
 */
export function buildEduAgentBrief(input: EduBriefInput): string {
  const { profile, termName, totalWeeks } = input;
  const term = termName.trim() === "" ? "（当前学期）" : termName.trim();
  const weeks = totalWeeks > 0 ? String(totalWeeks) : "（学期总周数）";
  const school = profile.school.trim();
  const menu = profile.menuPath.trim() || DEFAULT_MENU_PATH;
  const loginUrl = profile.loginUrl.trim();

  const lines = [
    `课表导入 · 教务系统取数说明${school === "" ? "" : `（${school}）`}`,
    "",
    `目标学期：${term}；教学总周数：${weeks}`,
  ];

  if (loginUrl !== "") {
    lines.push(`登录入口：${loginUrl}`);
    lines.push(`取数路径：登录后 ${menu}`);
  } else {
    lines.push("登录入口：你所在学校教务系统的登录页（浏览器地址栏里那个 URL）");
    lines.push(`取数路径：登录后 ${menu}`);
    lines.push(
      "提示：本程序不预置任何学校的地址。把入口填进「教务入口」再复制，说明里会带上具体地址。",
    );
  }

  lines.push(
    "",
    "导出方式（任选其一，本机导入器都能读）：",
    "· 教务页面「导出 / 下载」为 Excel（.xlsx）或 CSV；",
    "· 教务页面整表复制，粘到本程序「粘贴从教务复制的文本」；",
    "· 打印成 PDF 再上传（最后手段，仅在前两者不可用时使用）。",
    "",
    "字段约定：",
    "· weekday：1=周一 … 7=周日，整数",
    "· start_slot / end_slot：节次序号，正整数；连排课给区间",
    `· weeks：教学周的整数数组，必须逐个展开（单双周也不要写「1-16单」这种字符串），范围 1..${weeks}`,
    "· teacher / location：没有就留空",
    "",
    "若整理成 JSON（可选），形状如下：",
    "[",
    '  {"weekday":1,"start_slot":1,"end_slot":2,"course_name":"高等数学A(上)",',
    '   "teacher":"邓镇国","location":"6B-302","weeks":[3,4,5,6,7,8]}',
    "]",
    "",
    "约束（请一并遵守）：",
    "1. 不要把你的教务账号密码提供给本程序，也不要写进任何文件；",
    "2. 原始 PDF / 网页不要上传到任何第三方服务，导出文件留在本机；",
    "3. 只整理教务系统里真实存在的课程，不要补全、不要推测未显示的字段；",
    "4. 看不清或缺失的字段留空，宁缺勿造。",
  );
  return lines.join("\n");
}

export type EduGridResult = GridResult;

/**
 * 解析「行=节次、列=星期」的矩形课表文本（教务网页 / Excel 复制出来的形态）。
 * 分隔符自动嗅探（制表符 / 逗号 / 分号 / 全角空格 / 连续半角空格）。
 */
export function parseEduGridText(text: string, totalWeeks = 0): EduGridResult {
  return rowsFromGrid(gridFromDelimited(text), totalWeeks);
}

export type { PasteIssue };
