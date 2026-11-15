// A-2/A-3：错误归因（纯函数，无 DOM / 无 IO）。
// 内核把传输层失败以 "transport: …" / "tls: …" 字符串上抛，HTTP 失败以
// "http <code>: <CODE> <message>" 上抛（见 client/src/session.rs）。界面过去把这
// 两类都套进"检查用户名与密码"，导致断网被归因为密码错、改错地址仍提示成功。
// 本模块只做一件事：把机器串翻译成「阶段 + 一句人话 + 下一步」，机器串收进 detail。

export type ErrorStage =
  | "network"
  | "dns"
  | "tls"
  | "credential"
  | "capacity"
  | "http"
  | "schema"
  | "host"
  | "unknown";

export interface HumanError {
  stage: ErrorStage;
  /** 一句话说明发生了什么。 */
  title: string;
  /** 下一步该做什么（可执行）。 */
  next: string;
  /** 原始机器串，界面应折叠在「技术细节」里，不直接当主文案。 */
  raw: string;
}

function has(text: string, ...needles: string[]): boolean {
  return needles.some((n) => text.includes(n));
}

/** 从内核错误串判断阶段；顺序有意义（先判更具体的 TLS/凭据）。 */
export function stageOf(raw: string): ErrorStage {
  const text = raw.toLowerCase();
  if (text === "") return "unknown";
  if (has(text, "host_unavailable", "not running inside tauri", "command not found", "host 不可用")) {
    return "host";
  }
  // 指纹不符走 tls 分支：rustls 的 "server certificate fingerprint mismatch"。
  if (has(text, "tls", "fingerprint", "certificate", "证书", "指纹")) return "tls";
  // 服务器返回的 schema 区间不兼容（§5.2）。
  if (has(text, "schema", "schema_version", "不兼容")) return "schema";
  // §4.1：6 人容量已满（新用户名占坑 / 管理员建号被拒）。
  if (has(text, "user_limit_reached", "user limit reached", "名额已满", "容量已满")) return "capacity";
  // 传输层：DNS / 连接拒绝 / 超时 / 网线断了。
  if (has(text, "transport", "dns", "lookup", "connect", "refused", "timed out", "timeout", "network", "unreachable")) {
    return has(text, "dns", "lookup", "resolve") ? "dns" : "network";
  }
  // 凭据：401/403 或服务器统一 AUTH_REQUIRED。
  if (has(text, "auth_required", "unauthorized", "http 401", "http 403", "密码", "凭据")) return "credential";
  if (has(text, "http ")) return "http";
  return "unknown";
}

const MESSAGES: Record<ErrorStage, { title: string; next: string }> = {
  network: {
    title: "连不上服务器",
    next: "确认服务器已启动、本机在同一网络（或校园 VPN 已连接），再点重试。",
  },
  dns: {
    title: "服务器地址解析不了",
    next: "检查地址里的主机名/端口是否写错；内网地址请连接校园网或 VPN 后重试。",
  },
  tls: {
    title: "服务器证书与内置指纹不一致",
    next: "向服务器管理员核对 SHA-256 指纹；确认更换过证书后，勾选「已核对并确认变更」再保存。",
  },
  credential: {
    title: "用户名或固定密码不对",
    next: "核对管理员发给你的「用户名 + 初始密码」；仍不行请让管理员重置默认密码。",
  },
  capacity: {
    title: "6 人名额已满",
    next: "已有账号仍可直接登录；如需新账号，请让管理员停用或清理一个旧账号后再试。",
  },
  http: {
    title: "服务器拒绝了这次请求",
    next: "多为权限或数据状态问题；展开技术细节把状态码与 code 发给管理员。",
  },
  schema: {
    title: "客户端与服务器版本不兼容",
    next: "去群里取与服务器配套的新安装包；旧包不会自动降级兼容。",
  },
  host: {
    title: "本机内核未就绪",
    next: "确认正在桌面客户端内运行（浏览器里只有骨架，不能联网）；重启客户端再试。",
  },
  unknown: {
    title: "操作失败",
    next: "先重试一次；仍失败请展开技术细节，把原文发给管理员。",
  },
};

/** 把任意错误翻译成「阶段 + 人话 + 下一步」。 */
export function classifyError(error: unknown): HumanError {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : JSON.stringify(error ?? "");
  const stage = stageOf(raw);
  const m = MESSAGES[stage];
  return { stage, title: m.title, next: m.next, raw };
}

/** 保存服务器配置的探测结果（client::config_probe 返回）。 */
export interface ConfigProbe {
  ok: boolean;
  /** 探测失败时停在哪一阶段。 */
  stage: ErrorStage;
  message: string;
  /** 握手成功时服务器声明的版本信息。 */
  hello?: { serverVersion?: string; schemaMin?: number; schemaMax?: number; serverTime?: string };
}

export function probeFailure(probe: ConfigProbe): HumanError {
  const stage = probe.stage === "unknown" ? stageOf(probe.message) : probe.stage;
  const m = MESSAGES[stage];
  return { stage, title: m.title, next: m.next, raw: probe.message };
}
