# 用法: source scripts/dev-env.sh
# 便携工具链环境：Rust + MSYS2 mingw-w64 全部在项目内，零全局环境改动（9.3 精神）
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT_WIN="$(cygpath -m "$ROOT")"
export CARGO_HOME="$ROOT/.toolchain/cargo"
export RUSTUP_HOME="$ROOT/.toolchain/rustup"
# 真实 mingw-w64 GCC（MSYS2 官方包，SHA256+GPG 已验证）。
# 关键 quirk（实测）：cc1 动态依赖同目录 DLL，mingw64/bin 必须在 PATH 且用反斜杠 Windows 形式，
# 否则 gcc 静默 exit 1；rustc raw-dylib 也经 PATH 找 dlltool。
export PATH="$(cygpath -w "$ROOT/.toolchain/mingw64/bin"):$CARGO_HOME/bin:$PATH"
export CC_x86_64_pc_windows_gnu="$ROOT_WIN/.toolchain/mingw64/bin/gcc.exe"
export AR_x86_64_pc_windows_gnu="$ROOT_WIN/.toolchain/mingw64/bin/ar.exe"
export RUSTFLAGS="-C dlltool=$ROOT_WIN/.toolchain/mingw64/bin/dlltool.exe"