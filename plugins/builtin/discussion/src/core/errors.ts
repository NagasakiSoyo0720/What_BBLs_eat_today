// 写路径失败 → 界面错误三要素（§6.7：是什么 / 为什么 / 怎么办）。
// 服务器错误体：{ code, message, fields? }；409 为并发冲突（§11.8）。

export interface WriteResultLike {
  status: number;
  body: unknown;
}

export type FailureKind =
  | "conflict"
  | "auth"
  | "forbidden"
  | "not_found"
  | "validation"
  | "server"
  | "network";

export interface WriteFailure {
  kind: FailureKind;
  status: number;
  what: string;
  why: string;
  action: string;
}

const FIELD_LABELS: Record<string, string> = {
  content: "内容",
  date: "日期",
  target_type: "目标类型",
  weekday: "星期",
  term_start_date: "学期起始日",
  applicable_weeks: "适用周",
};

function bodyOf(result: WriteResultLike): Record<string, unknown> {
  const body = result.body;
  if (body && typeof body === "object" && !Array.isArray(body)) {
    return body as Record<string, unknown>;
  }
  return {};
}

function serverMessage(body: Record<string, unknown>): string {
  const message = typeof body["message"] === "string" ? body["message"] : "";
  const code = typeof body["code"] === "string" ? body["code"] : "";
  if (message && code) return `${code}: ${message}`;
  return message || code || "服务器未给出原因";
}

function validationFields(body: Record<string, unknown>): string {
  const fields = body["fields"];
  if (!Array.isArray(fields)) return "";
  const messages: string[] = [];
  for (const f of fields) {
    if (!f || typeof f !== "object") continue;
    const row = f as Record<string, unknown>;
    const field = typeof row["field"] === "string" ? row["field"] : "";
    const message = typeof row["message"] === "string" ? row["message"] : "";
    if (message) messages.push(`${FIELD_LABELS[field] ?? field}：${message}`);
  }
  return messages.join("；");
}

/** 2xx 返回 null；其余映射为可展示的失败三要素。 */
export function classifyWriteResult(result: WriteResultLike): WriteFailure | null {
  const status = result.status;
  if (status >= 200 && status < 300) return null;
  const body = bodyOf(result);
  const detail = serverMessage(body);

  if (status === 409) {
    return {
      kind: "conflict",
      status,
      what: "提交冲突",
      why: `服务器返回 409（${detail}）。内容可能已在别处更新。`,
      action: "重新载入后再提交",
    };
  }
  if (status === 401) {
    return {
      kind: "auth",
      status,
      what: "登录已失效",
      why: detail === "" ? "会话已过期或未登录。" : detail,
      action: "重新登录",
    };
  }
  if (status === 403) {
    return {
      kind: "forbidden",
      status,
      what: "无权限执行该操作",
      why: detail,
      action: "只读查看；需要治理操作时联系课表所有者或管理员",
    };
  }
  if (status === 404) {
    return {
      kind: "not_found",
      status,
      what: "内容不存在或已删除",
      why: detail,
      action: "刷新后重试",
    };
  }
  if (status === 400) {
    const fields = validationFields(body);
    return {
      kind: "validation",
      status,
      what: "内容不符合要求",
      why: fields || detail,
      action: "按提示修改后重试",
    };
  }
  if (status >= 500) {
    return {
      kind: "server",
      status,
      what: "服务器处理失败",
      why: detail,
      action: "稍后重试；反复失败时联系管理员",
    };
  }
  return {
    kind: "server",
    status,
    what: "操作未完成",
    why: detail,
    action: "刷新后重试",
  };
}

/** 宿主桥抛错（未登录 / 网络 / 主机不可用）→ 失败三要素。 */
export function classifyThrownError(error: unknown): WriteFailure {
  const message = error instanceof Error ? error.message : String(error);
  return {
    kind: "network",
    status: 0,
    what: "无法连接主机或服务器",
    why: message,
    action: "检查登录状态与连接后重试",
  };
}
