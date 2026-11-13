#!/usr/bin/env node
// release 封装（SPEC-3.0 §12 / 阶段五任务 5）。
//
// 用法：
//   node scripts/release.mjs [--version 3.0.0] [--artifacts <dir>] [--out <dir>] [--allow-missing]
//
// 汇集：Windows 一体安装包、Linux 服务器二进制、两份规范与 README；
// 对输出目录内全部制品计算 SHA256SUMS.txt（禁止手写，必须由脚本实际计算）。
// 缺失制品默认报错退出；--allow-missing 仅用于本地演练（会列出缺失清单）。

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function workspaceVersion() {
  const text = readFileSync(path.join(ROOT, "Cargo.toml"), "utf8");
  const m = /\[workspace\.package\][\s\S]*?version\s*=\s*"([^"]+)"/.exec(text);
  if (!m) throw new Error("无法从 Cargo.toml 读取 workspace 版本");
  return m[1];
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")
    ? process.argv[i + 1]
    : undefined;
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function gitCommit() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT }).toString().trim();
  } catch {
    return "unknown";
  }
}

function walk(dir, base = "") {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const abs = path.join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    if (statSync(abs).isDirectory()) out.push(...walk(abs, rel));
    else out.push(rel.replaceAll("\\", "/"));
  }
  return out;
}

const version = arg("--version") ?? workspaceVersion();
const artifacts = path.resolve(arg("--artifacts") ?? path.join(ROOT, "release", "artifacts"));
const outDir = path.resolve(arg("--out") ?? path.join(ROOT, "release", version));
const allowMissing = process.argv.includes("--allow-missing");

const binaries = [
  `setup-${version}-x64.exe`,
  `sched-server-${version}-linux-x86_64.tar.gz`,
];
const docs = [
  ["docs/开发改造规范.md", path.join(ROOT, "docs", "开发改造规范.md")],
  ["docs/插件开发规范.md", path.join(ROOT, "docs", "插件开发规范.md")],
  ["docs/README.md", path.join(ROOT, "README.md")],
];

const missing = binaries.filter((name) => !existsSync(path.join(artifacts, name)));
if (missing.length > 0 && !allowMissing) {
  console.error("缺少发布制品：");
  for (const name of missing) console.error(`  - ${path.join(artifacts, name)}`);
  console.error("先构建安装包与服务器二进制，或本地演练时加 --allow-missing。");
  process.exit(1);
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(path.join(outDir, "docs"), { recursive: true });
for (const name of binaries) {
  const src = path.join(artifacts, name);
  if (!existsSync(src)) continue;
  const dst = path.join(outDir, name);
  copyFileSync(src, dst);
  // CR-03：正式目录与 artifacts 必须字节一致，防止分发与构建脱节。
  const [a, b] = [sha256(src), sha256(dst)];
  if (a !== b) {
    throw new Error(`发布制品哈希不一致：${name}\n  artifacts=${a}\n  release=${b}`);
  }
}
for (const [rel, src] of docs) {
  if (!existsSync(src)) throw new Error(`缺少文档：${src}`);
  copyFileSync(src, path.join(outDir, rel));
}

// CR-03：记录版本与 commit，作为"安装包来自哪次提交"的凭据。
const buildInfo = {
  version,
  commit: gitCommit(),
  generatedAt: new Date().toISOString(),
  artifacts: Object.fromEntries(
    binaries
      .filter((name) => existsSync(path.join(outDir, name)))
      .map((name) => [name, sha256(path.join(outDir, name))]),
  ),
};
writeFileSync(path.join(outDir, "BUILD_INFO.json"), JSON.stringify(buildInfo, null, 2) + "\n");

const files = walk(outDir);
const lines = files.map((rel) => `${sha256(path.join(outDir, rel))}  ${rel}`);
writeFileSync(path.join(outDir, "SHA256SUMS.txt"), lines.join("\n") + "\n");

console.log(`release -> ${outDir}`);
for (const line of lines) console.log(`  ${line}`);
if (missing.length > 0) {
  console.warn("注意：以下制品缺失（演练模式）：");
  for (const name of missing) console.warn(`  - ${name}`);
}
