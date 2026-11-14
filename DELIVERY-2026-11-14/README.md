# 交付包索引 · 课表比对系统 V3 架构/代码/测试评审

生成时间：2026-11-14（静态评审，未运行测试、未构建、未访问真实云服务器）
交付目录：`E:/sched-v3/DELIVERY-2026-11-14/`

## 1. 本包包含什么

本文件夹汇总了**用户交付的输入材料**与**本次评审产出的文档**，全部为可直接查阅的静态文件。

### 1.1 用户交付的输入（原始 / 参考）

| 文件 | 来源路径 | 用途 |
|---|---|---|
| `课表比对系统_执行规格_V3.md` | `E:/课表比对系统_执行规格_V3.md` | 执行规格，评审的权威依据（架构约束、验收条款） |
| `HANDOVER.md` | `E:/sched-v3/HANDOVER.md` | 上一版交接/审计报告，本次评审的起点 |
| `audit-package.zip` | `E:/sched-v3/audit-package.zip` | 参考审计包（含 `AUDIT_FINDINGS.md` / `PACKAGE_README.md`），用于交叉核对，非权威结论 |

### 1.2 本次评审产出（由本会话生成）

| 文件 | 主题 | 核心内容 |
|---|---|---|
| `ARCHITECTURE_REVIEW.md` | 架构建议 | 7 项架构改进：插件加载闭环、重同步影子库、schema 迁移、备份解耦、安装事务边界、发布可追溯性 |
| `CODE_REVIEW.md` | Code Review | 16 项分级缺陷（P0/P1/P2），含源码路径、影响、修复方案、必补测试及修复批次 |
| `TEST_STRATEGY.md` | 测试建议 | L0–L6 六层测试体系、30+ 优先用例、CI/发布门禁、验收矩阵模板 |

## 2. 未复制进本包的大体量项（按路径引用）

以下项体量较大（含 `target/`、`node_modules` 等构建产物），未整棵复制；评审时已通过原路径只读访问。

- 源码树：`E:/sched-v3/`（core / server / client / frontend / plugins / scripts / tests）
- 安装测试实例：`E:/sched-rel-test/`（离线安装与运行证据，静态查阅）
- 审计包解压目录：`E:/sched-v3/audit-package/`（若需查看解压后的 `AUDIT_FINDINGS.md` 等）

> 复现评审时，请保证上述路径与 `audit-package.zip` 内版本一致；如源码已更新，本包结论需重新核对。

## 3. 评审方法与边界

- **方法**：对照执行规格，逐文件静态阅读 `core/server/client/frontend/plugins` 关键实现、测试与发布脚本；与 `HANDOVER.md` 及 `audit-package` 交叉核对，纠正其中的偏差（如登录限流违背 ADR-10、schema 兼容表述过强）。
- **边界**：未执行 `cargo test` / 前端测试、未做真实构建、未访问真实云服务器、未运行干净 Windows VM 安装。所有结论标注为静态检查或推断，发布门禁类建议需由负责人实际执行验证。
- **结论可信度分级**（见各文档）：`[已复跑]` / `[静态检查]` / `[历史报告]` / `[推断]` / `[待裁决]`。

## 4. 三份产出文档的关系

- `ARCHITECTURE_REVIEW.md` 给出"为什么这样改"与设计演进；
- `CODE_REVIEW.md` 给出"具体哪行代码有问题、怎么改"；
- `TEST_STRATEGY.md` 给出"怎么证明改对了、怎么守住不回归"。
- 三者按 `A1–A7`（架构）、`CR-01–CR-16`（代码）、`T-L0–T-L6`（测试）编号互相引用。

## 5. 最高优先结论（摘要）

1. **第三方插件"装而不用"**（架构 A1 / 代码 CR-01）：`.schedpkg` 可安装成功并显示 `enabled`，但前端从未动态加载执行，ADR-1 与 §4.6 的第三方插件能力实际不可用。**P0**。
2. **全量重同步先清空本地缓存**（架构 A2）：`client/src/sync_engine.rs` 在拿到网络响应前 `mirror.reset()`，401/断网/中断会留下空缓存，破坏离线可读。**P1**。
3. **无数据库迁移机制**（架构 A3）：`server/src/db.rs` 仅 `CREATE TABLE IF NOT EXISTS`，新增列不会落到既有库。**P1**。
4. **备份持锁/同日覆盖/首次等 24h**（架构 A4 / 代码 CR-06）：备份过程持有全局 DB Mutex，风险高。**P1**。
5. **测试数量够但顶层链路与故障场景不足**（测试 T-L4/L5/L6）：需补真实 Tauri 端到端、干净 VM、崩溃恢复与并发幂等矩阵。

## 6. 使用建议

- 接手人先读 `README.md` → `HANDOVER.md` 的发布状态与阻塞清单 → `ARCHITECTURE_REVIEW.md` → `CODE_REVIEW.md` → `TEST_STRATEGY.md`。
- 修复按 `CODE_REVIEW.md` 的"修复批次"推进，每批配 `TEST_STRATEGY.md` 对应用例。
- 发布前以 `TEST_STRATEGY.md` 的"发布门禁"逐项验证（同 commit 重建哈希一致、备份连续自然日可恢复、干净 VM 离线安装）。
