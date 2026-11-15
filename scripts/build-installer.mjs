#!/usr/bin/env node
// Windows 一体安装包构建（SPEC-3.0 §9.2/§9.3 / 阶段五任务 3）。
//
// 用法：node scripts/build-installer.mjs
//
// 步骤：前端构建 → 打 system 包 → 把 system 包与 devkit 放入 client/resources
//      → tauri build（附加 installer 配置，内置资源）→ 产物拷到 release/artifacts。
// 依赖：cargo-tauri 已安装在项目内 .toolchain；devkit zip 由 scripts/devkit.mjs 生成。

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CARGO_HOME = path.join(ROOT, ".toolchain", "cargo");
const RUSTUP_HOME = path.join(ROOT, ".toolchain", "rustup");
const DEVKIT_VERSION = "2026.11";

// §9.2/ADR-13：安装包内置服务器地址与证书指纹（可由环境变量覆盖，不写死在代码里）。
const DEFAULTS = JSON.parse(
  readFileSync(path.join(ROOT, "scripts", "release-defaults.json"), "utf8"),
);

function version() {
  const text = readFileSync(path.join(ROOT, "Cargo.toml"), "utf8");
  const m = /\[workspace\.package\][\s\S]*?version\s*=\s*"([^"]+)"/.exec(text);
  if (!m) throw new Error("无法读取 workspace 版本");
  return m[1];
}

function run(cmd, args, cwd) {
  console.log(`> ${cmd} ${args.join(" ")}`);
  execFileSync(cmd, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: {
      ...process.env,
      CARGO_HOME,
      RUSTUP_HOME,
      SCHED_DEFAULT_SERVER_URL:
        process.env.SCHED_DEFAULT_SERVER_URL ?? DEFAULTS.serverUrl,
      SCHED_DEFAULT_CERT_FINGERPRINT:
        process.env.SCHED_DEFAULT_CERT_FINGERPRINT ?? DEFAULTS.certFingerprint,
      PATH: `${path.join(CARGO_HOME, "bin")};${process.env.PATH}`,
    },
  });
}

const ver = version();

// 1. 前端
run(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build"], path.join(ROOT, "frontend"));

// 2. system 包（自身源码快照）
run(process.execPath, [path.join(ROOT, "scripts", "pack-schedpkg.mjs"), "system"], ROOT);
const systemPkg = path.join(ROOT, "release", "packages", `kernel-${ver}.system.schedpkg`);
if (!existsSync(systemPkg)) throw new Error(`system 包未生成：${systemPkg}`);

// 3. devkit
const devkitZip = path.join(ROOT, "release", "artifacts", `devkit-${DEVKIT_VERSION}-win-x64.zip`);
if (!existsSync(devkitZip)) {
  throw new Error(`缺少 devkit：${devkitZip}\n先运行 node scripts/devkit.mjs build`);
}

// 4. 资源目录（gitignored；tauri.installer.conf.json 引用）
const resDir = path.join(ROOT, "client", "resources");
mkdirSync(resDir, { recursive: true });
copyFileSync(systemPkg, path.join(resDir, "system.schedpkg"));
copyFileSync(devkitZip, path.join(resDir, "devkit.zip"));

// 5. tauri 打包
run(
  path.join(CARGO_HOME, "bin", process.platform === "win32" ? "cargo-tauri.exe" : "cargo-tauri"),
  ["build", "--config", "tauri.installer.conf.json"],
  path.join(ROOT, "client"),
);

// 6. 归位为 release 命名（必须按本次版本精确匹配，避免误取旧版本产物）
const bundleDir = path.join(ROOT, "target", "release", "bundle", "nsis");
const expected = `sched-client_${ver}_x64-setup.exe`;
const candidates = readdirSync(bundleDir).filter((n) => n.endsWith("-setup.exe"));
const produced = candidates.includes(expected)
  ? expected
  : candidates
      .map((n) => ({ n, t: statSync(path.join(bundleDir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t)[0]?.n;
if (!produced) throw new Error(`未找到 NSIS 安装包：${bundleDir}`);
const artifacts = path.join(ROOT, "release", "artifacts");
mkdirSync(artifacts, { recursive: true });
const target = path.join(artifacts, `setup-${ver}-x64.exe`);
rmSync(target, { force: true });
copyFileSync(path.join(bundleDir, produced), target);
console.log(`installer -> ${target} (from ${produced})`);
