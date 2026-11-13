// 包安装器 / 插件管理 pure core（§7.3/§7.6/§8.6/§6.1）：
// 文件名解析、最小 ZIP 目录读取（不依赖 JS 库）、内容摘要输入构造、
// manifest 客户端预校验、信任声明原文、插件版本分组。
// 纯函数：只操作字节与普通对象；解压与 SHA-256 由壳经 WebCrypto/DecompressionStream 完成。

export interface Issue {
  field: string;
  message: string;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export type PackageKind = "plugin" | "system";

export interface PackageFilename {
  slug: string;
  version: string;
  kind: PackageKind;
}

const SLUG = /^[a-z0-9-]+$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v !== "";
}

function verParts(text: string): [number, number, number] | null {
  const parts = text.split(".");
  if (parts.length !== 3) return null;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : Number.NaN));
  if (nums.some((x) => !Number.isFinite(x))) return null;
  return [nums[0], nums[1], nums[2]];
}

/** §7.3 命名：{slug}-{semver}.{kind}.schedpkg，与 plugin_loader::parse_filename 一致。 */
export function parsePackageFilename(filename: string): Parsed<PackageFilename> {
  if (!filename.endsWith(".schedpkg")) return { ok: false, error: "包文件名必须以 .schedpkg 结尾" };
  const base = filename.slice(0, -".schedpkg".length);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return { ok: false, error: "包文件名缺少 .{kind} 段" };
  const kind = base.slice(dot + 1);
  if (kind !== "plugin" && kind !== "system") {
    return { ok: false, error: `kind 只能是 plugin 或 system，得到 ${kind}` };
  }
  const rest = base.slice(0, dot);
  const dash = rest.lastIndexOf("-");
  if (dash <= 0) return { ok: false, error: "包文件名缺少 -{semver} 段" };
  const slug = rest.slice(0, dash);
  const version = rest.slice(dash + 1);
  if (!SLUG.test(slug)) return { ok: false, error: `slug 只能是低写字母、数字与中划线：${slug}` };
  if (!SEMVER.test(version)) return { ok: false, error: `版本必须是 x.y.z 形式：${version}` };
  return { ok: true, value: { slug, version, kind } };
}

// ---------------------------------------------------------------------------
// 最小 ZIP 读取（仅读目录，不解压）
// ---------------------------------------------------------------------------

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

export interface ZipEntry {
  name: string;
  /** 0 = stored，8 = deflate（其余交给内核拒绝）。 */
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  /** 压缩数据在整包中的起始偏移。 */
  dataOffset: number;
  isDirectory: boolean;
}

interface DirResult {
  entries: ZipEntry[];
}

function u16(view: DataView, at: number): number {
  return view.getUint16(at, true);
}

function u32(view: DataView, at: number): number {
  return view.getUint32(at, true);
}

/**
 * 读 ZIP 中央目录。只支持非 zip64（安装包为小体积分发包）。
 * 返回条目列表；任何结构异常都返回可读错误而不抛异常。
 */
export function readZipDirectory(bytes: Uint8Array): Parsed<DirResult> {
  if (bytes.length < 22) return { ok: false, error: "文件太小，不是有效 ZIP" };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const min = Math.max(0, bytes.length - 22 - 0xffff);
  for (let i = bytes.length - 22; i >= min; i--) {
    if (u32(view, i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return { ok: false, error: "未找到 ZIP 中央目录结尾记录" };
  const total = u16(view, eocd + 10);
  const cdSize = u32(view, eocd + 12);
  const cdOffset = u32(view, eocd + 16);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return { ok: false, error: "不支持 zip64 包" };
  }
  if (cdOffset + cdSize > bytes.length) return { ok: false, error: "ZIP 中央目录越界" };

  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  for (let i = 0; i < total; i++) {
    if (pos + 46 > bytes.length) return { ok: false, error: "ZIP 中央目录条目越界" };
    if (u32(view, pos) !== SIG_CENTRAL) return { ok: false, error: "ZIP 中央目录签名无效" };
    const method = u16(view, pos + 10);
    const compressedSize = u32(view, pos + 20);
    const uncompressedSize = u32(view, pos + 24);
    const nameLen = u16(view, pos + 28);
    const extraLen = u16(view, pos + 30);
    const commentLen = u16(view, pos + 32);
    const localOffset = u32(view, pos + 42);
    const nameStart = pos + 46;
    if (nameStart + nameLen > bytes.length) return { ok: false, error: "ZIP 条目名越界" };
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    if (localOffset + 30 > bytes.length) return { ok: false, error: `ZIP 本地头越界：${name}` };
    if (u32(view, localOffset) !== SIG_LOCAL) return { ok: false, error: `ZIP 本地头签名无效：${name}` };
    const localNameLen = u16(view, localOffset + 26);
    const localExtraLen = u16(view, localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLen + localExtraLen;
    if (dataOffset + compressedSize > bytes.length) return { ok: false, error: `ZIP 数据段越界：${name}` };
    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      dataOffset,
      isDirectory: name.endsWith("/"),
    });
    pos = nameStart + nameLen + extraLen + commentLen;
  }
  return { ok: true, value: { entries } };
}

export interface EntryPayload {
  method: number;
  data: Uint8Array;
}

/** 取条目的压缩字节（method 0 即原文，method 8 由壳 inflate）。 */
export function entryPayload(bytes: Uint8Array, entry: ZipEntry): EntryPayload {
  return { method: entry.method, data: bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize) };
}

export interface ContentPart {
  name: string;
  bytes: Uint8Array;
}

/**
 * 内容 SHA-256 的摘要输入，镜像 plugin_loader::content_sha256：
 * 排序后的相对路径 + 0x00 + 文件字节 + 0x00；manifest.json 除外。
 * 壳把返回值交给 WebCrypto digest 得到十六进制摘要。
 */
export function contentDigestInput(parts: ContentPart[]): Uint8Array {
  const encoder = new TextEncoder();
  const filtered = parts
    .filter((p) => p.name !== "manifest.json")
    .slice()
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const encoded = filtered.map((p) => ({ name: encoder.encode(p.name), bytes: p.bytes }));
  const total = encoded.reduce((acc, p) => acc + p.name.length + 1 + p.bytes.length + 1, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of encoded) {
    out.set(p.name, at);
    at += p.name.length;
    out[at++] = 0;
    out.set(p.bytes, at);
    at += p.bytes.length;
    out[at++] = 0;
  }
  return out;
}

export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

// ---------------------------------------------------------------------------
// 版本与内核区间
// ---------------------------------------------------------------------------

export function compareVersions(a: string, b: string): number {
  const pa = verParts(a);
  const pb = verParts(b);
  if (!pa || !pb) return a < b ? -1 : a > b ? 1 : 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

/** 内核区间：min 完整 semver；max 支持 "3.x" / "3.2.x" 通配或完整 semver（同 Rust）。 */
export function kernelRangeAccepts(min: string, max: string, current: string): boolean {
  const cur = verParts(current);
  const lo = verParts(min);
  if (!cur || !lo) return false;
  if (compareVersions(current, min) < 0) return false;
  if (max.endsWith(".x")) {
    const prefix = max.slice(0, -2).split(".");
    const nums = prefix.map((p) => (/^\d+$/.test(p) ? Number(p) : Number.NaN));
    if (nums.some((x) => !Number.isFinite(x))) return false;
    if (nums.length === 1) return cur[0] === nums[0];
    if (nums.length === 2) return cur[0] === nums[0] && cur[1] === nums[1];
    return false;
  }
  const hi = verParts(max);
  if (!hi) return false;
  return compareVersions(current, max) <= 0;
}

// ---------------------------------------------------------------------------
// 客户端预校验
// ---------------------------------------------------------------------------

export interface PreflightInput {
  filename: string;
  manifest: unknown;
  kernelVersion: string;
  acceptedDevGuideVersions: string[];
  acceptedPluginGuideVersions: string[];
  availableHostApi: string[];
  /** 本地按内核规则算出的内容摘要；提供时与 manifest.sha256 比对。 */
  contentSha256?: string;
}

export interface PreflightInfo {
  slug: string;
  version: string;
  kind: PackageKind;
  name: string;
  author: string;
  devGuideVersion: string;
  pluginGuideVersion: string;
  minKernel: string;
  maxKernel: string;
  sha256: string;
  requiresHostApi: string[];
}

export interface PreflightResult {
  ok: boolean;
  issues: Issue[];
  warnings: Issue[];
  info: PreflightInfo | null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
}

/**
 * 安装前预校验（§6.1）：文件名、manifest 字段齐全、guide 版本被接受、kind、
 * 内核区间、SHA-256、硬依赖主机 API。任一 issue 即拒绝安装。
 */
export function preflightPackage(input: PreflightInput): PreflightResult {
  const issues: Issue[] = [];
  const warnings: Issue[] = [];
  const parsed = parsePackageFilename(input.filename);
  if (!parsed.ok) {
    return { ok: false, issues: [{ field: "filename", message: parsed.error }], warnings, info: null };
  }
  const file = parsed.value;
  const m = asRecord(input.manifest);
  if (!m) {
    return { ok: false, issues: [{ field: "manifest", message: "包内缺少 manifest.json 或不是 JSON 对象" }], warnings, info: null };
  }

  const kindValue = m.kind;
  const kind: PackageKind | null = kindValue === "plugin" || kindValue === "system" ? kindValue : null;
  if (!kind) issues.push({ field: "kind", message: "manifest.kind 只能是 plugin 或 system" });
  else if (kind !== file.kind) {
    issues.push({ field: "kind", message: `文件名声明 ${file.kind}，manifest 声明 ${kind}，必须一致` });
  }

  const idField = kind === "system" ? "packageId" : "pluginId";
  const idValue = m[idField];
  if (!isNonEmptyString(idValue)) {
    issues.push({ field: idField, message: `manifest 缺少 ${idField}` });
  } else if (kind === "plugin" && !SLUG.test(idValue)) {
    issues.push({ field: "pluginId", message: `pluginId 只能是低写字母、数字与中划线：${idValue}` });
  } else if (idValue !== file.slug) {
    issues.push({ field: idField, message: `文件名 slug（${file.slug}）与 manifest ${idField}（${idValue}）不一致` });
  }

  const name = isNonEmptyString(m.name) ? m.name : "";
  const author = isNonEmptyString(m.author) ? m.author : "";
  const version = isNonEmptyString(m.version) ? m.version : "";
  if (!name) issues.push({ field: "name", message: "manifest 缺少 name" });
  if (!author) issues.push({ field: "author", message: "manifest 缺少 author" });
  if (!version) issues.push({ field: "version", message: "manifest 缺少 version" });
  else if (!SEMVER.test(version)) issues.push({ field: "version", message: `version 必须是 x.y.z：${version}` });
  else if (version !== file.version) {
    issues.push({ field: "version", message: `文件名版本（${file.version}）与 manifest 版本（${version}）不一致` });
  }

  const devGuide = isNonEmptyString(m.devGuideVersion) ? m.devGuideVersion : "";
  if (!devGuide) issues.push({ field: "devGuideVersion", message: "manifest 缺少 devGuideVersion" });
  else if (!input.acceptedDevGuideVersions.includes(devGuide)) {
    issues.push({ field: "devGuideVersion", message: `本系统不接受 devGuideVersion ${devGuide}（接受：${input.acceptedDevGuideVersions.join("、")}）` });
  }

  let pluginGuide = "";
  if (kind === "plugin") {
    pluginGuide = isNonEmptyString(m.pluginGuideVersion) ? m.pluginGuideVersion : "";
    if (!pluginGuide) issues.push({ field: "pluginGuideVersion", message: "kind=plugin 必须声明 pluginGuideVersion" });
    else if (!input.acceptedPluginGuideVersions.includes(pluginGuide)) {
      issues.push({ field: "pluginGuideVersion", message: `本系统不接受 pluginGuideVersion ${pluginGuide}（接受：${input.acceptedPluginGuideVersions.join("、")}）` });
    }
    if (!isNonEmptyString(m.entry)) issues.push({ field: "entry", message: "kind=plugin 必须声明 entry" });
  } else if (kind === "system") {
    const proposal = asRecord(m.proposal);
    if (!proposal) issues.push({ field: "proposal", message: "kind=system 必须包含 proposal（title/reason/migration/rollback）" });
    else {
      for (const key of ["title", "reason", "migration", "rollback"]) {
        if (!isNonEmptyString(proposal[key])) issues.push({ field: `proposal.${key}`, message: `proposal 缺少 ${key}` });
      }
    }
  }

  const minKernel = isNonEmptyString(m.minKernelVersion) ? m.minKernelVersion : "";
  const maxKernel = isNonEmptyString(m.maxKernelVersion) ? m.maxKernelVersion : "";
  if (!minKernel) issues.push({ field: "minKernelVersion", message: "manifest 缺少 minKernelVersion" });
  if (!maxKernel) issues.push({ field: "maxKernelVersion", message: "manifest 缺少 maxKernelVersion" });
  if (minKernel && maxKernel && !kernelRangeAccepts(minKernel, maxKernel, input.kernelVersion)) {
    issues.push({
      field: "kernelVersion",
      message: `当前内核 ${input.kernelVersion} 不在包声明区间 [${minKernel}, ${maxKernel}] 内`,
    });
  }

  const sha256 = isNonEmptyString(m.sha256) ? m.sha256.toLowerCase() : "";
  if (!sha256) issues.push({ field: "sha256", message: "manifest 缺少 sha256" });
  else if (!SHA256_HEX.test(sha256)) issues.push({ field: "sha256", message: "manifest.sha256 需为 64 位十六进制" });
  if (sha256 && input.contentSha256 && sha256 !== input.contentSha256.toLowerCase()) {
    issues.push({ field: "sha256", message: "包内容的 SHA-256 与 manifest 声明不一致（包被改动或打包方式不符）" });
  }

  const requiresHostApi = Array.isArray(m.requiresHostApi)
    ? m.requiresHostApi.filter((x): x is string => typeof x === "string")
    : [];
  for (const req of requiresHostApi) {
    if (!input.availableHostApi.includes(req)) {
      issues.push({ field: "requiresHostApi", message: `缺少必需主机 API：${req}（内核将拒绝安装）` });
    }
  }

  if (!isNonEmptyString(m.description)) warnings.push({ field: "description", message: "manifest 未写 description（§7.3 建议补齐）" });
  if (!isNonEmptyString(m.changelog)) warnings.push({ field: "changelog", message: "manifest 未写 changelog（§7.3 建议补齐）" });

  const info: PreflightInfo = {
    slug: isNonEmptyString(idValue) ? idValue : file.slug,
    version: version || file.version,
    kind: kind ?? file.kind,
    name,
    author,
    devGuideVersion: devGuide,
    pluginGuideVersion: pluginGuide,
    minKernel,
    maxKernel,
    sha256,
    requiresHostApi,
  };
  return { ok: issues.length === 0, issues, warnings, info };
}

// ---------------------------------------------------------------------------
// 信任声明（§7.6 原文）
// ---------------------------------------------------------------------------

/** §7.6 三条原文，逐条展示；安装前必须可见。 */
export function trustStatement(): string[] {
  return [
    "本系统插件与系统包在本机以完整权限运行，没有沙箱。恶意包可以读到本机一切数据。",
    "信任依据：作者用户名 + 6 人熟人网络 + 包哈希与提案绑定。不认识作者就不要装。",
    "系统包可对照服务器上的 approved 提案核验 SHA-256，一致才是官方版本。",
  ];
}

export function officialNotice(approved: boolean): string {
  return approved
    ? "该包 SHA-256 与服务器上已通过的提案一致，可视为官方版本。"
    : "未找到同一 SHA-256 的已通过提案：该包不是经投票的官方版本，请仅在你信任作者时安装。";
}

export function rollbackNotice(kind: PackageKind): string {
  return kind === "system"
    ? "回滚说明：系统包不会自动部署。升级前请用 SQLite 备份；升级失败按包内 proposal.rollback 说明恢复。"
    : "回滚说明：已发布的 (id, version) 不会被覆盖。新版本异常时在「插件管理」切回旧版本；删除旧版本目录后需重新从群里取包安装。";
}

// ---------------------------------------------------------------------------
// 插件管理
// ---------------------------------------------------------------------------

export interface PluginRecord {
  id: string;
  pluginId: string;
  version: string;
  author: string;
  devGuideVersion: string;
  status: string;
  installedAt: string;
  uninstalledAt: string;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function toPluginRecords(rows: unknown[]): PluginRecord[] {
  return rows.map((r) => {
    const o = asRecord(r) ?? {};
    return {
      id: str(o.id),
      pluginId: str(o.pluginId),
      version: str(o.version),
      author: str(o.author),
      devGuideVersion: str(o.devGuideVersion),
      status: str(o.status),
      installedAt: str(o.installedAt),
      uninstalledAt: str(o.uninstalledAt),
    };
  });
}

export function pluginStatusLabel(status: string): string {
  switch (status) {
    case "enabled":
      return "已启用";
    case "disabled":
      return "已停用";
    case "installed":
      return "已安装";
    case "uninstalled":
      return "已卸载";
    default:
      return status;
  }
}

export interface PluginVersionView extends PluginRecord {
  statusLabel: string;
  isEnabled: boolean;
  /** 旧版本可删除；当前启用版本不可删（§4.6 可切换回退）。 */
  canDelete: boolean;
}

export interface PluginGroup {
  pluginId: string;
  author: string;
  enabledVersion: string;
  versions: PluginVersionView[];
}

/** 按 pluginId 分组，版本按语义化版本倒序；启用版本唯一。 */
export function groupPlugins(records: PluginRecord[]): PluginGroup[] {
  const map = new Map<string, PluginRecord[]>();
  for (const r of records) {
    if (r.pluginId === "") continue;
    const list = map.get(r.pluginId) ?? [];
    list.push(r);
    map.set(r.pluginId, list);
  }
  const groups: PluginGroup[] = [];
  for (const [pluginId, list] of map) {
    const versions = [...list]
      .sort((a, b) => compareVersions(b.version, a.version))
      .map((r) => ({
        ...r,
        statusLabel: pluginStatusLabel(r.status),
        isEnabled: r.status === "enabled",
        canDelete: r.status !== "enabled" && r.status !== "uninstalled",
      }));
    const enabled = versions.find((v) => v.isEnabled);
    groups.push({
      pluginId,
      author: enabled?.author ?? versions[0]?.author ?? "",
      enabledVersion: enabled?.version ?? "",
      versions,
    });
  }
  return groups.sort((a, b) => (a.pluginId < b.pluginId ? -1 : a.pluginId > b.pluginId ? 1 : 0));
}

export interface ManageAvailability {
  available: boolean;
  note: string;
}

/**
 * 启停/切换/删除/卸载命令由内核 `plugin.manage` 能力分组暴露。
 * 缺失时经 host.has 探测降级为只读（§8.3），不调用不存在的命令。
 */
export function managementAvailability(hostApi: string[]): ManageAvailability {
  const available = hostApi.includes("plugin.manage");
  return {
    available,
    note: available
      ? "插件管理命令可用；启用/停用/切换/删除后需重启客户端生效。"
      : "当前主机未提供插件管理命令（内核过旧）：只能查看插件与版本，启用/禁用/切换/删除/卸载按钮不可用。",
  };
}
