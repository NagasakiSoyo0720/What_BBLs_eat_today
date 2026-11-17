// 写通道返回的统一错误结构（§7.7：code/message/fields?/requestId）。
// pure core：只解析数据，不渲染、不访问主机。

export interface WriteResultLike {
  status: number;
  body: unknown;
}

export interface FieldIssue {
  field: string;
  message: string;
}

export interface ApiOutcome {
  ok: boolean;
  status: number;
  code: string;
  message: string;
  fields: FieldIssue[];
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
}

export function parseWriteResult(result: WriteResultLike | null | undefined): ApiOutcome {
  const status = result && typeof result.status === "number" ? result.status : 0;
  const body = asRecord(result?.body);
  const code = body && typeof body.code === "string" ? body.code : "";
  const message = body && typeof body.message === "string" ? body.message : "";
  const fields: FieldIssue[] = [];
  if (body && Array.isArray(body.fields)) {
    for (const f of body.fields) {
      const rec = asRecord(f);
      if (rec && typeof rec.field === "string" && typeof rec.message === "string") {
        fields.push({ field: rec.field, message: rec.message });
      }
    }
  }
  const ok = status >= 200 && status < 300;
  return {
    ok,
    status,
    code: ok ? code : code || "HTTP_ERROR",
    message: message || (ok ? "" : `服务器返回 ${status}`),
    fields,
  };
}

/** 把服务器错误码翻译为用户可读的「原因」文案。 */
export function explainCode(code: string): string {
  switch (code) {
    case "AUTH_REQUIRED":
      return "登录已失效或未登录，请重新登录";
    case "ACCOUNT_DISABLED":
      return "该账号已被停用";
    case "ACCOUNT_REVOKED":
      return "该账号已注销：用户名永久保留，不可再启用或改角色";
    case "PERMISSION_DENIED":
      return "当前账号没有执行该操作的权限";
    case "USERNAME_TAKEN":
      return "用户名已被占用（服务器按 NFC 规范化后全局唯一）";
    case "USER_LIMIT_REACHED":
      return "6 人名额已满：已有账号仍可登录，新用户名不再建号";
    case "VALIDATION_ERROR":
      return "输入未通过服务器校验";
    case "NOT_FOUND":
      return "目标记录不存在或已被删除";
    case "CONSTRAINT_VIOLATION":
      return "当前状态不允许该操作";
    case "SCHEDULE_VERSION_CONFLICT":
      return "课表版本冲突，请重新同步后再试";
    case "INTERNAL_ERROR":
      return "服务器内部错误，可稍后重试";
    // A-4：传输失败不是"未知错误"——它意味着这次写入根本没送达服务器。
    case "OFFLINE":
      return "请求未送达服务器（网络不可用），本次修改没有保存";
    case "HOST_UNAVAILABLE":
      return "本机内核不可用（未在桌面客户端内运行），本次修改没有保存";
    default:
      return code === "" ? "未知错误" : `错误码 ${code}`;
  }
}

/** 错误三要素中的「原因」：优先字段明细，其次错误码说明。 */
export function reasonText(outcome: ApiOutcome): string {
  if (outcome.fields.length > 0) {
    return outcome.fields.map((f) => `${f.field}：${f.message}`).join("；");
  }
  const base = explainCode(outcome.code);
  return outcome.message && outcome.message !== base ? `${base}（${outcome.message}）` : base;
}

/** 从响应体中取数据字段（成功时）。 */
export function bodyField(result: WriteResultLike, key: string): unknown {
  const body = asRecord(result.body);
  return body ? body[key] : undefined;
}

export function asString(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function asNumber(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}
