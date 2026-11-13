# IMPLEMENTATION_REPORT — 课表比对系统

- specVersion: SPEC-3.0
- devGuideVersion: DEV-GUIDE-3.0
- pluginGuideVersion: PLUGIN-GUIDE-3.0
- 内核版本起点: 3.0.0
- 项目根: `E:\qodercli\sched-v3`
- 启动日期: 2026-11-13

---

## 0. 启动协议执行记录（spec 0.1）

1. 已完整读取《课表比对系统_执行规格_V3.md》第 0～12 节，无跳节。
2. 本文件为 0.1 要求的实施报告，含决策表要点复述如下。
3. 按第 10 节阶段顺序实施，遵守 0.3 阶段门禁（每阶段末暂停等用户确认）。
4. 第 11 节验收自检随阶段推进逐项记录于本文件。

### 第 1 节决策表要点复述（证明已读）

1. **定位**：6 人熟人玩具项目，QQ 群衍生生态，空白启动不预置数据。
2. **架构总纲**：一切皆插件；界面完全本地渲染；用户间只交换轻量数据。
3. **客户端**：Tauri 2（Rust 内核 + webview HTML/TS），仅 Windows 安装包；core/platform 分层保留 macOS/手机迁移可能。
4. **服务器**：固定公网 IP 的 Linux 主机；同一份 Rust 内核编译 headless 二进制；systemd 自启与崩溃重启。
5. **数据库**：SQLite 单文件 WAL；每日在线备份保留最近 7 份。
6. **网络**：直连 `https://<IP>:<高位端口>`；自签证书 + 安装包内置指纹；无域名；失败手动处理。
7. **流量预算**：公网出站 ≤ 2GiB/月，轮询节奏与压缩按此设计。
8. **认证**：用户名全局唯一（仅过滤控制字符，1～64，NFC 比较）+ 全环境统一固定密码（`.env`，库只存 Argon2id 哈希）；管理员手动建号，无注册无邀请码。
9. **Agent**：用户名+固定密码登录，与用户完全同权，无独立 token/scope。
10. **课表可见性**：默认全公开，6 人互看可留言。
11. **感想**：某天某节课唯一；可访问课表即可见可回复。
12. **留言**：感想区/留言区双板块；逻辑无限层级，视觉最多 3 层，更深扁平"回复 @某用户"。
13. **比对**：2～6 人，真实分钟区间，客户端本地计算；无课表 ≠ 空闲。
14. **PDF**：本地真实解析文本层 + 手工校正；失败不伪造；原文件不出本机。
15. **计算归属**：比对/PDF 全在客户端；服务器只存结构化数据。
16. **同步**：拉式+游标；服务器权威；写在线直连；无离线合并；schema 只增不改。
17. **分发**：插件包/系统包经 QQ 群手动分发；包规范由第 7 节垄断定义，`GET /api/dev-guide` 免认证公开。
18. **首次接触**：QQ 群安装包本地安装；服务器不托管任何页面。
19. **版本控制**：真实 Git；回滚用 revert，不重写历史。
20. **投票**：仅系统级更新触发；选民快照 2/3 向上取整达到即过；记名全公开；记录复制到每台机器；通过后手动取包安装，无自动部署。
21. **内核闭源**：内核二进制分发；前端与插件源码随系统包完整公开。
22. **数据迁移**：服务器全部状态 = SQLite + 证书 + 配置；备份自包含，拷走即迁移。

### 启动决策记录（spec 未覆盖、经用户确认）

- 项目根目录：`E:\qodercli\sched-v3`（用户选定）。
- Rust 工具链：项目内便携安装（`.toolchain/`，CARGO_HOME/RUSTUP_HOME 均在项目内，`--no-modify-path`，不改全局环境；用户选定）。
- 用户授权：所需工具链与技术栈按需安装（2026-11-13）。
- D 盘「课表比对系统-Agent执行包-V2」为旧规格 Node 实现，保持不动；V3 全新实现。
- URL 纪律（用户常设指令）：一切下载仅用与任务目标一致的官方来源，严禁 routify 等代理替换；每次调用重新核对。

### 主 Agent 架构决策（ADR-MAIN）

- **ADR-MAIN-1 core 模块划分**：`types`（数据类型）、`validate`（schema 校验器）、`time`（时间与课表）、`governance`（治理）、`discussion`（讨论）、`identity`（用户名）、`compare`（比对）。`lib.rs` 由主 Agent 维护，子 Agent 各拥有独立模块文件，避免并行写冲突。
- **ADR-MAIN-2 测试布局**：core 单元测试一律放 `core/tests/*.rs`（集成测试目录）；`core/src` 内禁止 `#[cfg(test)]`——满足验收 13「core 无平台 API 与 #[cfg]（grep 验证）」。
- **ADR-MAIN-3 JSON 约定**：记录 payload 字段名 snake_case 与表列名一致；布尔在 JSON 为 true/false（SQLite 存储层映射 INTEGER 0/1）；时间戳 ISO 8601 UTC 文本；ID 为 UUID 文本；钟点 `HH:mm` 文本；计算一律分钟整数，禁止浮点小时。
- **ADR-MAIN-4 core 依赖**：`serde` + `serde_json` + `unicode-normalization`（用户名 NFC）+ `chrono`（default-features=false，仅 std，无 clock——纯日期计算）；均为纯计算 crate，无平台 API；无 rand/uuid；当前时间与随机源作参数注入（3.3、8.1）。
- **ADR-MAIN-5 阶段一工具链 target**：`stable-x86_64-pc-windows-gnu`（自带链接器，免 VS 依赖，便携）；后续阶段如需 MSVC/VS Build Tools 在阶段门禁另行决策。

---

## 阶段一：骨架与 core 纯函数库（完成，门禁待用户确认）

任务对照（spec 第 10 节阶段一）：

| # | 任务 | 执行者 | 状态 |
|---|---|---|---|
| 1 | cargo workspace 初始化 | 主 | 完成 8835ee5 |
| 2 | core 数据类型与 schema 校验器 | 子 A | 完成 900013e（general-purpose 子代理；module-implementer 被配置禁用） |
| 3 | core 时间与课表纯函数 | 子 B | 完成 e961aff（worktree phase1/unit-b） |
| 4 | core 治理纯函数 | 子 C | 完成 e588f0d（worktree phase1/unit-c） |
| 5 | core 讨论纯函数 | 子 D | 完成 2322d63（worktree phase1/unit-d） |
| 6 | 用户名 + 比对纯函数 + 黄金夹具 | 子 E | 完成 5068d74（worktree phase1/unit-e） |
| 7 | 集成：全部测试 + 夹具通过 | 主 | 完成 c78ff65（octopus 合并）+ 门禁提交 |

### 阶段一门禁报告

**已实现内容**

- 工程骨架：cargo workspace（core/platform/server/client）、frontend、plugins/builtin（5 插件）、fixtures、scripts、docs、tests；真实 Git；便携工具链 `.toolchain/`（rustc/cargo 1.100.0，x86_64-pc-windows-gnu，--no-modify-path）；`scripts/dev-env.sh`。
- `core/src/types.rs`：SCHEMA_VERSION=1；18 实体类型 + 8 CHECK 枚举；snake_case JSON；未知字段忽略（ADR-7）。
- `core/src/validate.rs`：validate_record(entity, payload) 18 实体结构级校验，全量收集错误，稳定错误码。
- `core/src/time.rs`：parse_hhmm、validate_time_config、resolve_entry_interval、calculate_durations（elapsed 含课间 / teaching 为覆盖节次之和）、clone_time_config。
- `core/src/governance.rs`：compute_threshold（ceil 2n/3）、tally_votes、can_transition_proposal、validate_vote、validate_proposal_mutation。
- `core/src/discussion.rs`：resolve_entry_date、validate_reflection_target、upsert_reflection_for_entry、authorize_discussion_action（权限矩阵全覆盖）、build_message_threads（循环/跨课程/孤儿报告）、project_message_for_viewer、build_discussion_view_model（双板块 + 视觉 3 层扁平）、analyze_discussion_impact（影响矩阵 7 行 + 歧义阻断）、propose_entry_mappings、retarget_reflection。
- `core/src/identity.rs`：normalize_username（控制字符过滤 + NFC）、validate_username（1..=64）。
- `core/src/compare.rs`：to_minute_intervals、merge_intervals、find_pairwise_conflicts、find_common_busy、find_common_free、build_timeline_segments；半开区间、正时长交集、source_entry_ids 可回溯。
- `fixtures/compare/`：5 个黄金夹具（三人异构配置 / 08:45 边界相邻 / 补集+阈值过滤 / 无数据 vs 当天无课 / 重叠合并回溯），阶段四前端 TS 将跑同一批。

**测试结果**

- `cargo test --workspace`：**160 passed / 0 failed**（types 22、validate 19、time 24、governance 26、discussion 51、compare 12、identity 6）。
- 5 个黄金夹具全过（include_str! 编译期嵌入，零运行时 IO）。
- 验收 13 grep：core/src 无 `#[cfg]`、std::fs/net/env、SystemTime/Utc::now、绝对路径——零命中。
- 环境：Windows x86_64，rustc 1.100.0 GNU，debug profile；性能预算（9.6）本阶段不适用（无 UI）。

**主 Agent 裁决记录（子代理上报事项）**

- ADR-MAIN-6：plugin_records JSON 键 `devGuideVersion`（spec §4.2 字面优先于通用 snake_case 约定；该表为 manifest §7.3 的本地镜像）。
- ADR-MAIN-7：schedule_entries start/end_slot_no 收紧 1..=30（与 time_slots.slot_no CHECK 一致）。
- ADR-MAIN-8：无数据参与者不参与比对计算；no_data_user_ids 由上层记录并在 UI 标"无数据"；有课表当天无课 = 真实空闲。
- ADR-MAIN-9：两两冲突 user_a/user_b 按 user_id 字典序归一；合并 source_entry_ids 字典序去重——输出与输入顺序无关，保证跨语言夹具确定性。
- 批准实现选择：B（weekday 越界报错、同日序号断档只报首个断点）；C（threshold 整数式 (2n+2)/3、治理复用 CONSTRAINT_VIOLATION 错误码）；D（governance_granted 注入位——授权产生属阶段二服务器；相似度常量仅建议不自动决定；retarget 置空 current_entry_revision_id 由写路径回填；歧义映射 → Detached + blocks_auto_publish）；E（NFC 而非 NFKC——spec §4.1 字面；空参与者列表防御语义）。
- DEFAULT 列（revoked/is_current/depth/cursor）在 v1 payload 必填：服务器恒发完整记录。

**下一阶段要点（阶段二：服务器模式）**

- 主：axum + rustls（rcgen 自签证书）+ rusqlite（WAL、busy_timeout）；迁移脚本；`.env` 加载。
- 子 A 身份端点（login/logout、会话令牌哈希、login_events、管理员建号/启停/吊销会话）；子 B 课表写路径（事务内校验 + change_log + 幂等键 + 乐观锁 409）；子 C 讨论写路径（权限矩阵服务器端强制）；子 D 治理写路径（选民快照）；子 E 同步读路径（hello/sync gzip 极小响应/sync/stats、草稿例外）。
- 主：`GET /api/dev-guide` 免认证 + 每日备份 + systemd unit 与部署文档 + 端到端集成测试。
- 预先决策点：服务器新依赖经官方 crates.io 引入；Linux x86_64 正式产物需交叉编译工具链（阶段二在 Windows GNU 上开发测试，交叉编译方案在阶段五门禁另行报告）。

**门禁状态：用户已确认（2026-11-13），进入阶段二。**

---

## 阶段二：服务器模式（进行中）

任务对照（spec 第 10 节阶段二）：

| # | 任务 | 执行者 | 状态 |
|---|---|---|---|
| 1 | server 基座：axum + rustls + rusqlite、迁移、.env | 主 | 进行中 |
| 2 | 身份端点 | 子 A | 待委派（依赖基座） |
| 3 | 课表写路径 | 子 B | 待委派（依赖基座） |
| 4 | 讨论写路径 | 子 C | 待委派（依赖基座） |
| 5 | 治理写路径 | 子 D | 待委派（依赖基座） |
| 6 | 同步读路径 | 子 E | 待委派（依赖基座） |
| 7 | dev-guide + 每日备份 + systemd + 端到端集成 | 主 | 待执行 |

### 主 Agent 架构决策（阶段二）

- ADR-MAIN-10：服务器基础设施表 `idempotency_keys(user_id, key, response, created_at)` 承载 §5.4 幂等去重；属内核同步基础设施（同 change_log），非共享业务数据类型，不违反 ADR-1，不同步。
- ADR-MAIN-11：单 rusqlite 连接 + Arc<Mutex>（WAL、busy_timeout）；6 人规模毫秒级事务，不引连接池；bundled SQLite 免系统依赖。
- ADR-MAIN-12：会话传输仅 HttpOnly Cookie（spec §4.1 字面）；Agent 同通道；不发明 Bearer 端点。
- ADR-MAIN-13：`GET /api/dev-guide` 返回 JSON `{devGuideVersion, pluginGuideVersion, devGuide, pluginGuide}`（两份 Markdown 全文 + 版本号）。
- ADR-MAIN-14：布尔列存储 INTEGER 0/1，同步 payload 经 db 层映射为 JSON true/false（sessions.revoked、schedules.is_current）；change_log.payload 列按 JSON 解析。
- ADR-MAIN-15：requestId 由中间件生成 UUID，错误响应统一注入；成功响应不强制。
- ADR-MAIN-16：便携 GNU 工具链 C 编译方案（Windows 开发机，经两轮 download agent 获取并验证）：rust 自带 mingw gcc/dlltool 均为残包装；zig 0.17.1 方案多轮失败（UBSan 插桩、CRT/线程模型与 rust self-contained mingw 混链启动崩溃、zig 链接器 sysroot 不兼容），放弃。最终采用 **MSYS2 官方 mingw-w64 GCC 16.2.0**（repo.msys2.org 直连 ~55KB/s，按官方镜像列表改用 TUNA 镜像 5.3MB/s；19 包依赖闭包由官方 mingw64.db DEPENDS 递归解析；**SHA256 19/19 与官方 db 匹配 + GPG 签名 19/19 GOODSIG**，msys2-keyring 验证）：CC/AR 指向 `.toolchain/mingw64/bin/gcc.exe|ar.exe`，dlltool 经 `-C dlltool` 显式指定；gcc/ar/dlltool/hello 编译运行实测通过。关键 quirk：mingw64/bin 必须以反斜杠 Windows 形式入 PATH（cc1 依赖同目录 DLL，缺失时 gcc 静默 exit 1）。TLS 加密栈统一 ring：rcgen `default-features=false, features=["ring","pem"]`；axum-server `tls-rustls-no-provider` + main 安装 ring provider，避免 aws-lc-rs 的 cmake/NASM 依赖。全部经 `scripts/dev-env.sh` 注入，零全局环境改动。

---

## 第 11 节验收自检累计

- 第 12 项（部分）：Rust 侧纯函数测试与黄金夹具全过（160 测试 + 5 夹具）；前端侧跑同一批夹具待阶段四。
- 第 13 项（部分）：core 无平台 API 与 #[cfg] grep 验证通过；平台能力清单驱动 UI 显隐待阶段三。