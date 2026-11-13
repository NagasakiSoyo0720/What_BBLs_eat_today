#!/usr/bin/env node
// Linux 服务器二进制构建（SPEC-3.0 §3.2/§9.1 / 阶段五任务 3）。
//
// 用法：node scripts/build-server-linux.mjs
//
// 在 WSL Ubuntu 内用 musl 静态目标构建 sched-server（glibc 无关，可直接部署到
// 任意 x86_64 Linux）。产物：release/artifacts/sched-server-{version}-linux-x86_64.tar.gz
// 含二进制、systemd unit 与部署文档。
//
// 前置：WSL 内已安装 Rust（x86_64-unknown-linux-musl 目标）与 musl-tools。
// 构建在 WSL 家目录的 CARGO_TARGET_DIR 内，不写项目 target/。

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DISTRO = process.env.SCHED_WSL_DISTRO ?? "Ubuntu";

function version() {
  const text = readFileSync(path.join(ROOT, "Cargo.toml"), "utf8");
  const m = /\[workspace\.package\][\s\S]*?version\s*=\s*"([^"]+)"/.exec(text);
  if (!m) throw new Error("无法读取 workspace 版本");
  return m[1];
}

const ver = version();
// 单参数调用 .sh 脚本：避免把多行脚本塞进 wsl bash -lc（换行会被折叠）。
execFileSync(
  "wsl",
  ["-d", DISTRO, "--", "bash", "/mnt/e/sched-v3/scripts/build-server-linux.sh", ver],
  { stdio: "inherit" },
);

const artifact = path.join(ROOT, "release", "artifacts", `sched-server-${ver}-linux-x86_64.tar.gz`);
if (!existsSync(artifact)) throw new Error(`产物未生成：${artifact}`);
console.log(`server -> ${artifact}`);
