# 课表比对系统（SPEC-3.0）

6 人熟人玩具项目。一切皆插件；Rust 内核 + Tauri 2 客户端 + headless 服务器。

- 执行规格：`课表比对系统_执行规格_V3.md`（SPEC-3.0 / DEV-GUIDE-3.0 / PLUGIN-GUIDE-3.0）
- 实施记录与阶段门禁：`IMPLEMENTATION_REPORT.md`
- 开发环境：`source scripts/dev-env.sh`（便携 Rust 工具链，位于 `.toolchain/`，不改全局环境）

构建与测试：

```sh
source scripts/dev-env.sh
cargo test --workspace
```