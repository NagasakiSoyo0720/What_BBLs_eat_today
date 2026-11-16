// U8.1：生成 release/<版本> 制品目录（不部署）。
// 只封装当前工作树确实存在的产物：前端 dist、六个 .schedpkg、两份规范与 README。
// Windows 安装包与 Linux 服务器二进制需要对应构建环境，缺失时在 BUILD_INFO.json 中如实登记，不伪造。
//
// 版本不再写死在文件名与脚本里：产品版本读 client/tauri.conf.json，并与 Cargo.toml
// （workspace 版本，安装包文件名从这里派生）和 frontend/package.json 交叉核对，
// 三处不一致直接退出。内核版本是另一个量，读 core/src/version.rs 的 KERNEL_VERSION。
//
// 用法：node scripts/make-release.mjs [--verify]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readJson(rel) {
  return JSON.parse(readFileSync(path.join(ROOT, rel), "utf8"));
}

function cargoWorkspaceVersion() {
  const text = readFileSync(path.join(ROOT, "Cargo.toml"), "utf8");
  const m = /\[workspace\.package\][\s\S]*?version\s*=\s*"([^"]+)"/.exec(text);
  if (!m) throw new Error("无法从 Cargo.toml 读取 workspace 版本");
  return m[1];
}

function kernelVersion() {
  const text = readFileSync(path.join(ROOT, "core/src/version.rs"), "utf8");
  const m = /KERNEL_VERSION:\s*&str\s*=\s*"([^"]+)"/.exec(text);
  if (!m) throw new Error("无法从 core/src/version.rs 读取 KERNEL_VERSION");
  return m[1];
}

function productVersion() {
  const tauri = readJson("client/tauri.conf.json").version;
  const cargo = cargoWorkspaceVersion();
  const npm = readJson("frontend/package.json").version;
  const disagree = [
    ["client/tauri.conf.json", tauri],
    ["Cargo.toml", cargo],
    ["frontend/package.json", npm],
  ].filter(([, v]) => v !== tauri);
  if (disagree.length > 0) {
    console.error(`[release] 版本不一致：tauri.conf.json=${tauri}`);
    for (const [file, value] of disagree) console.error(`  - ${file}=${value}`);
    process.exit(1);
  }
  return tauri;
}

const VERSION = productVersion();
const OUT = path.join(ROOT, "release", VERSION);

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function walk(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full, base));
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out.sort();
}

function copyInto(relSource, relTarget) {
  const from = path.join(ROOT, relSource);
  if (!existsSync(from)) return false;
  const to = path.join(OUT, relTarget);
  mkdirSync(path.dirname(to), { recursive: true });
  copyFileSync(from, to);
  return true;
}

function gitCommit() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function verify() {
  const sums = path.join(OUT, "SHA256SUMS.txt");
  if (!existsSync(sums)) {
    console.error(`[release] 缺少 ${path.join("release", VERSION, "SHA256SUMS.txt")}`);
    process.exit(1);
  }
  let bad = 0;
  for (const line of readFileSync(sums, "utf8").split("\n").filter(Boolean)) {
    const [hash, rel] = line.split(/\s+/);
    const file = path.join(OUT, rel);
    if (!existsSync(file) || sha256(file) !== hash) {
      console.error(`[release] 校验失败: ${rel}`);
      bad += 1;
    }
  }
  console.log(bad === 0 ? "[release] SHA256SUMS 全部一致" : `[release] ${bad} 个文件不一致`);
  process.exit(bad === 0 ? 0 : 1);
}

if (process.argv.includes("--verify")) verify();

if (!existsSync(path.join(ROOT, "frontend/dist/assets/app.js"))) {
  console.error("[release] 缺少 frontend/dist；请先 cd frontend && npm run build");
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

const copied = [];
for (const [src, dst] of [
  ["docs/开发改造规范.md", "docs/开发改造规范.md"],
  ["docs/插件开发规范.md", "docs/插件开发规范.md"],
  ["README.md", "docs/README.md"],
  ["IMPLEMENTATION_REPORT.md", "docs/IMPLEMENTATION_REPORT.md"],
]) {
  if (copyInto(src, dst)) copied.push(dst);
}

const pkgDir = path.join(ROOT, "release/packages");
const packages = existsSync(pkgDir)
  ? readdirSync(pkgDir).filter((n) => n.endsWith(".schedpkg")).sort()
  : [];
// 归集目录是覆盖式的：源端已删掉/改名的包如果不清掉，旧包会一直留在本次发布里，
// 导致 3.3.0 的清单里混进 3.2.0 的 compare-1.0.0 与 kernel-3.2.0。这里按当前源端集合对齐。
const outPkgDir = path.join(OUT, "packages");
if (existsSync(outPkgDir)) {
  for (const name of readdirSync(outPkgDir)) {
    if (!name.endsWith(".schedpkg") || packages.includes(name)) continue;
    rmSync(path.join(outPkgDir, name), { force: true });
  }
}
for (const name of packages) {
  if (copyInto(`release/packages/${name}`, `packages/${name}`)) copied.push(`packages/${name}`);
}

// 最终制品：安装包与服务器二进制（若已构建则纳入，缺失则登记不伪造）。
const artifacts = [
  `setup-${VERSION}-x64.exe`,
  `sched-server-${VERSION}-linux-x86_64.tar.gz`,
];
for (const name of artifacts) {
  if (copyInto(`release/artifacts/${name}`, name)) copied.push(name);
}

const missing = [];
if (!existsSync(path.join(OUT, `setup-${VERSION}-x64.exe`))) {
  missing.push({
    artifact: `setup-${VERSION}-x64.exe`,
    reason: "需要 Windows Tauri/NSIS 构建环境；执行 node scripts/build-installer.mjs 后自动纳入",
  });
}
if (!existsSync(path.join(OUT, `sched-server-${VERSION}-linux-x86_64.tar.gz`))) {
  missing.push({
    artifact: `sched-server-${VERSION}-linux-x86_64.tar.gz`,
    reason: "需要 WSL/Linux + musl 工具链；执行 node scripts/build-server-linux.mjs 后自动纳入",
  });
}
missing.push({
  artifact: "source/{version}/ 与 devkit 目录",
  reason: "二者已内置于安装包（client/resources），由安装器首启释放；不在 release 目录重复摆放",
});

const buildInfo = {
  productVersion: VERSION,
  specVersion: "SPEC-3.2",
  devGuideVersion: "DEV-GUIDE-3.2",
  pluginGuideVersion: "PLUGIN-GUIDE-3.2",
  // 内核版本与产品版本是两件事：本轮只改客户端 UI，内核仍是 3.2.0，schema 未变。
  kernelVersion: kernelVersion(),
  schemaVersion: 1,
  gitCommit: gitCommit(),
  builtAt: new Date().toISOString(),
  artifacts: copied,
  missing,
  deploy: "本轮默认不部署生产服务器；如部署需用户授权并附目标环境、备份位置、版本与哈希、回滚步骤四要素",
};
writeFileSync(path.join(OUT, "BUILD_INFO.json"), `${JSON.stringify(buildInfo, null, 2)}\n`, "utf8");

const files = walk(OUT).filter((rel) => rel !== "SHA256SUMS.txt");
const lines = files.map((rel) => `${sha256(path.join(OUT, rel))}  ${rel}`);
writeFileSync(path.join(OUT, "SHA256SUMS.txt"), `${lines.join("\n")}\n`, "utf8");

console.log(`[release] ${path.relative(ROOT, OUT)} 已生成：${files.length} 个文件（产品版本 ${VERSION}，内核 ${buildInfo.kernelVersion}）`);
console.log("[release] 缺失制品已在 BUILD_INFO.json 的 missing 中登记（未伪造）");
