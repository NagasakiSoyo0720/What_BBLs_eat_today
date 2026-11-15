#!/usr/bin/env node
// .schedpkg 打包与校验（DEV-GUIDE-3.2 §7.3）。
//
// 用法：
//   node scripts/pack-schedpkg.mjs plugin <pluginDir> [--out <dir>]
//   node scripts/pack-schedpkg.mjs system [--out <dir>]
//   node scripts/pack-schedpkg.mjs all [--out <dir>]
//   node scripts/pack-schedpkg.mjs verify <file.schedpkg>
//
// 约束：零第三方依赖（ZIP 写入/读取 + Node 内置 zlib/crypto）。
// 内容 SHA-256 与内核 client/src/plugin_loader.rs#content_sha256 完全一致：
//   排序相对路径 + 0x00 + 文件字节 + 0x00（排除 manifest.json）。

import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEV_GUIDE = "DEV-GUIDE-3.2";
const PLUGIN_GUIDE = "PLUGIN-GUIDE-3.2";
const KERNEL_VERSION = "3.2.0";
const DEFAULT_OUT = path.join(ROOT, "release", "packages");

// ---------------------------------------------------------------------------
// CRC32 / ZIP
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// 固定 2026-01-01 00:00 的 DOS 时间，保证打包可复现。
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const raw = entry.data;
    const packed = deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 名称
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + packed.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是合法 ZIP：找不到 EOCD");
  const count = buf.readUInt16LE(eocd + 10);
  let ptr = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) throw new Error("ZIP 中央目录损坏");
    const method = buf.readUInt16LE(ptr + 10);
    const crc = buf.readUInt32LE(ptr + 16);
    const compSize = buf.readUInt32LE(ptr + 20);
    const rawSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOffset = buf.readUInt32LE(ptr + 42);
    const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8");
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`ZIP 本地头损坏：${name}`);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const packed = buf.subarray(dataStart, dataStart + compSize);
    let raw;
    if (method === 0) raw = Buffer.from(packed);
    else if (method === 8) raw = inflateRawSync(packed);
    else throw new Error(`不支持的压缩方式 ${method}：${name}`);
    if (raw.length !== rawSize) throw new Error(`解压长度不符：${name}`);
    if (crc32(raw) !== crc) throw new Error(`CRC 校验失败：${name}`);
    out.set(name, raw);
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 通用
// ---------------------------------------------------------------------------

function sha256FileLike(entries) {
  const list = entries.filter((e) => e.name !== "manifest.json");
  list.sort((a, b) => {
    const ab = Buffer.from(a.name, "utf8");
    const bb = Buffer.from(b.name, "utf8");
    return Buffer.compare(ab, bb);
  });
  const h = createHash("sha256");
  for (const e of list) {
    h.update(Buffer.from(e.name, "utf8"));
    h.update(Buffer.from([0]));
    h.update(e.data);
    h.update(Buffer.from([0]));
  }
  return h.digest("hex");
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "target",
  ".toolchain",
  "coverage",
  // 测试目录与夹具不进包：§7.3 的"内容"清单只有 manifest/README/LICENSE/docs/src|dist，
  // 而夹具里往往含真实课表（真实用户数据），§7.8 明令不得随包发布。
  "fixtures",
  "__tests__",
]);
/** 测试文件不进包（同上：不是包内容的一部分，且常带真实样本）。 */
const SKIP_FILE_RE = /\.(test|spec)\.(ts|tsx|js|mjs|cjs)$/i;

function walk(dir, relBase = "") {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const abs = path.join(dir, name);
    const st = statSync(abs, { throwIfNoEntry: false });
    if (!st) continue;
    const rel = relBase ? `${relBase}/${name}` : name;
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(name)) continue;
      out.push(...walk(abs, rel));
    } else if (st.isFile()) {
      if (name === ".DS_Store" || SKIP_FILE_RE.test(name)) continue;
      out.push({ name: rel.replaceAll("\\", "/"), abs });
    }
  }
  return out;
}

function readEntries(files) {
  return files.map((f) => ({ name: f.name, data: readFileSync(f.abs) }));
}

function requireEntry(entries, name, kind) {
  if (!entries.some((e) => e.name === name)) {
    throw new Error(`${kind} 包缺少必需文件：${name}（§7.3）`);
  }
}

function docEntries() {
  const docs = [
    ["docs/开发改造规范.md", path.join(ROOT, "docs", "开发改造规范.md")],
    ["docs/插件开发规范.md", path.join(ROOT, "docs", "插件开发规范.md")],
  ];
  for (const [rel, abs] of docs) {
    if (!existsSync(abs)) throw new Error(`缺少规范副本：${abs}`);
  }
  return docs.map(([name, abs]) => ({ name, data: readFileSync(abs) }));
}

function upsert(entries, extra) {
  const map = new Map(entries.map((e) => [e.name, e]));
  for (const e of extra) map.set(e.name, e);
  return [...map.values()];
}

function parsePkgName(file) {
  const base = path.basename(file);
  const m = /^([a-z0-9-]+)-(\d+\.\d+\.\d+)\.(plugin|system)\.schedpkg$/.exec(base);
  if (!m) throw new Error(`包名不符合 {slug}-{semver}.{kind}.schedpkg：${base}`);
  return { slug: m[1], version: m[2], kind: m[3] };
}

function checkKernelRange(min, max) {
  const cur = KERNEL_VERSION.split(".").map(Number);
  const lo = String(min).split(".").map(Number);
  if (cur.length !== 3 || lo.length !== 3 || lo.some(Number.isNaN)) return false;
  for (let i = 0; i < 3; i += 1) {
    if (cur[i] < lo[i]) return false;
    if (cur[i] > lo[i]) break;
  }
  const s = String(max);
  if (s.endsWith(".x")) {
    const pp = s.slice(0, -2).split(".").map(Number);
    if (pp.some(Number.isNaN)) return false;
    if (pp.length === 1) return cur[0] === pp[0];
    if (pp.length === 2) return cur[0] === pp[0] && cur[1] === pp[1];
    return false;
  }
  const hi = s.split(".").map(Number);
  if (hi.length !== 3 || hi.some(Number.isNaN)) return false;
  for (let i = 0; i < 3; i += 1) {
    if (cur[i] < hi[i]) return true;
    if (cur[i] > hi[i]) return false;
  }
  return true;
}

function forbiddenName(name) {
  const base = name.split("/").pop();
  if (base === ".env" || base === ".env.example") return true;
  if (/\.(db|db-wal|db-shm|pem|key)$/i.test(base)) return true;
  // 测试与夹具不是包内容（§7.3），夹具还常带真实课表（§7.8）。放在这里兜底：
  // 即使哪天 walk 的跳过规则被改坏，verify 也会直接把包判失败。
  if (SKIP_FILE_RE.test(base)) return true;
  if (name.startsWith("fixtures/") || name.includes("/fixtures/")) return true;
  return name.startsWith("target/") || name.includes("/target/") || name.includes("node_modules/");
}

// ---------------------------------------------------------------------------
// 打包
// ---------------------------------------------------------------------------

function packPlugin(dir, outDir) {
  const manifestPath = path.join(dir, "manifest.json");
  if (!existsSync(manifestPath)) throw new Error(`缺少 manifest.json：${dir}`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest.kind !== "plugin") throw new Error("plugin 目录的 manifest.kind 必须是 plugin");
  const files = walk(dir).filter((f) => f.name !== "manifest.json");
  let entries = readEntries(files.map((f) => ({ name: f.name, abs: f.abs })));
  entries = upsert(entries, docEntries());

  requireEntry(entries, "README.md", "plugin");
  requireEntry(entries, "LICENSE", "plugin");
  const hasSrc = entries.some((e) => e.name.startsWith("src/"));
  const hasDist = entries.some((e) => e.name.startsWith("dist/"));
  if (!hasSrc && !hasDist) throw new Error("plugin 包必须有 src/ 或 dist/（§7.3）");
  const entry = String(manifest.entry ?? "");
  if (entry && !entries.some((e) => e.name === entry)) {
    throw new Error(`manifest.entry 指向的文件不存在：${entry}`);
  }

  manifest.sha256 = sha256FileLike(entries);
  entries.push({ name: "manifest.json", data: Buffer.from(JSON.stringify(manifest, null, 2) + "\n") });

  const file = path.join(outDir, `${manifest.pluginId}-${manifest.version}.plugin.schedpkg`);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(file, makeZip(entries));
  return file;
}

function workspaceVersion() {
  const text = readFileSync(path.join(ROOT, "Cargo.toml"), "utf8");
  const m = /\[workspace\.package\][\s\S]*?version\s*=\s*"([^"]+)"/.exec(text);
  return m ? m[1] : KERNEL_VERSION;
}

function packSystem(outDir) {
  const sysDir = path.join(ROOT, "scripts", "assets", "system");
  const manifest = JSON.parse(readFileSync(path.join(sysDir, "manifest.json"), "utf8"));
  manifest.version = workspaceVersion();
  manifest.sha256 = "";

  const frontend = walk(path.join(ROOT, "frontend"))
    .filter((f) => !f.name.startsWith("dist/"))
    .map((f) => ({ name: `frontend/${f.name}`, abs: f.abs }));
  const plugins = walk(path.join(ROOT, "plugins", "builtin")).map((f) => ({
    name: `plugins/builtin/${f.name}`,
    abs: f.abs,
  }));
  const extras = [
    { name: "README.md", abs: path.join(sysDir, "README.md") },
    { name: "LICENSE", abs: path.join(sysDir, "LICENSE") },
    { name: "docs/开发改造规范.md", abs: path.join(ROOT, "docs", "开发改造规范.md") },
    { name: "docs/插件开发规范.md", abs: path.join(ROOT, "docs", "插件开发规范.md") },
  ];
  let entries = readEntries([...frontend, ...plugins, ...extras]);
  for (const e of entries) {
    if (forbiddenName(e.name)) throw new Error(`系统包含禁止文件：${e.name}`);
  }
  requireEntry(entries, "README.md", "system");
  requireEntry(entries, "LICENSE", "system");
  requireEntry(entries, "docs/开发改造规范.md", "system");
  if (!entries.some((e) => e.name.startsWith("frontend/src/"))) throw new Error("系统包缺少 frontend/src");
  if (!entries.some((e) => e.name.startsWith("plugins/builtin/"))) throw new Error("系统包缺少插件源码");

  manifest.sha256 = sha256FileLike(entries);
  entries.push({ name: "manifest.json", data: Buffer.from(JSON.stringify(manifest, null, 2) + "\n") });

  const file = path.join(outDir, `${manifest.packageId}-${manifest.version}.system.schedpkg`);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(file, makeZip(entries));
  return file;
}

// ---------------------------------------------------------------------------
// 校验
// ---------------------------------------------------------------------------

function verify(file) {
  const issues = [];
  const { slug, version, kind } = parsePkgName(file);
  const entries = readZip(readFileSync(file));
  const manifestBuf = entries.get("manifest.json");
  if (!manifestBuf) throw new Error("缺少 manifest.json");
  const manifest = JSON.parse(manifestBuf.toString("utf8"));
  const id = kind === "plugin" ? manifest.pluginId : manifest.packageId;
  if (manifest.kind !== kind) issues.push(`manifest.kind=${manifest.kind} 与文件名 kind=${kind} 不符`);
  if (id !== slug) issues.push(`manifest id=${id} 与文件名 slug=${slug} 不符`);
  if (manifest.version !== version) issues.push(`manifest.version=${manifest.version} 与文件名不符`);
  if (manifest.devGuideVersion !== DEV_GUIDE) issues.push(`devGuideVersion 不是 ${DEV_GUIDE}`);
  if (kind === "plugin" && manifest.pluginGuideVersion !== PLUGIN_GUIDE) {
    issues.push(`pluginGuideVersion 不是 ${PLUGIN_GUIDE}`);
  }
  if (!checkKernelRange(manifest.minKernelVersion, manifest.maxKernelVersion)) {
    issues.push(`内核版本区间 [${manifest.minKernelVersion}, ${manifest.maxKernelVersion}] 不包含 ${KERNEL_VERSION}`);
  }
  if (kind === "system") {
    const p = manifest.proposal ?? {};
    for (const f of ["title", "reason", "migration", "rollback"]) {
      if (typeof p[f] !== "string" || p[f].length === 0) issues.push(`system 包 proposal.${f} 缺失`);
    }
  }

  const list = [...entries.entries()]
    .filter(([name]) => name !== "manifest.json")
    .map(([name, data]) => ({ name, data }));
  const actual = sha256FileLike(list);
  if (manifest.sha256 !== actual) issues.push(`sha256 不匹配（manifest=${manifest.sha256} actual=${actual}）`);
  requireRequiredFiles(entries, kind, issues);
  for (const [name] of entries) {
    if (forbiddenName(name)) issues.push(`包内含禁止文件：${name}`);
  }
  if (issues.length > 0) {
    console.error(`FAIL ${path.basename(file)}`);
    for (const i of issues) console.error(`  - ${i}`);
    process.exitCode = 1;
    return false;
  }
  console.log(`OK ${path.basename(file)}  files=${entries.size}  sha256=${actual}`);
  return true;
}

function requireRequiredFiles(entries, kind, issues) {
  const has = (name) => entries.has(name);
  if (!has("README.md")) issues.push("缺少 README.md");
  if (!has("LICENSE")) issues.push("缺少 LICENSE");
  if (!has("docs/开发改造规范.md")) issues.push("缺少 docs/开发改造规范.md");
  if (kind === "plugin" && !has("docs/插件开发规范.md")) issues.push("缺少 docs/插件开发规范.md");
  if (kind === "plugin") {
    const hasSrc = [...entries.keys()].some((n) => n.startsWith("src/"));
    const hasDist = [...entries.keys()].some((n) => n.startsWith("dist/"));
    if (!hasSrc && !hasDist) issues.push("缺少 src/ 或 dist/");
  } else {
    if (![...entries.keys()].some((n) => n.startsWith("frontend/src/"))) issues.push("缺少 frontend/src/");
    if (![...entries.keys()].some((n) => n.startsWith("plugins/builtin/"))) issues.push("缺少 plugins/builtin/");
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const cmd = process.argv[2];
const outDir = path.resolve(arg("--out", DEFAULT_OUT));
try {
  if (cmd === "plugin") {
    const dir = path.resolve(process.argv[3]);
    console.log(packPlugin(dir, outDir));
  } else if (cmd === "system") {
    console.log(packSystem(outDir));
  } else if (cmd === "all") {
    for (const name of ["onboarding-admin", "schedule-view", "course-import", "compare", "discussion"]) {
      console.log(packPlugin(path.join(ROOT, "plugins", "builtin", name), outDir));
    }
    console.log(packSystem(outDir));
  } else if (cmd === "verify") {
    const file = path.resolve(process.argv[3]);
    verify(file);
  } else {
    console.error("用法: node scripts/pack-schedpkg.mjs plugin <dir> | system | all | verify <file> [--out <dir>]");
    process.exitCode = 2;
  }
} catch (e) {
  console.error(`ERROR ${e.message}`);
  process.exitCode = 1;
}
