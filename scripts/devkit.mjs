#!/usr/bin/env node
// devkit 打包（SPEC-3.0 §9.3 / 阶段五任务 4）。
//
// 用法：
//   node scripts/devkit.mjs build [--devkit-version 2026.11] [--out <dir>] [--cache <dir>]
//
// 产出：release/artifacts/devkit-{devkitVersion}-win-x64.zip
// 内容：便携 Node、MinGit、esbuild、TypeScript、dev-env.cmd / dev-env.ps1、VERSION.json。
// 版本矩阵固定，随安装包释放到 {data_dir}/devkit/{devkitVersion}/；不写任何全局环境。
// 外部来源仅官方：nodejs.org / registry.npmjs.org / github.com/git-for-windows。

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const TOOLS = {
  node: "24.18.0",
  esbuild: "0.25.12",
  typescript: "5.9.3",
  git: "2.51.0",
};

const NODE_ZIP = `node-v${TOOLS.node}-win-x64.zip`;
const NODE_URL = `https://nodejs.org/dist/v${TOOLS.node}/${NODE_ZIP}`;
const NODE_SHASUMS_URL = `https://nodejs.org/dist/v${TOOLS.node}/SHASUMS256.txt`;
const GIT_ZIP = `MinGit-${TOOLS.git}-64-bit.zip`;
const GIT_URL = `https://github.com/git-for-windows/git/releases/download/v${TOOLS.git}.windows.1/${GIT_ZIP}`;

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")
    ? process.argv[i + 1]
    : undefined;
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

async function download(url, dest) {
  if (existsSync(dest) && statSync(dest).size > 0) {
    console.log(`cache hit: ${path.basename(dest)}`);
    return;
  }
  console.log(`download: ${url}`);
  mkdirSync(path.dirname(dest), { recursive: true });
  try {
    const resp = await fetch(url, { redirect: "follow" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    writeFileSync(dest, Buffer.from(await resp.arrayBuffer()));
  } catch (e) {
    // Node fetch 在部分网络环境下 TLS 握手失败；Windows 上用系统代理的
    // PowerShell 作为等价下载通道（仍是同一官方 URL）。
    if (process.platform !== "win32") throw e;
    console.log(`  fetch failed (${e.message}); retry via PowerShell`);
    execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Invoke-WebRequest -Uri '${url}' -OutFile '${dest}' -UseBasicParsing -MaximumRedirection 5`,
      ],
      { stdio: "inherit" },
    );
  }
  console.log(`  saved ${statSync(dest).size} bytes`);
}

async function verifyNodeChecksum(zip, cacheDir) {
  const sumsPath = path.join(cacheDir, `SHASUMS256-${TOOLS.node}.txt`);
  await download(NODE_SHASUMS_URL, sumsPath);
  const line = readFileSync(sumsPath, "utf8")
    .split(/\r?\n/)
    .find((l) => l.trim().endsWith(` ${NODE_ZIP}`));
  if (!line) throw new Error(`SHASUMS256 中找不到 ${NODE_ZIP}`);
  const expected = line.trim().split(/\s+/)[0];
  const actual = sha256(zip);
  if (expected !== actual) throw new Error(`Node 校验失败：expected ${expected}, actual ${actual}`);
  return actual;
}

function untar(archive, dest) {
  mkdirSync(dest, { recursive: true });
  execFileSync("tar", ["-xf", archive, "-C", dest], { stdio: "inherit" });
}

function runNpm(args, cwd) {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  execFileSync(npm, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
}

async function build() {
  const devkitVersion = arg("--devkit-version") ?? "2026.11";
  const outDir = path.resolve(arg("--out") ?? path.join(ROOT, "release", "artifacts"));
  const cacheDir = path.resolve(arg("--cache") ?? path.join(ROOT, "release", "devkit-cache"));
  const stage = path.join(ROOT, "release", "devkit", devkitVersion);

  mkdirSync(cacheDir, { recursive: true });
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });

  // Node
  const nodeZip = path.join(cacheDir, NODE_ZIP);
  await download(NODE_URL, nodeZip);
  const nodeSha = await verifyNodeChecksum(nodeZip, cacheDir);
  const nodeTmp = path.join(stage, "_node");
  untar(nodeZip, nodeTmp);
  renameSync(path.join(nodeTmp, `node-v${TOOLS.node}-win-x64`), path.join(stage, "node"));
  rmSync(nodeTmp, { recursive: true, force: true });

  // Git（MinGit，便携）
  const gitZip = path.join(cacheDir, GIT_ZIP);
  await download(GIT_URL, gitZip);
  const gitSha = sha256(gitZip);
  untar(gitZip, path.join(stage, "git"));

  // esbuild + TypeScript（npm 官方 registry，无全局安装）
  const toolsDir = path.join(stage, "tools");
  mkdirSync(toolsDir, { recursive: true });
  writeFileSync(
    path.join(toolsDir, "package.json"),
    JSON.stringify({ name: "sched-devkit-tools", private: true, version: "1.0.0" }, null, 2) + "\n",
  );
  runNpm(
    ["install", "--no-audit", "--no-fund", "--no-package-lock", `esbuild@${TOOLS.esbuild}`, `typescript@${TOOLS.typescript}`],
    toolsDir,
  );

  // 本地 PATH 启动脚本（不修改全局环境）
  writeFileSync(
    path.join(stage, "dev-env.cmd"),
    [
      "@echo off",
      "rem 课表比对系统 devkit：仅本窗口内设置 PATH（§9.3），不写全局环境。",
      'set "DEVKIT_ROOT=%~dp0"',
      'set "PATH=%DEVKIT_ROOT%node;%DEVKIT_ROOT%git\\cmd;%DEVKIT_ROOT%tools\\node_modules\\.bin;%PATH%"',
      `echo devkit ready: node ${TOOLS.node} / esbuild ${TOOLS.esbuild} / tsc ${TOOLS.typescript} / git ${TOOLS.git}`,
      "cmd /k",
    ].join("\r\n") + "\r\n",
  );
  writeFileSync(
    path.join(stage, "dev-env.ps1"),
    [
      "$root = Split-Path -Parent $MyInvocation.MyCommand.Path",
      '$env:PATH = "$root\\node;$root\\git\\cmd;$root\\tools\\node_modules\\.bin;$env:PATH"',
      `Write-Host "devkit ready: node ${TOOLS.node} / esbuild ${TOOLS.esbuild} / tsc ${TOOLS.typescript} / git ${TOOLS.git}"`,
    ].join("\r\n") + "\r\n",
  );
  writeFileSync(
    path.join(stage, "VERSION.json"),
    JSON.stringify(
      {
        devkitVersion,
        os: "windows",
        arch: "x64",
        tools: {
          node: { version: TOOLS.node, source: NODE_URL, sha256: nodeSha },
          git: { version: TOOLS.git, source: GIT_URL, sha256: gitSha },
          esbuild: { version: TOOLS.esbuild, source: "https://registry.npmjs.org/esbuild" },
          typescript: { version: TOOLS.typescript, source: "https://registry.npmjs.org/typescript" },
        },
      },
      null,
      2,
    ) + "\n",
  );
  writeFileSync(
    path.join(stage, "README.md"),
    [
      "# 课表比对系统 devkit",
      "",
      "便携开发工具链，随安装包释放到 `{data_dir}/devkit/" + devkitVersion + "/`，不修改任何全局环境。",
      "",
      "- 双击 `dev-env.cmd`（或运行 `dev-env.ps1`）进入带本地 PATH 的构建环境。",
      "- 版本矩阵：Node " + TOOLS.node + "、esbuild " + TOOLS.esbuild + "、TypeScript " + TOOLS.typescript + "、Git " + TOOLS.git + "。",
      "- 构建：`npm run build`（前端）；`cargo build --release`（内核，需 Rust 工具链）。",
      "",
    ].join("\n"),
  );

  mkdirSync(outDir, { recursive: true });
  const zipPath = path.join(outDir, `devkit-${devkitVersion}-win-x64.zip`);
  rmSync(zipPath, { force: true });
  execFileSync("tar", ["-a", "-cf", zipPath, "-C", stage, "."], { stdio: "inherit" });
  console.log(`devkit -> ${zipPath} (${(statSync(zipPath).size / 1024 / 1024).toFixed(1)} MB)`);
  console.log(`staged  -> ${stage}`);
}

build().catch((e) => {
  console.error(`ERROR ${e.message}`);
  process.exit(1);
});
