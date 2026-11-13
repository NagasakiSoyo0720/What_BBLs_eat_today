#!/usr/bin/env bash
# Linux 服务器二进制构建（由 scripts/build-server-linux.mjs 在 WSL 内调用）。
# 用法：bash scripts/build-server-linux.sh 3.0.0
set -u

VERSION="${1:?usage: build-server-linux.sh <version>}"
export HOME="$(getent passwd "$(id -u)" | cut -d: -f6)"
# 不继承 Windows PATH（WSLENV 转换后含空格，export 会失败）。
export PATH="$HOME/.cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export CC_x86_64_unknown_linux_musl=musl-gcc
export CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER=musl-gcc
export CARGO_TARGET_DIR="$HOME/sched-target"

set -e
cd /mnt/e/sched-v3
cargo build --release -p sched-server --target x86_64-unknown-linux-musl

stage="/tmp/sched-server-${VERSION}"
rm -rf "$stage"
mkdir -p "$stage"
cp "$CARGO_TARGET_DIR/x86_64-unknown-linux-musl/release/sched-server" "$stage/"
cp scripts/sched-server.service "$stage/"
cp docs/部署.md "$stage/"

mkdir -p release/artifacts
tar -czf "release/artifacts/sched-server-${VERSION}-linux-x86_64.tar.gz" -C "$stage" .
tar -tzf "release/artifacts/sched-server-${VERSION}-linux-x86_64.tar.gz"
