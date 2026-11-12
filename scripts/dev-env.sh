# 用法: source scripts/dev-env.sh
# 便携工具链环境：CARGO_HOME/RUSTUP_HOME 均在项目内，不改全局环境（9.3 精神）
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export CARGO_HOME="$ROOT/.toolchain/cargo"
export RUSTUP_HOME="$ROOT/.toolchain/rustup"
export PATH="$CARGO_HOME/bin:$PATH"