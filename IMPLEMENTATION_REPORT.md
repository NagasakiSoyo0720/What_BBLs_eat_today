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

## 阶段二：服务器模式（完成，门禁待用户确认）

任务对照（spec 第 10 节阶段二）：

| # | 任务 | 执行者 | 状态 |
|---|---|---|---|
| 1 | server 基座：axum + rustls + rusqlite、迁移、.env | 主 | 完成 4d5872b |
| 2 | 身份端点 | 子 A | 完成 34293e3（17 测试） |
| 3 | 课表写路径 | 子 B | 完成 92b5444（17 测试） |
| 4 | 讨论写路径 | 子 C | 完成 5cb9d1c（21 测试） |
| 5 | 治理写路径 | 子 D | 完成 61c0abb（13 测试） |
| 6 | 同步读路径 | 子 E | 完成 cef873a（13 测试） |
| 7 | dev-guide + 每日备份 + systemd + 端到端集成 | 主 | 完成（基座含 dev-guide/备份/unit/部署文档；e2e 2 测试） |

子代理模型：A/D 继承主会话；B/C/E 按用户指令改用 dfmodel（DeepSeek-V4.1-Flash）+ effort medium（用户设置 agents.overrides.general-purpose）。

### 主 Agent 架构决策（阶段二）

- ADR-MAIN-10：服务器基础设施表 `idempotency_keys(user_id, key, response, created_at)` 承载 §5.4 幂等去重；属内核同步基础设施（同 change_log），非共享业务数据类型，不违反 ADR-1，不同步。
- ADR-MAIN-11：单 rusqlite 连接 + Arc<Mutex>（WAL、busy_timeout）；6 人规模毫秒级事务，不引连接池；bundled SQLite 免系统依赖。
- ADR-MAIN-12：会话传输仅 HttpOnly Cookie（spec §4.1 字面）；Agent 同通道；不发明 Bearer 端点。
- ADR-MAIN-13：`GET /api/dev-guide` 返回 JSON `{devGuideVersion, pluginGuideVersion, devGuide, pluginGuide}`（两份 Markdown 全文 + 版本号）。
- ADR-MAIN-14：布尔列存储 INTEGER 0/1，同步 payload 经 db 层映射为 JSON true/false（sessions.revoked、schedules.is_current）；change_log.payload 列按 JSON 解析。
- ADR-MAIN-15：requestId 由中间件生成 UUID，错误响应统一注入；成功响应不强制。
- ADR-MAIN-16：便携 GNU 工具链 C 编译方案（Windows 开发机，经两轮 download agent 获取并验证）：rust 自带 mingw gcc/dlltool 均为残包装；zig 0.17.1 方案多轮失败（UBSan 插桩、CRT/线程模型与 rust self-contained mingw 混链启动崩溃、zig 链接器 sysroot 不兼容），放弃。最终采用 **MSYS2 官方 mingw-w64 GCC 16.2.0**（repo.msys2.org 直连 ~55KB/s，按官方镜像列表改用 TUNA 镜像 5.3MB/s；19 包依赖闭包由官方 mingw64.db DEPENDS 递归解析；**SHA256 19/19 与官方 db 匹配 + GPG 签名 19/19 GOODSIG**，msys2-keyring 验证）：CC/AR 指向 `.toolchain/mingw64/bin/gcc.exe|ar.exe`，dlltool 经 `-C dlltool` 显式指定；gcc/ar/dlltool/hello 编译运行实测通过。关键 quirk：mingw64/bin 必须以反斜杠 Windows 形式入 PATH（cc1 依赖同目录 DLL，缺失时 gcc 静默 exit 1）。TLS 加密栈统一 ring：rcgen `default-features=false, features=["ring","pem"]`；axum-server `tls-rustls-no-provider` + main 安装 ring provider，避免 aws-lc-rs 的 cmake/NASM 依赖。全部经 `scripts/dev-env.sh` 注入，零全局环境改动。
- ADR-MAIN-17（修订）：/time-configs 修改一律克隆新版本（无论是否被引用）——配置创建即同步，原地节次换集需 change_log delete，违反 §5.5；不提供 DELETE 端点。
- ADR-MAIN-19：change_log delete op 仅限草稿场景（草稿放弃、草稿条目教学周换集/移除）；公共实体永不 delete。
- ADR-MAIN-20：新草稿 version = 同 (owner, term_name) 最大版本 + 1（避免与既有发布版本并列）。
- ADR-MAIN-21：删留言治理权限限于可访问课表（已发布或本人草稿）；他人草稿 404 防枚举。
- ADR-MAIN-22：schema 修正——schedule_messages.logical_entry_id 外键指向 schedule_entry_identities（逻辑身份），与 reflections 一致（原误指 schedule_entries）。
- ADR-MAIN-23：/sync/stats 采用客户端镜像口径（非草稿 = published + archived，排除他人草稿）；vote_events 按插入序（rowid）排序，保证只追加流水的确定性（秒级时间戳同秒不稳定）。
- 批准单元级选择：A（列表裸数组/{ok:true} 响应形；停用即吊销会话→AUTH_REQUIRED，ACCOUNT_DISABLED 用于旁路场景）；D（联合主键表 change_log entity_id="{proposal_id}:{user_id}"；终态关闭投票，approved 回 voting 仅 core 层性质）；E（草稿可见性按服务器当前状态；父记录不可解析保守隐藏；identities 以存在非草稿修订为公开判据；v1 无归档故无 410）；C（服务器返回扁平线程+depth，双板块/视觉 3 层属阶段四 ViewModel；幂等重放不比对请求体指纹，spec 未要求）。

### 阶段二门禁报告

**已实现内容**

- 基座：axum 0.8 + rustls（ring，rcgen 自签长期证书，指纹日志）+ rusqlite（bundled SQLite WAL/busy_timeout/外键）；完整 DDL（§4.2 全表 + 部分唯一索引 + idempotency_keys）；.env 配置；统一错误 {code,message,fields?,requestId}；HttpOnly Cookie 会话（Argon2id 密码哈希、令牌 SHA-256 存储）；gzip 全局压缩；每日在线备份保留 7 份；systemd unit + 部署文档；GET /api/dev-guide 免认证公开两份规范。
- 身份（A）：login/logout、users/me（GET/PATCH）、users/me/logins（最近 20）、users 列表、admin 建号/启停/角色/吊销会话；统一登录错误防枚举；最后管理员与自停用保护；停用即吊销全部会话；登录审计含来源 IP。
- 课表（B）：time-configs CRUD（修改一律克隆）；schedules 草稿/发布/归档/修订历史；expectedBaseVersion 乐观锁 409；发布前影响分析（歧义阻断）+ link_status 联动；草稿内条目 CRUD（逻辑身份稳定）；幂等键全覆盖。
- 讨论（C）：感想唯一 upsert/软删/重建；根留言/感想回复/无限层级回复（同课程同日期强制）；权限矩阵服务器端经 core 强制；软删保留结构；线程排序与根线程分页。
- 治理（D）：提案创建快照选民 + threshold 冻结；记名投票/改票只追加流水；core 计票达到即过/数学否决；提案人撤回；列表全公开；无自动部署钩子。
- 同步（E）：hello 握手声明版本区间；sync 游标分页（limit≤500）+ 白名单 + password_hash 纵深剥离 + 草稿四象限隔离 + 空响应极小化；stats 镜像口径。
- 端到端（主）：建号→登录→配置→草稿→发布→跨用户同步→感想留言回复→治理投票→409 重放→stats 全链路 2 测试。

**测试结果**

- `cargo test --workspace`：**249 passed / 0 failed**（core 160 + identity 17 + schedules 17 + discussion 21 + governance 13 + sync 13 + foundation 6 + e2e 2）。
- 环境：Windows x86_64，rustc 1.100.0 GNU + MSYS2 mingw-w64 GCC 16.2.0（SHA256+GPG 验证），debug profile。
- 集成修复：schema FK（ADR-MAIN-22）、配置一律克隆（17 修订）、草稿版本推导（20）、删留言可访问性（21）、事件插入序（23）、e2e stats 口径修正。

**下一阶段要点（阶段三：客户端内核与同步引擎）**

- 主：Tauri 2 骨架（窗口、前端 dist 接入、command 桥）。
- 子 A 本地镜像（rusqlite 客户端库、镜像表、sync_state、幂等应用）；子 B 同步引擎（指纹校验自定义 rustls verifier、30s/120s 轮询、游标持久化、重新同步）；子 C 会话管理 command；子 D data_dir 与内核配置（相对路径键、整体迁移与回退）；主：主机 API command 全套 + 插件加载器。
- 预先决策点：Tauri 2 Windows 构建需 WebView2（安装包 bootstrapper 处理）与 NSIS/MSI 打包工具；阶段三先以 command 层集成测试为主，UI 属阶段四。

**门禁状态：用户已确认（2026-11-13），进入阶段三。**

---

## 阶段三：客户端内核与同步引擎（进行中）

任务对照（spec 第 10 节阶段三）：

| # | 任务 | 执行者 | 状态 |
|---|---|---|---|
| 1 | client Tauri 2 骨架：窗口、前端 dist 接入、command 桥 | 主 | 完成 8466b74（MSVC 构建 + WebView2 渲染截图 .work/phase3-window3.png） |
| 2 | 本地镜像 | 子 A | 完成 1c4786d（19 测试） |
| 3 | 同步引擎 | 子 B | 完成 e2f369b（16 测试） |
| 4 | 会话管理 command | 子 C | 完成 2d27ca2（10 测试） |
| 5 | data_dir 与内核配置 | 子 D | 完成 d4da3a5（9 测试） |
| 6 | 主机 API command 全套 + 插件加载器 | 主 | 完成 efe94c4（kernel 4 测试） |

### 主 Agent 架构决策（阶段三）

- ADR-MAIN-24：用户选择立即安装 VS Build Tools（winget 官方源，VCTools workload，UAC 由用户确认）；WebView2 157.0.4341.46 已存在。Tauri 2 Windows 窗口构建需 MSVC（webview2-com 不支持 GNU）；安装完成后加装 stable-x86_64-pc-windows-msvc 工具链用于 client 构建。安装期间客户端内核先以平台无关 Rust 库实现并测试（GNU），MSVC 就绪后接 Tauri 窗口薄壳。
- ADR-MAIN-25：指纹钉扎 HTTP 客户端（自定义 rustls ServerCertVerifier，叶证书 DER SHA-256 与内置指纹比对，拒绝系统证书库任意签发；TOFU 更新须用户显式确认）为安全关键核心，由主 Agent 亲自实现置于基座层，子 B/C 消费。
- ADR-MAIN-26：委派波次——基座（主：http/config/state/platform trait/测试基础设施）→ 波次1 子A 镜像 + 子D data_dir 并行 → 波次2 子B 同步引擎 + 子C 会话 并行 → 主 主机 API + 插件加载器 + 集成。
- ADR-MAIN-27：镜像用通用 KV（entity, id, payload JSON 原文）；schedule_entry_weeks 复合键 entityId:week_no；白名单唯一权威在 core::types::SYNC_WHITELIST。
- ADR-MAIN-28：对账两口径——同口径实体严格相等；课表族 local>=remote 为 ok（本人草稿使本地偏多）。
- ADR-MAIN-29：logout 收到任何 HTTP 响应即清本地态（401=会话已吊销）；仅传输错误保留本地态。
- ADR-MAIN-30：项目默认工具链切 MSVC（Tauri webview2-com 仅支持 MSVC；VS Build Tools 2022 经 winget 官方源安装，用户确认）；GNU 保留备用；测试命令不变 `cargo test --workspace`。
- 批准单元级选择：B（非 2xx 与传输失败同置 Disconnected；apply 失败不改 status；游标信任服务器），C（login 无 Set-Cookie 视为 Err；409 以 Ok 上抛），A（set_cursor 回退静默忽略；sync_meta snake_case），D（符号链接保守拒绝）。

### 阶段三门禁报告

**已实现内容**

- Tauri 2 窗口壳（MSVC）：command 桥（data.query/write/store、sync.status、session.login/logout/current、platform.capabilities、algorithms.invoke、plugin_list）；首启默认配置；前端 dist 占位；WebView2 本地渲染截图实证（.work/phase3-window3.png：标题栏「课表比对」+ 占位页）。
- 内核：mirror（KV 镜像 + 幂等应用 + weeks 复合键 + 游标只前进）、sync_engine（握手门控 / 轮询原语 / 全量重同步 / 两口径对账）、session（登录态 / 自动幂等键 / TOFU 确认门控 / logout 语义）、data_dir（布局 / 整体迁移 / 失败回退）、config（相对路径键）、http（指纹钉扎 + 全动词）、host_api（插件唯一数据通道）、plugin_loader（manifest 校验 / 生命周期 / 多版本并存）、state（轮询线程 30s/120s + onSync 实体清单 + 每日对账）。
- platform：Platform trait + Windows 实现（capabilities / 默认目录 / 自启动注册表）。
- 服务器修复：init_admin 写 change_log（引导管理员可被客户端同步）。

**测试结果**

- `cargo test --workspace`（MSVC 默认工具链）：**310 passed / 0 failed**（core 160 + server 89 + client 61）。
- 环境：rustc 1.100.0 MSVC + VS Build Tools 2022（MSVC 14.44）+ WebView2 157.0.4341.46。
- 窗口实证：进程存活 + PrintWindow 截图（不扰动用户桌面）。

**下一阶段要点（阶段四：前端框架与五个内置插件）**

- 主：设计方向研究（6.7：定向研究 3~5 个设计语言优秀的信息型产品，reference-researcher 可协助，纪律 0.3）→ 设计 token 与密度基调；TS + esbuild；hash 路由（#/plugins/{pluginId} 强制）；导航壳；四态组件；Shadow Root 容器；响应式基座；host.has 能力探测。
- 子 A onboarding-admin / 子 B schedule-view / 子 C pdf-import（vendored pdfjs-dist）/ 子 D compare / 子 E discussion；主：插件间集成与降级验证。
- 预先决策点：pdfjs-dist vendored 构建产物经官方 npm registry 获取；UI 门禁须附截图（6.7/8.4）。

**门禁状态：用户已确认（2026-11-13），进入阶段四。**

---

## 阶段四：前端框架与五个内置插件（完成，性能门禁三项经用户确认延至阶段五）

任务对照（spec 第 10 节阶段四）：

| # | 任务 | 执行者 | 状态 |
|---|---|---|---|
| 1 | 前端骨架：设计研究 + token、TS/esbuild、hash 路由、导航壳、四态组件、Shadow Root、响应式基座、host.has | 主 | 完成 5f8273f/b92a2d8（设计研究 `.work/design-research.md`；token `frontend/src/tokens.css`） |
| 2 | onboarding-admin | 子 A | 完成 f78c9f1（18 文件，wizard/admin/governance/pkg 共 75 测试） |
| 3 | schedule-view | 子 B | 完成 a4e09c4（配置编辑、比例周视图、查询、草稿发布；142 测试） |
| 4 | pdf-import | 子 C | 完成 f4f46f1（vendored pdfjs 七步管线；89 测试） |
| 5 | compare | 子 D | 完成 a55ee8a（并行视图 + 共同空闲 + 5 黄金夹具；37 测试） |
| 6 | discussion | 子 E | 完成 04f65ce（双板块 + 线程树；74 测试） |
| 7 | 插件间集成与降级验证 | 主 | 完成 49a33dc + 203ff4c（内置插件自注册、算法注册表、`:host` token 作用域、`kernelVersion`、data_get 读通道） |

### 主 Agent 架构决策（阶段四）

- ADR-MAIN-31：全部子代理统一 dfmodel（DeepSeek-V4.1-Flash）+ effort medium（用户指令）：general-purpose/Explore/Plan 覆盖与 reference-researcher/field-collector/evidence-verifier/module-implementer agent 文件均已更新。
- ADR-MAIN-32：设计研究委派 reference-researcher（纪律 0.3：学方法不抄代码、许可证分级阅读——专有产品只读公开文档/设计站）；主 Agent 提炼 token 与密度基调，连同来源与理由写入阶段四报告；UI 门禁附截图。
- ADR-MAIN-33：设计裁决——v1 仅浅色主题（深色不在 spec，Carbon 深色台阶留作未来系统级更新）；课程块不做最小高度钳制（§6.2 保真实比例；热区=透明 outline+列表等价；pxPerMinute=0.8 时 45min≈36px，格内一行课程名+一行 12px 元信息、溢出省略，完整信息在列表/hover，UI 门禁实测）；身份色 oklch 六对，UI 门禁按对比矩阵终选；加载=骨架屏（替换转圈）。
- ADR-MAIN-34：内置 pluginId 取 §6.4 字面裸 slug（compare/schedule-view/…，算法名 compare:v1 与路由 #/plugins/compare 为规范示例）；§8.2「system- 前缀保留」解释为保留命名空间（未来内置可用），内置身份以 author="system" 标记；第三方不得冒用内置 slug，fork 须新 id。
- ADR-MAIN-35：配置与 data_dir 变更落盘后重启生效（§9.2 含重启验证）；指纹变更须显式确认（TOFU）。
- ADR-MAIN-36：课表变更影响预览由 schedule-view 前端 TS 纯函数镜像 §6.2 矩阵实现（自有夹具测试）；服务器发布路径仍为唯一强制权威（Rust core analyze_discussion_impact）。

### 设计研究与 token 定稿（§6.7）

研究执行：reference-researcher（dfmodel/medium）；报告 `.work/design-research.md`。对象与来源：

| 对象 | 许可证 | 阅读层级 | 来源 |
|---|---|---|---|
| GitHub Primer | MIT（已核实） | 官方文档 | primer.style/product（color/typography/empty-states/notification-messaging） |
| IBM Carbon | Apache-2.0（已核实） | 官方文档 | carbondesignsystem.com/building-blocks/foundations/{color,spacing,typography} |
| Linear | 专有 | 仅公开资料 | linear.app 官方站 + 公开访谈/拆解（二手数值仅作参考） |
| Stripe Dashboard | 专有 | 仅公开资料 | mattstromawn.com/projects/stripe-dashboard（一手复盘） |

提炼方法（学方法不抄代码）：语义角色命名 + 状态三件套（深文字/浅底/同族边框）+ 图标颜色成对状态 + 空态/错误文案结构（Primer）；层级=背景台阶、交互态纳入台阶数学、色板自带对比校验表、12px 基准小步字号、13 档间距刻度（Carbon）；OKLCH 感知等亮身份色、hairline 网格、单 accent 克制（Linear）；token 角色化架构先行、tabular-nums、4–8px 圆角纪律（Stripe）。
token 定稿：`frontend/src/tokens.css`（三层变量；字阶 12/14/16/20；4px 基数 8px 节奏；圆角 4/6/full；productive 密度格内 1.3/线程 1.5；显式 CJK 字体栈；状态三件套与六身份色对）。
弃选理由：Notion（无公开设计文档）、Things 3（触屏取向）、Spectrum（与 Carbon 重叠，备选）、AntD（默认蓝与圆润卡片同反 slop 冲突）、M3（触摸密度与桌面指针场景相反）。

### 主 Agent 架构决策（阶段四后半：集成与收尾）

- ADR-MAIN-37：跨插件算法契约——`schedule-view` 提供 `schedule-view:impact:v1` / `schedule-view:publish:v1`，`compare` 提供 `compare:v1`，均以 `algorithms.invoke` 经前端算法注册表（`frontend/src/registry.ts`）分发；`host.algorithmsInvoke` 先查本地表再落 Rust 侧。插件之间不直接 import 业务代码（§8.3）。
- ADR-MAIN-38：内置插件在前端入口 `main.ts` 以 side-effect import 自注册（`registerPlugin`/`registerRoute`/`registerNav`），与第三方插件走同一 `PluginContext`，无后门（§6、§8.1）。
- ADR-MAIN-39：设计 token 在 Shadow Root 内以 `:host` 作用域注入（`tokens.css`），插件只消费 token，不自造色板/字号（§8.4）；`host.has` 能力探测缺失时降级不崩溃。
- ADR-MAIN-40：感想重新关联复用既有感想端点：`PUT .../reflection?date=` 请求体携带 `retarget_from_id` 时执行重新关联；仅所有者（core `RetargetReflection` 矩阵）；目标日期复用 `validateReflectionTarget`；**保留** `source_entry_revision_id`、`schedule_id_at_creation`、`entry_snapshot`（§4.3 不变量 6），只更新 `logical_entry_id`/`entry_date`/`current_entry_revision_id`/`link_status`/`updated_at`，同事务追加 change_log 与幂等键。目标实例已有未删除感想时 409，双方均不改变。UI 目标选择流程不在本阶段（README 已显式说明）。

### 阶段四门禁报告

**已实现内容**

- 前端骨架：hash 路由（`#/plugins/{pluginId}` 命名空间强制）、导航壳、四态组件、Shadow Root 容器、设计 token（`tokens.css`，三层变量）、响应式基座、`host.has` 能力探测、骨架屏加载态。
- 五个内置插件全部落地（同 manifest / 同加载流程 / `author: "system"`）：onboarding-admin（向导、管理、治理记录、包安装器、插件管理）、schedule-view（节次配置、比例周视图、窄屏卡片、查询、草稿与发布、影响预览）、pdf-import（vendored pdfjs 本地七步管线，原文件不出本机）、compare（2～6 人并行视图、冲突、共同忙碌/空闲）、discussion（双板块、逻辑无限层、视觉 3 层扁平、权限按 ViewModel 渲染）。
- 插件间集成：内置插件自注册；`compare:v1`、`schedule-view:impact:v1`/`publish:v1` 算法注册与分发；`data_get` 读通道（登录记录等 GET 路径不再伪装为写请求）；`:host` token 作用域；`kernelVersion` 上报；pdfjs 构建期拷入 dist。
- UI 门禁修复：pdf-import 未登录（`denied`）时步骤条误显示「字段映射 完成」等虚假进度——已改为全部「等待」（§6.7 真实内容规则）。
- 降级验证：`algorithms.invoke` 缺失时 pdf-import 阻断发布并提示手工录入；`data.query` 缺失时提示且仍可解析/校正；`session.current` 为空显示登录空态；插件均不崩溃（各 README 降级表 + 单测覆盖）。
- 截图实证（真实 Tauri 窗口 1200×800 逻辑像素，PrintWindow，不含桌面其它窗口）：`.work/phase4-home.png`、`phase4-onboarding-admin.png`、`phase4-schedule-view.png`、`phase4-pdf-import.png`、`phase4-compare.png`、`phase4-discussion.png`。截图脚本 `.work/capture-phase4.ps1`（UI Automation 导航 + PrintWindow）。
- 反 slop 核对（§6.7/§11.20）：无默认蓝紫渐变、无 emoji 图标、无等宽圆角卡片网格、无装饰插画、无无意义动效；空态均给出可执行入口（「去登录」「打开课表视图」「去课表视图」）；正文 14px、字号层级 ≤4、CJK 字体栈显式、浅色主题对比度按 token 校验表。

**测试结果**

- `cargo test --workspace`：**316 passed / 0 failed**（core 160 + server 95 + client 61）。server 95 = identity 17 + schedules 17 + discussion 27（含新增 retarget 6）+ governance 13 + sync 13 + foundation 6 + e2e 2。
- 前端 `npm test`（Vitest）：**417 passed / 33 文件**（onboarding 75 + schedule-view 142 + pdf-import 89 + compare 37 + discussion 74；compare 夹具测试与 Rust 侧共用 `fixtures/compare/` 5 个黄金夹具，跨语言契约一致）。
- `npm run typecheck`（tsc --noEmit）通过；`npm run build` 通过（`app.js` 543.5KB，含五个内置插件与 vendored pdfjs 拷贝）。
- 环境：Windows x86_64，rustc 1.100.0 MSVC + VS Build Tools 2022 + WebView2 157；Node 24.18 / TypeScript 5.9 / Vitest 3.2 / esbuild 0.25。

**性能预算实测（§9.6）**

测试环境：Intel Core Ultra 5 225H（14 逻辑核）/ 31.4GB RAM / Windows 11 200% DPI；**debug 构建**、热缓存，非 spec 要求的低端机。以下为已测项：

| 指标 | warning / error | 实测 | 结论 |
|---|---|---|---|
| 冷启动到可交互（登录空态可见） | 3s / 6s | 3 次：443 / 544 / 668 ms（窗口句柄 140～207ms） | 远低于 warning |
| 空闲 CPU（轮询睡眠态，10s 采样） | 1% / 5% | 进程树（client + 6 个 WebView2 + conhost）≈ 0.00% | 远低于 warning |
| 空闲常驻内存 | 400MB / 700MB | 进程树 396.5MB（主进程 34.6MB） | 低于 warning（接近阈值） |
| 6 人比对计算（pure core，不含渲染） | 1s / 2.5s | avg 0.103ms / p95 0.205ms（300 次） | 仅算法口径，渲染未测 |
| 500 条留言 + 3 层嵌套 ViewModel 构建（不含 DOM） | 800ms / 2s | avg 27.2ms / p95 38.5ms（100 次） | 仅 ViewModel 口径，渲染未测 |
| 50 页 PDF 解析出草稿 | 10s / 30s | **未实测**（需要真实 50 页 PDF 样本与低端机） | 阶段五补测 |

说明：比对首帧、留言渲染、PDF 解析三项的**端到端 UI 渲染**尚未在低端配置实测；上表两项为 pure core 口径，不能替代 full-frame 指标。**用户已裁决（2026-11-13）：三项延至阶段五构建安装包后在低端机/限流环境统一补测，不阻塞阶段四收尾。**

**已知缺口（本阶段不阻塞，阶段五处理）**

1. discussion 的「重新关联」UI 目标选择流程未接入（服务器能力已就绪，README/UI 文案已如实说明，不伪造成功）。
2. 性能预算的 3 项端到端 UI 渲染指标未在低端机实测（见上表）。
3. 阶段五：`.schedpkg` 打包与 sha256 回填、NSIS 一体安装包、Linux 交叉编译、devkit/源码快照、迁移演练、流量实测。

**门禁状态：用户已确认（2026-11-13），进入阶段五。**

---

## 阶段五：包系统与交付（进行中）

### 已完成任务 1～5

- **打包脚本** `scripts/pack-schedpkg.mjs`（零第三方依赖，Node 内置 zlib/crypto）：`plugin` / `system` / `all` / `verify` 四个子命令；ZIP 写入与读取自实现，内容 SHA-256 与内核 `client/src/plugin_loader.rs#content_sha256` 逐字节一致（排序相对路径 + 0x00 + 字节 + 0x00，排除 manifest）。
- **已产出并校验**：五个内置插件包 + `kernel-3.0.0.system.schedpkg`，`verify` 全部 OK（`release/packages/`，已加入 `.gitignore`）。system 包含前端与五个插件完整源码、两份规范副本、manifest/proposal、MIT LICENSE；不含 `.env`、数据库、私钥、`target/`、`node_modules/`（脚本强制检查）。
- **安装器强化**：
  - `validate_package_layout`：插件包必须有 README/LICENSE/`docs/开发改造规范.md`/`docs/插件开发规范.md` 与 `src/` 或 `dist/`；system 包必须有 `frontend/src` 与 `plugins/builtin`（§7.3）。
  - `install_package_zip` 拒绝 system 包走插件安装器（§7.5 不自动部署）。
  - `validate_manifest` 对 system 包强制 `proposal.{title,reason,migration,rollback}` 四字段。
  - 安装器 UI：system 包「确认安装」改为仅校验 + 手动升级提示，不再调用插件安装命令。
- **schema 兼容矩阵**：`fixtures/schema-compat/` 三份夹具（旧读新携带未知字段、新读旧缺省可选字段、负向必填/类型/枚举约束），`core/tests/schema_compat_test.rs` 编译期嵌入并 4 测试通过。兼容夹具永不删除，后续 schema 变更只新增。
- **打包资产**：`scripts/assets/system/{manifest.json,README.md,LICENSE}`（用户裁决移入 scripts，保持 §3.1 结构）。
- **任务 3（Windows 安装包）**：`scripts/build-installer.mjs` 串起前端构建 → system 包 → 内置资源 → NSIS；产物 `setup-3.0.0-x64.exe` **95.5MB**（基线 4.5MB，差值即源码快照 + devkit），内置 `system.schedpkg` 与 `devkit.zip`。首启由 `client/src/first_run.rs` 释放到 `{data_dir}/source/3.0.0/` 与 `{data_dir}/devkit/2026.11/`，已存在不覆盖，并在数据根生成 `dev-env.cmd`。数据目录默认与程序同根（release 构建）；构建时默认服务器地址/指纹由 `SCHED_DEFAULT_SERVER_URL` / `SCHED_DEFAULT_CERT_FINGERPRINT` 注入。
- **任务 3（Linux 服务器）**：WSL Ubuntu + `x86_64-unknown-linux-musl` 静态构建（glibc 无关），`scripts/build-server-linux.mjs`/`.sh`；产物 **11MB** 二进制打包为 `sched-server-3.0.0-linux-x86_64.tar.gz`（含 systemd unit + 部署文档，4.5MB）。已实测启动：生成自签证书、打印指纹、SQLite WAL 建库、监听 `127.0.0.1:18443`。另附 `scripts/deploy-server.sh`：在服务器上一键建用户/解包/写 `.env`/装 unit/启用并打印指纹。
- **任务 4（devkit）**：`scripts/devkit.mjs` 从官方便携来源下载并校验——Node 24.18.0（nodejs.org SHA-256 校验）、MinGit 2.51.0（git-for-windows 官方 release）、esbuild 0.25.12 / TypeScript 5.9.3（npm 官方 registry）；产物 `devkit-2026.11-win-x64.zip` **87.1MB**，实测四个工具均可运行；版本矩阵写入 `docs/开发改造规范.md` 附录 A。
- **任务 5（release 封装）**：`scripts/release.mjs` 汇集安装包、服务器二进制、两份规范与 README 到 `release/3.0.0/`，对实际制品计算 `SHA256SUMS.txt`（5 条）；缺失制品默认报错，`--allow-missing` 仅供演练。
- **回归结果**：`cargo test --workspace` **326 passed / 0 failed**（core 164 + server 95 + client 67）；前端 Vitest **417 passed / 33 文件**，`tsc --noEmit` 与 esbuild 构建通过；六个 `.schedpkg` 全部 `verify` OK。
- **任务 6（已完成的本地实测）**：
  - **流量（§9.5）**：静态二进制 + TLS 实际轮询，空闲 10 次采样固定 `body=28B + headers=104B = 132B/次`；按空闲 120s、6 客户端、30 天估算 **16.31 MiB/月**，远低于 2GiB 预算。该口径不含 TLS 握手；即使每次新建连接按 3KB 握手估算，月出站仍 < 0.4GiB。
  - **迁移演练（§9.4）**：A 实例（18443）产生数据后停止，拷 `sched.db(+wal/shm)` + `certs/` + `.env` 到 B 实例（18444）启动；`/api/v1/sync/stats` 完全一致，证书指纹不变（`c5056a…445f9`），登录与同步正常。
  - **systemd（§11.15）**：WSL systemd 内 `systemctl enable` 成功；`kill -9` 主进程后 `Restart=on-failure` 在 2s 内拉起（PID 526 → 548），服务恢复 active。
  - **性能补测（§9.6，当前机器 + 4x CPU 限流模拟）**：用 Edge 157 headless（与 WebView2 157 同引擎）加载真实插件渲染，fake host 提供数据；6 人比对首帧 **192.6ms（1x）/ 236.8ms（4x）**，500 条留言 + 3 层嵌套 **95.5ms / 646.2ms**，50 页 PDF 解析 **142.5ms / 239.5ms**——三项均在 warning 阈内，无越过 error 阈。
  - **干净安装/卸载（本机，用户授权）**：静默安装 exit 0，`resources/` 含 system 包与 devkit；首启后 `data/source/3.0.0/`、`data/devkit/2026.11/`、`data/dev-env.cmd` 全部就位；静默卸载 exit 0，程序文件与卸载注册项清除，`data/` 按设计保留（删 data = 干净卸载），无残留进程；测试目录已清理。
  - **云上部署（阿里云 ECS，Ubuntu 24.04.5 x86_64）**：`deploy-server.sh` 一键部署成功，systemd `active (running)`、监听 `0.0.0.0:8443`；TLS 指纹 `YOUR_CERT_SHA256_HEX`。公网 8443 当前被安全组拦截，需放行后做客户端联调。
  - **云上迁移演练（§9.4）**：停服务 → 拷 `data/`（db+certs）+ `.env` 到第二目录换 18444 启动 → 登录、`sync/stats` 与主实例完全一致、指纹不变 → 主服务恢复 `active`；演练用测试账号已禁用。
  - **安装包内置真实默认值**：用 `https://sched.example.com:8443` 与上述指纹重建 `setup-3.0.0-x64.exe`；静默安装后首启 `config.toml` 实测写入 `server_url` 与 `cert_fingerprint`，卸载正常。
  - **客户端联调（真实云服务器）**：安全组放行 8443 后，本机公网 `hello` 200、`dev-guide` 200、`liyan` 登录 200；安装最终安装包并静默启动，UI 登录成功后本地镜像 `data/data/local.db` 建立（16KB），首页进入已登录态。截图 `.work/phase5-e2e-home.png`。
  - **已知 UI 问题（记录，不阻塞）**：① 首页空态会覆盖 h1 与“连接/数据截止”状态行；② 内置插件未写入 `plugin_records`，首页显示“还没有启用中的插件”（导航与页面实际可用）。两者属显示层一致性，留待后续修正。
  - **剩余**：云上每日备份落盘与 7 份保留的自然日实测、干净 Windows 虚拟机离线安装复测（§11.18）。

### 用户裁决记录（2026-11-13）

1. **retarget 接口形态追认**：复用感想 `PUT` 端点 + `retarget_from_id`，不新增路径（§4.5 不膨胀）；目标实例已有感想时由 409 改为 **400 `VALIDATION_ERROR`**，归入 §4.4 错误码表。
2. **性能三项延后**：比对首帧、500 条留言渲染、50 页 PDF 在阶段五低端机/限流环境补测，不阻塞阶段四收尾（§9.6 豁免已记录）。
3. **目录位置**：`packaging/system/` 移入 `scripts/assets/system/`，项目结构回到 §3.1。
4. **system 包 LICENSE**：采用 MIT，与五个内置插件一致。

### 待完成（阶段五剩余）

- 云上每日备份落盘与 7 份保留的自然日实测；干净 Windows 虚拟机离线安装复测（§11.18）。
- 干净 Windows 虚拟机离线安装与全局零残余复测（本机安装/卸载已通过，§11.1/§11.18）。
- **布局偏差待修**：安装包默认把程序文件放在安装根目录、`data/` 与程序同根；§9.2 字面要求 `{root}/app/` 与 `{root}/data/` 两个子目录，需自定义 NSIS 模板才能精确落地（当前已实现「一个大文件夹、卸载即净」的实质目标）。

---

## 第 11 节验收自检累计

- 第 12 项：Rust 侧纯函数测试与黄金夹具全过；前端侧 compare 夹具测试直接读取同一批 `fixtures/compare/*.json`（6 测试）并通过。
- 第 13 项（部分）：core 无平台 API 与 #[cfg] grep 验证通过；平台能力清单驱动 UI 显隐（设置页按 `canAutostart/canServerMode/canFilePicker/canCustomDataDir` 渲染）。
- 第 2 项（服务器侧）：管理员建号/NFC 唯一/Argon2id/最近登录/最后管理员保护——identity 17 测试覆盖；客户端管理页与登录记录页已落地。
- 第 3 项（服务器侧）：同步读路径 + 草稿隔离 + 写在线直连——sync 13 + e2e 覆盖；客户端断网缓存由 sync_engine 16 + session 10 覆盖。
- 第 8 项（服务器侧）：感想唯一/权限矩阵强制/409——discussion 27 + schedules 17 + e2e 覆盖；双板块与视觉 3 层线程已落地；重新关联端点 6 测试覆盖，UI 目标选择待阶段五。
- 第 9 项：/api/dev-guide 免认证 DEV-GUIDE-3.0——foundation + e2e 覆盖。
- 第 11 项（服务器侧）：提案/快照/记名/2/3/数学否决/撤回/只追加/无自动部署——governance 13 + e2e 覆盖；客户端治理页含本地计票重算（onboarding-admin governance 15 测试）。
- 第 1 项（部分）：客户端本地渲染已实证（Tauri 窗口截图 6 张）；`setup-3.0.0-x64.exe` 本机静默安装/卸载通过（首启释放源码快照与 devkit），并已登录真实云服务器成功；Linux `sched-server` 启动与公网访问实测通过；干净虚拟机离线安装待复测。
- 第 3 项：客户端同步/断网可读/写在线——sync_engine 16 + session 10 + kernel 4 覆盖；真实云服务器登录后本地镜像建立（`local.db` 16KB），同步链路打通。
- 第 5 项：指纹钉扎 + TOFU 手动确认——http 3 + session 10 覆盖（错误指纹拒绝、未确认拒绝更新）。
- 第 17 项：data_dir 整体迁移 + 失败回退 + 能力门控——data_dir 9 + platform 覆盖；core 无绝对路径 grep 已于阶段一验证。
- 第 20 项（部分）：反 slop 清单核对通过，阶段四 UI 门禁附 6 张真实窗口截图；空态/错误态文案遵守真实内容规则。阶段五安装包与低端机复测后完成整项。
- 第 4 项：schema 兼容矩阵双向通过（旧读新 6 例、新读旧 7 例、负向 7 例），夹具编译期嵌入。
- 第 10 项：自身可打包为合法 `.schedpkg`——system 包含 manifest/proposal、devGuideVersion、前端与插件完整源码，`verify` 通过并强制排除秘密与数据；`release/3.0.0/` 已含安装包、服务器二进制、文档与实算 `SHA256SUMS.txt`。
- 第 18 项（部分）：安装包内置 devkit 与源码快照，首启释放到 `data_dir` 且不覆盖已有版本（`first_run` 2 测试）；本机静默安装/卸载通过、无残留进程、卸载注册项清除、`data/` 按设计保留；干净 Windows 虚拟机离线安装与全局零残余复测待做。
- 第 14 项（部分）：本地与云上迁移演练均通过（stats 一致、指纹不变）；每日备份 API 与保留 7 份由 `foundation_test::backup_creates_file_and_keeps_seven` 覆盖；空闲流量实测 132B/次、约 16.31 MiB/月；云上每日备份落盘与 7 份保留待自然日实测。
- 第 15 项：systemd `Restart=on-failure` 实测通过——WSL 内 PID 526 → 548；阿里云 ECS 上 PID 2013 → 2331，服务恢复 `active`；`systemctl enable` 生效。
- 第 19 项：六项指标已实测——冷启动 443/544/668ms、空闲 CPU ≈0%、内存 396.5MB；6 人比对首帧 192.6/236.8ms、500 条留言 95.5/646.2ms、50 页 PDF 142.5/239.5ms（后者为 Edge 157 + 4x CPU 限流，经用户确认以当前机器模拟）。全部在 warning 阈内，无越过 error 阈；环境与口径见阶段五报告。
---

## 第 12 节 3.0.0 补齐与外部审计闭环（2026-11-14）

本节记录 `main@6eceea8` 之后按用户裁决"一次补齐全部范围"的改动。外部审计缺陷编号见 `DELIVERY-2026-11-14/CODE_REVIEW.md`。

### 已完成

| 缺陷 | 处理 |
|---|---|
| CR-01 第三方插件无加载路径 | `PluginRegistry::loadable()` 只取 `enabled` 且非内置插件，复核版本目录内容 SHA-256 == manifest `sha256`，入口须 canonicalize 后位于版本目录内、普通文件、`.js/.mjs`、≤ 4 MiB；新增 `plugin_loadables` command 与 `frontend/src/plugin_dynamic.ts`（blob URL + `import()`，入口导出 `register(ctx)` 或 `default`）；失败项在首页以 `role="alert"` 显示"已启用但加载失败"。 |
| CR-07 安装非原子 | 复制到同级暂存目录 → `rename` 到最终目录 → 写 DB；DB 失败删除最终目录，可立即重装。 |
| CR-08 ZIP/入口无边界 | 解压前检查条目数（1 万）、单文件（16 MiB）、总解压量（64 MiB）、压缩比；入口拒绝绝对路径、`..` 与目录外文件。 |
| CR-09 路由白屏 | router 统一 `catch`，错误态带"重试/返回首页"；每次渲染使用独立容器，迟到的旧 handler 只写脱离文档的节点。 |
| 重新关联 UI | 感想页选择目标日期，`PUT ...?date=` + `retarget_from_id`；400 冲突显示"目标日期已有感想"并保留表单，可换日期重试；成功后跳转到新实例地址。 |
| CR-06 备份不可靠 | 启动立即备份；UTC 03:00 调度；文件名带秒与毫秒，同日不覆盖；临时文件 + `PRAGMA integrity_check` + 原子 rename；文件库用独立只读连接；只有完整备份进入 7 份保留集合。 |
| CR-10/15 同步分页 | 服务端按原始行跨页扫描直到凑满可见变更（上限 50 页），游标只推进到本页最后一条返回变更；客户端 `hasMore=true` 时立即续拉（单轮上限 20 页）。 |
| CR-12 KV 并发 | 每插件互斥锁；临时文件 + `sync_all` + 原子 rename；JSON 损坏先备份为 `store.json.corrupt-<时间>` 再报错。 |
| CR-14 对账日期 | 只有对账成功才记录"今日已做"，失败下一轮重试。 |
| CR-04 重同步清库 | `full_resync` 先完成认证与首屏拉取，成功后才 `reset()`；401/断网/5xx/首屏畸形均保持旧镜像、游标与可读性。 |
| CR-03 发布不一致 | `release.mjs` 逐文件比较正式目录与 `artifacts` 的 SHA-256，不一致即失败；产出 `BUILD_INFO.json`（version、commit、各制品哈希）。 |
| §9.2 目录布局 | 自定义 NSIS 模板（`client/nsis/installer.nsi`）：exe 与资源安装到 `{root}/app`，数据由客户端写入 `{root}/data`；卸载清理 `app/`，勾选删除应用数据时清理 `data/`；兼容旧平铺布局升级。 |
| 安装包默认值 | `scripts/release-defaults.json` 注入 `https://sched.example.com:8443` 与指纹，避免重建安装包时丢失；环境变量可覆盖。 |

### 本轮未做（明确写入 3.0.1）

- CR-05 `schema_migrations`：需要把现有 schema 固化为 v1 基线并设计升级/回滚，本轮范围不含。
- CR-13 幂等键绑定 method/路径/请求摘要：客户端每次生成 UUID，正常路径无冲突；属服务端契约加固。
- 登录限流：与 ADR-10 冲突，按规格不实施。
- 插件沙箱：ADR-5 明确不修；但 ZIP 资源边界、路径逃逸与非原子安装已修。
- 单 SQLite 连接：6 人规模可接受；备份已改为独立只读连接，不再长时间持锁。

### 凭据轮换（CR-02）

- 云端固定密码已更换，数据库重建（旧库仅 2 用户、0 课表/感想/留言），当前唯一账号为管理员 `TogawaSoyo`；重建后公网登录 200、`/users/me` 返回 `role=admin`。
- TLS 证书保留，指纹仍为 `YOUR_CERT_SHA256_ELLIPSIS`，公网 `GET /api/v1/hello` 200。
- 新固定密码保存在工作区外：`%USERPROFILE%\.sched-cloud\fixed-password.txt`（不写入仓库、不写入日志）。
- 新 SSH 密钥：`%USERPROFILE%\.ssh\your-deploy-key`。
- 工作区凭据文件 `.work/cloud-cookies.txt`、`.work/appdata-backup`、`.work/ssh/liyan.pem` 已从工作区删除；`cloud-cookies.txt` 经回收站删除，**请手动清空回收站**以彻底移除残留。
- **事故记录（已恢复）**：替换服务器 `authorized_keys` 时误将旧 RSA 公钥移除，且新 ed25519 私钥一度以错误口令生成并被删除，导致短暂无法 SSH 登录。已通过阿里云云助手（免登录、root 执行）写入新公钥恢复，`ssh -i %USERPROFILE%\.ssh\your-deploy-key root@sched.example.com` 验证成功，服务全程 `active`。旧私钥已删除且旧公钥已从服务器移除，不可再登录。

### 发布链

- 二进制与安装包从当前 HEAD 重建（构建 commit 见 `BUILD_INFO.json`）；`release/3.0.0/SHA256SUMS.txt` 由脚本实算，正式目录与 `artifacts` 同名制品逐字节一致（脚本内校验）。
- 构建时工作区仍含未跟踪的审计交付物（`DELIVERY-2026-11-14/`、`HANDOVER.md`、`audit-package/`）；前端打包与 Rust 构建不读取这些路径，受版本控制的源码与提交一致。严格意义的全新 clone 构建因便携工具链与 `node_modules` 未入库而未单独执行。
- `BUILD_INFO.json` 记录构建时的 `commit`（当前工作区的 HEAD）与各制品实算哈希；安装包的"关于"页本轮未实现，凭该文件核对来源提交。
- 制品 SHA-256：`setup-3.0.0-x64.exe` = `9537589e…49cc2`，`sched-server-3.0.0-linux-x86_64.tar.gz` = `923cc5f3…8fe564c`。
- 安装包已确认内置服务器地址与指纹（二进制内可检索到 URL 与指纹字符串）。

### 最终门禁

- `cargo test --workspace` 全绿；新增/更新覆盖：kernel 15、sync_engine 17、server sync 14、foundation 7、discussion 27。
- `npm run typecheck` 无错误；`npm test` 35 个测试文件、422 项通过；`npm run build` 成功。
- 云端实测：systemd `active`、启动即备份写入 `sched-<时间>.db`、公网 `hello` 200、新密码登录 200。

### 本机静默安装验证（`{root}/app` 布局）

- 安装：`setup-3.0.0-x64.exe /S /D=E:\sched-layout-test`，退出码 0。根目录只有 `app\` 与 `uninstall.exe`；`app\sched-client.exe`（14,752,768 字节）与 `app\resources\{system.schedpkg, devkit.zip}` 就位，根目录无 exe。
- 首启：进程正常启动，数据目录落在 `E:\sched-layout-test\data`；`config.toml` 写入内置 `https://sched.example.com:8443` 与指纹；`source\3.0.0\frontend\src\main.ts`、`devkit\2026.11\VERSION.json`、`dev-env.cmd`、`data\data\local.db` 均生成，证明 `resource_dir()` 在 `app\` 下能定位资源。
- 卸载：`uninstall.exe /S` 后 `app\` 与 `uninstall.exe` 删除，`data\` 按设计保留，卸载注册项删除，无残留进程。
- 测试目录已清理；本机原有安装 `E:\sched-e2e-fresh` 的卸载注册项与快捷方式已恢复。
- 旧平铺布局就地升级：把旧安装（根目录 `sched-client.exe` + `resources\`）复制为 `E:\sched-upgrade-test`，用新安装包 `/S /D=` 覆盖安装。结果退出码 0，根目录旧 exe 与 `resources\` 被清除，新增 `app\`，`data\` 原样保留（`config.toml`、`source\3.0.0`、`data\local.db` 均在），升级后客户端可正常启动；卸载同样只删 `app\` 与 `uninstall.exe`、保留 `data\`。

### 发布前运维注意

- 安装包未做代码签名，Windows SmartScreen 会提示；分发时需说明"更多信息 → 仍要运行"。
- 云端数据库已重建，当前只有管理员 `TogawaSoyo`；旧用户、旧会话、旧密码全部失效，需管理员重新建号并通过安全渠道发放固定密码（位置见上）。
- 服务器仍是 IP + 自签证书，客户端依赖安装包内置的指纹钉扎；换证书必须同时重建并重新分发安装包。
- 发布件以 `release/3.0.0/SHA256SUMS.txt` 为准；`release/artifacts` 与正式目录已逐字节校验。

### 已知缺口（不声称已验收）

- 干净 Windows 虚拟机端到端复测本轮跳过；`{root}/app` 布局已在本机静默安装/卸载实测，但未在干净 VM 上做同项复测。
- 第三方插件"安装 → 启用 → 重启 → 出现导航/路由"已在本机实测：用 `pack-schedpkg` 生成 `demo-nav-1.0.0.plugin.schedpkg`，装进新安装的 `data\plugins\demo-nav\1.0.0`；先经 UI Automation 确认已启用插件重启后导航出现「演示插件」并渲染插件页（截图 `.work/phase6-plugin-dynamic.png`）；再通过 WebView2 远程调试调用真实 command：`plugin_enable` 返回 ok、`plugin_loadables` 返回 `demo-nav@1.0.0`、重载后导航出现「演示插件」；`plugin_uninstall` 后导航消失、`data\plugins\demo-nav` 目录删除。
- 云上每日备份的 7 份保留只验证了同日多次运行不覆盖与启动即备份，未等满自然日。

---

## 第 13 节 对照 SPEC-3.0 的逐章核对（2026-11-14）

方法：通读规格全文 1034 行，逐章对照源码、测试与实测产物；只记录可复现证据，不按文档自述判定。

### 总体结论

| 规格章节 | 结论 | 依据 / 说明 |
|---|---|---|
| §1 最终决策表 | 符合 | 6 人定位、拉式同步、固定密码、无注册端点、QQ 群分发、投票不自动部署均与实现一致 |
| §2 ADR-1～13 | 符合 | 五插件同权；服务器仅 JSON；Tauri/axum/rustls/rusqlite；core 无平台 API；备份即迁移。ADR-7 的自动迁移器缺口见下 |
| §3.1 / §3.2 结构 | 符合 | workspace 四 crate + frontend + plugins；Windows NSIS 与 Linux musl 两产物 |
| §3.3 纯函数约束 | 符合 | core 纯函数单测 + 前端 pure core 测试；共享 compared 夹具；core 内 grep 无 `std::fs`/`#[cfg]` |
| §4.1 身份 | 符合 | NFC 归一、Argon2id、令牌哈希、登录审计、停用账号立即失效 |
| §4.2 数据模型 | 基本符合 | 表、约束、部分唯一索引与规格一致；插件私有数据落 `plugin-data/{pluginId}/store.json`，而 §4.2 写的是 `plugin_data_{pluginId}` 表（§8.5 允许文件路径） |
| §4.3 不变量 | 符合 | 唯一感想、线程一致性、软删除、发布不可覆盖、change_log 只追加均有实现与测试 |
| §4.4 API 约定 | 符合 | 统一错误结构、所列错误码、幂等键、409、gzip、requestId |
| §4.5 端点清单 | 符合 | 逐条枚举路由，未发现清单外端点 |
| §4.6 插件加载器 | 符合 | 生命周期、版本目录、manifest/SHA-256 校验；本轮补齐管理命令与动态加载闭环 |
| §5.1～§5.4 同步 | 符合 | 白名单、握手、游标、幂等写入、change_log 同事务 |
| §5.5 草稿例外 | 符合 | `includeDrafts=1` 且仅所有者可见 |
| §5.6 一致性与修复 | 基本符合 | 重新同步、每日对账、stats 已实现；90 天归档与 410 未实现（规格措辞为"可归档"） |
| §5.7 冲突语义 | 部分 | 断网禁写、缓存可读、409 重放符合；"输入本地暂存"仅页面内存保留，未跨进程重启持久化 |
| §6.1 引导与管理 | 符合 | 五步向导、账号管理、治理页、包安装器、插件管理；插件管理本轮由只读改为可操作 |
| §6.2～§6.5 四个内置插件 | 符合 | 时间比例布局、PDF 流水线、比对黄金夹具、讨论双板块与权限矩阵均有测试与实现 |
| §6.6 插件间关系 | 符合 | pdf-import 经 `algorithms.invoke` 调发布/影响分析；discussion 走 URL 约定 |
| §6.7 视觉规范 | 符合 | token、四态组件、空/错文案；阶段四/本轮截图留档 |
| §7.1～§7.6 开发改造规范 | 符合 | 包命名/内容/manifest/流程/信任声明在安装器页展示 |
| §7.7～§7.8 代码规范与清单 | 符合 | 纯文本渲染、参数化查询、幂等键、秘密不入包 |
| §8.1～§8.5 插件规范 | 符合 | pure core／effect shell、Shadow Root、`requiresHostApi`、路径纪律 |
| §8.6 manifest 扩展字段 | 基本符合 | `pluginGuideVersion`/`requiresHostApi`/`provides` 已读取；`runtimeDependencies` 未校验也未安装（当前无插件使用） |
| §8.7～§8.8 交付与反模式 | 符合 | 各插件有 core 单测与降级说明；未发现跨插件直接 import |
| §9.1 服务器部署 | 符合 | systemd、8443、`.env`、启动即备份；公网实测 |
| §9.2 客户端部署 | 符合 | `{root}/app` + `{root}/data` 本机安装/升级/卸载实测；内置地址与指纹 |
| §9.3 环境独立性 | 符合 | devkit/source 释放、无全局 PATH/包写入；本轮修复卸载后的注册表残余 |
| §9.4 迁移 | 符合 | 四步迁移演练前阶段已通过，指纹不变 |
| §9.5 流量预算 | 符合 | 空闲 132B/轮，估算 16.31 MiB/月 |
| §9.6 性能预算 | 符合（warning 内） | 数字见第 10 节；低端口径为用户确认的 Edge + 4x CPU 限流模拟 |
| §10 任务分解 | 完成 | 五阶段产物齐备 |
| §11.1～§11.13、§11.15～§11.17、§11.19～§11.20 | 符合 | 对应测试与实测见第 10、11 节 |
| §11.14 | 部分 | 迁移与流量符合；备份 7 份仅验证同日不覆盖与保留逻辑，未等满自然日 |
| §11.18 | 部分 | 本机安装/卸载、`app` 布局、devkit/source 已实测；干净 Windows VM 离线安装未复测 |
| §12 完成定义 | 符合 | `release/3.0.0/` 五类制品齐全，SHA256SUMS 由脚本实算 |

### 本轮核对发现并已修复

1. **插件管理生命周期不可用（§4.6/§6.1）**：原界面只有只读列表，启用/停用/切换/删除/卸载按钮为占位，且 Tauri 未暴露对应 command；第三方包安装后永远停在 `installed`，无法启用。已新增 `plugin_enable`、`plugin_disable`、`plugin_delete_version`、`plugin_uninstall` 四个 command，`platform.capabilities` 增加 `plugin.manage`，插件管理页接线并提示重启生效。实测：`plugin_enable` 返回 ok、`plugin_loadables` 返回 `demo-nav@1.0.0`、重载后导航出现「演示插件」；`plugin_uninstall` 后导航消失、插件目录删除。
2. **卸载注册表残余（§9.3/§11.18）**：原 NSIS 模板仅在勾选"删除应用数据"时清理 `HKCU\Software\sched\sched-client`，普通卸载会留下安装位置键。已改为卸载时无条件删除该键与空的上层键；实测安装后静默卸载，卸载登记键与安装位置键均为 `False`。

### 仍未消除的偏差（需知情）

1. **`runtimeDependencies` 未实现（§8.6/§9.3）**：manifest 字段未校验，带运行时的插件不会被安装到 `runtimes/`。当前所有内置与测试插件均为纯 webview 插件，未触发。
2. **插件私有数据形态（§4.2）**：规格写 `plugin_data_{pluginId}` 表，实现为 `plugin-data/{pluginId}/store.json`。与 §8.5 的文件路径规定一致，但字面上不是表；需在规格侧确认或在 3.0.1 统一。
3. **change_log 90 天归档与 410（§5.6）**：未实现；规格措辞为"可归档"，当前日志不增长到需要归档的规模。
4. **离线输入的持久暂存（§5.7）**：失败时保留页面输入供重试，但应用重启后不保留；未做本地写队列（§5.8 明确不做离线写）。
5. **会话列表（§6.1/§4.5）**：管理页可凭会话 ID 吊销，但 §4.5 端点清单未提供会话列表接口，管理员无法在 UI 中发现 ID；属规格自身缺口。
6. **干净 Windows VM 与自然日备份（§11.14/§11.18）**：本轮按用户决定跳过/未等满，已在前文列为已知缺口。
7. **schema 迁移器（CR-05）与幂等键绑定（CR-13）**：外部审计项，已确定留到 3.0.1；不影响当前 6 人规模使用。
8. **安装包未签名**：规格未要求，Windows SmartScreen 会提示。

---

## V3.2 改造章节（SPEC-3.2，2026-11-15）

- specVersion: `SPEC-3.2`
- devGuideVersion: `DEV-GUIDE-3.2`
- pluginGuideVersion: `PLUGIN-GUIDE-3.2`
- schemaVersion: `1`（`SCHEMA_VERSION=1`，握手区间 `[1,1]` 不变）
- 内核版本目标: `3.2.0`
- 代码基线: `E:\sched-v3` `main@24c1102`；基线另有一个既存未跟踪文档 `docs/架构现状_2026-11-15.md`，不属本轮改动，不据此宣称工作区完全干净。
- 覆盖关系确认：**V3.2 覆盖 V3.1，V3.1 覆盖 V3.0**；凡冲突以 `SPEC-3.2` 为准。

### V3.2 决策表要点复述（证明已读）

1. **课表体验**以可判定行为验收（当前周/今天、前后周与回本周、移动卡、多周实例选择、刷新保留筛选、路由返回恢复、焦点/滚动恢复、桌面/移动/等价列表形态、<768px 窄窗、键盘/ARIA/live region、sync 退订与 dispose、动态证据），不以形容词作门禁。
2. **登录即占坑**：`POST /api/v1/auth/login` 为原子 LoginOrClaim；容量硬上限 6（含管理员与 disabled）；已有账号满员仍可登录；新用户名错误密码 `AUTH_REQUIRED` 零写入；满员 `409 USER_LIMIT_REACHED`；同名并发仅一行、不返回 `USERNAME_TAKEN`。
3. **课程节次与作息完全解耦**：节次字段独立于 `time_configs/time_slots`，`schedules.time_config_id` 可空；统一 `ImportDraft {courses, timeConfig, issues, sourceEvidence}`；网页直映射、PDF ≤20MB/≤50 页文本层、区域转录仅本机、无 OCR；`extras` 全链路透传；不新增端点。
4. **GSE 优雅性**：pure core / effect shell / UI Component 三层；一份权威类型 + JSON 黄金夹具；slots 使用 `[start_slot_no, end_slot_no+1)`；内置与第三方共享 manifest/授权/启停/卸载/dispose，无逃生路径。
5. **UI/视觉与核心安全解耦（ADR-17）**：`Host unknown → Decoder → DomainData → PageViewModel → RenderModel → UI Component → DOM/CSS/Token` 唯一合法链路；纯视觉改动只许改组件/样式/token，由改动文件集合与 denylist 哈希机械门禁。

### U0 规格与契约冻结（阶段报告）

**状态：完成（按 §0.3 阶段门禁，等待用户确认后进入 U1）**

#### U0.1 版本口径与规范同步

- `docs/开发改造规范.md`、`docs/插件开发规范.md` 由 `SPEC-3.2` 第 7/8 节**原样落入**（行区间 1058–1200、1204–1335），仅标题提升为一级；`plugins/builtin/schedule-view/docs/` 两份副本与之逐字节一致（SHA-256 相等）。
- `core/src/version.rs`：`KERNEL_VERSION=3.2.0`、`DEV_GUIDE_VERSION=DEV-GUIDE-3.2`、`PLUGIN_GUIDE_VERSION=PLUGIN-GUIDE-3.2`。
- `Cargo.toml` / `client/tauri.conf.json` / `frontend/package.json`+`package-lock.json` / `scripts/assets/system/manifest.json` 同步 `3.2.0`。
- 五个内置插件 manifest 同步 `devGuideVersion`/`pluginGuideVersion`/`minKernelVersion=3.2.0`；**插件自身版本号未改**（discussion/onboarding-admin 仍为 3.0.0，遵守「已发布 `(id,version)` 不可覆盖」）。
- Rust/前端测试中的规范版本断言同步为 3.2（`server/tests/sync_test.rs`、`foundation_test.rs`、`e2e_test.rs`、`client/tests/http_test.rs`、`sync_engine_test.rs`、`kernel_test.rs`、`core/tests/{validate,types}_test.rs`）。
- `README.md`：版本口径、安装/引导步骤、登录即占坑描述已更新；旧「管理员手动建号」唯一入口表述已删除。
- 残留扫描：全仓无「管理员建号是唯一入口」表述；无「45 分钟/节折算」用于比对的实现（`core/templates.ts` 的 45 分钟作息仅是可编辑的默认**作息模板**，不参与 slots 比对折算）。历史快照（`IMPLEMENTATION_REPORT` 旧章节、`docs/交接记录/`、`DELIVERY-2026-11-14/`、`docs/架构现状*.md`）按历史溯源保留。

#### U0.2 认证与导入契约夹具

- `fixtures/auth/`（7 个）：exists-success / claim-success / wrong-password / capacity-full / concurrent-same-name / invalid-username / disabled，逐条对应 §4.1 六分支，含 `writes` 行数与错误码断言位。
- `fixtures/import/`（8 个）：xlsx / csv / paste / web / pdf 五来源 `ImportDraft` 样例（含 `timeConfig:null`、作息识别失败不阻断课程、sourceEvidence 仅本机）、`time-config-draft.json`（一合法 + 四非法草稿）、`extras-passthrough.json`（五跳字段守恒）、`algorithms-purity.json`（三算法 `ioCalls:0` 与写请求构造）。

#### U0.3 UI 契约表、契约骨架与 RED 测试

- `fixtures/ui-contract/`（9 个）：`decode-whitelist.json`（8 实体逐字段必填/可缺省/枚举/范围/`time_config_id` null 与缺失区分）、`actions.json`（22 个 actionId + payload + dispatch）、`data-sv.json`（组件/变体/动作/槽位/形态/焦点键）、`aria.json`（22 个动作文案 + 组件模板 + live region）、`viewmodel-ready-week.json`（VM 全量黄金）、`viewmodel-policy.json`（767/768/769 边界 + auto 不产 list）、`viewmodel-cases.json`（空周、解码失败 warning、整批 load-error）、`render-model-week.json`（RM 黄金 + 无实体泄露）、`red-list.json`（18 条 RED 登记）。
- `fixtures/decode-failures/`（7 个）：`missing_field`/`wrong_type`/`out_of_range`/`bad_enum`/`not_object`/未知实体/`time_config_id` null-vs-missing，供 U3.1 与 U7.4 第九场景只读消费。
- 契约骨架：`plugins/builtin/schedule-view/src/ui/{decoder,viewmodel,render-model}.ts` 仅含 `interface`/`type` 与 `throw new Error("U3_PENDING")` stub，无业务实现。
- 测试：`decoder.test.ts`（9 红）、`viewmodel.test.ts`（5 红）、`render-model.test.ts`（4 红）、`contract.test.ts`（6 绿，契约表自洽与源码禁用 API 扫描）。

#### slots 黄金夹具（U6.1a 起点）

- `fixtures/compare/slots-{adjacent-no-conflict,one-user-without-config,threshold-filter,merge-overlaps}.json` 共 4 个，`mode:"slots"`、窗口与阈值以节为单位。
- `compare/src/core/fixtures.test.ts` 已把 minutes 五夹具与 slots 四夹具分离：**本阶段只做结构与 `mode` 加载校验**，语义等价断言留 U6.1b。Rust 侧 `compare_test.rs` 仍以 `include_str!` 硬编码原五夹具，未接入 slots（U6.1a 待办）。

#### U0 门禁结果

| 命令 | 工作目录 | 结果 |
|---|---|---|
| `npm run typecheck` | `frontend` | **通过**（exit 0） |
| `npm test` | `frontend` | **18 failed / 585 passed / 603**；失败集合与 `red-list.json` **18/18 逐条相等**，无清单外意外失败；`contract.test.ts` 全绿 |
| `cargo test -p sched-server` | `E:\sched-v3` | **通过**（exit 0；hello/dev-guide 断言已为 3.2.0 / DEV-GUIDE-3.2） |
| 夹具 JSON 结构校验 | — | `fixtures/auth`(7)+`import`(8)+`ui-contract`(9)+`decode-failures`(7)+`compare`(9) 共 40 个文件全部可解析 |

- 工具链：`cargo` 不在全局 PATH，按 `scripts/dev-env.sh` 等价设置 `CARGO_HOME`/`RUSTUP_HOME`/`mingw64`/`CC_*`/`AR_*`/`RUSTFLAGS` 后运行（未改任何全局环境）。
- 除契约骨架外无实现代码；未改共享 schema、未新增端点、未安装新工具。

#### U0 未完成项

- U1～U8 未开始（等待用户确认，遵守 §0.3 阶段门禁）。
- slots 夹具的 Rust/TS 双向语义断言（U6.1b）、`scripts/checks/**` 机械检查套件（U6.3）、启动器（U7.1）、浏览器工具链（U7.2）均未引入。

#### U0 缺证据项

- C 组全部动态体验项（当前周定位、翻周、刷新保留、路由返回、焦点/滚动、移动卡、实例选择、窄窗形态、键盘/ARIA/live region、退订/竞态）——缺启动器与浏览器工具链，按 §10.0 分层协议登记为「缺证据」，不得以 Node 层字符串断言冒充。
- D4/D5/D10 动态半边（notice 实际可见、load-error 呈现、多 slot 共存）——同上。
- 17.8 纯视觉改动门禁的可执行脚本（`scripts/checks/hash-denylist.mjs`）——U6.3 才存在；当前哈希证据只能以宿主机 `sha256sum` 人工比对。
- F 组性能/流量实测与 G/H 组交付与基线延续——待 U7/U8。

### U1 登录即占坑与 6 人容量（阶段报告）

**状态：完成（等待用户确认后进入 U2）**

#### 实现

- `server/src/routes/identity.rs`：`POST /api/v1/auth/login` 重写为 **LoginOrClaim**，在 `Transaction::new_unchecked(conn, Immediate)`（等价 `BEGIN IMMEDIATE`）内完成：
  1. 已存在账号：Argon2id 校验密码 + `status='active'` → 登录（满员不影响）；
  2. 不存在 + 固定密码错误 → `401 AUTH_REQUIRED`，零写入；
  3. 不存在 + 密码正确 + `COUNT(*) < 6` → 同事务建 `users` / `change_log` / `sessions` / `login_events`；
  4. 不存在 + 密码正确 + `COUNT(*) >= 6` → `409 USER_LIMIT_REACHED`，零写入；
  5. 同名并发：写锁内查-判-插 + UNIQUE 约束防御分支，后续请求按已有账号登录，不返回 `USERNAME_TAKEN`；
  6. 用户名非法 → `400 VALIDATION_ERROR`；disabled 账号统一 `401 AUTH_REQUIRED`（不复活、不释放名额）。
- 新增 `server/src/limits.rs`：`MAX_USERS: i64 = 6` 唯一落点；`user_count` / `capacity_reached` 单一实现，登录占坑与管理员建号共用。
- `server/src/error.rs`：新增 `USER_LIMIT_REACHED`（409）。
- `server/src/auth.rs`：新增定长逐字节比较 `fixed_password_matches`（占坑时校验固定密码）。
- `POST /api/v1/admin/users`：复用 `limits::capacity_reached`，满员 `409 USER_LIMIT_REACHED`；`USERNAME_TAKEN` 仅保留给管理员显式建号；事务行为改为 IMMEDIATE。
- 前端 U1.4：`frontend/src/errors.ts` 新增 `capacity` 阶段（`USER_LIMIT_REACHED` → 「6 人名额已满」，下一步含「已有账号仍可直接登录」）；`onboarding-admin` 引导第 1 步与管理页文案改为「登录即占坑、建号仅作辅助、上限 6（含 disabled）」；`core/api.ts` 增加 `USER_LIMIT_REACHED` 文案。

#### 测试

| 测试文件 | 用例 | 结果 |
|---|---|---|
| `server/tests/auth_login_claim.rs`（新建） | 占坑同事务四表 + change_log actor/payload 无哈希、错误密码零写入、满员 409 零写入、满员既有账号可登录、4 并发同名仅一行且 4 条登录审计、非法用户名 400、disabled 不复活且名额不减、Argon2id 落库实测 | 8/8 通过 |
| `server/tests/auth_capacity.rs`（新建） | `MAX_USERS=6` 常量、`env.rs` 不读取 `MAX_USERS`（源码机械断言）、注入 `MAX_USERS=99` 后仍按 6、历史 7 行库只禁新增、管理员建号复用容量、管理员重名仍 `USERNAME_TAKEN` | 6/6 通过 |
| `server/tests/auth_guardrails.rs`（新建） | 最后管理员不可停用/降级、存在第二名管理员时允许降级、不得停用自己 | 3/3 通过 |
| `server/tests/identity_test.rs`（修改） | 旧「用户名不存在 + 正确密码 → 401」用例按 LoginOrClaim 改为错误密码；其余身份用例不变 | 13/13 通过 |
| `frontend/src/errors.test.ts`（新建） | 409 `USER_LIMIT_REACHED` → capacity 阶段与可执行下一步；401 统一凭据失败；版本冲突不误判 | 3/3 通过 |
| `plugins/builtin/onboarding-admin/src/api.test.ts`（修改） | `USER_LIMIT_REACHED` 文案含「6 人名额已满」「已有账号仍可登录」 | 通过 |

#### U1 门禁结果

| 项 | 结果 |
|---|---|
| `cargo test -p sched-server` | **通过**（exit 0，全部测试二进制 0 failed） |
| `npm run typecheck` | **通过** |
| `npm test` | **18 failed / 588 passed**；失败集合仍与 `red-list.json` **18/18 逐条相等**，无新增意外红 |
| `MAX_USERS` 落点 | 字面值 6 仅 `server/src/limits.rs`；测试只引用常量（两处 `assert_eq!(..., 6)` 属允许的期望值构造） |
| `server/src/config.rs` | 不存在，未新建 |
| `/register` 端点 | 全仓无匹配；`/auth/login` 为唯一身份创建入口 |
| 握手 | `schemaMin/schemaMax = 1/1` 不变；共享表 17 张零变化 |

#### U1 未完成项 / 缺证据

- 前端登录与管理界面的**真实交互**（占坑成功、满员提示、错误分类呈现）属动态证据，待 U7.1 启动器 + U7.2 工具链；当前仅有纯函数测试与静态文案。
- 并发测试在当前实现下由 `Mutex<Connection>` 串行化，属单进程内的并发；多进程/多连接场景的 UNIQUE 防御分支已实现但未构造真实多连接复现（记为缺证据）。
- `reset-password` 端点在 `§4.5` 端点清单中未列出（4.5 只列 `POST /api/v1/admin/sessions/{id}/revoke`），本轮未删除也未新增，属规格自身缺口，挂账待裁决。

### U2 导入双草稿、网页/PDF、extras、分步命令与无作息路径（阶段报告）

**状态：完成（等待用户确认后进入 U3）**

#### 实现

- **U2.1 统一产物**：新增 `course-import/src/core/importDraft.ts`，权威定义 `ImportDraft { courses, timeConfig, issues, sourceEvidence }`、`TimeConfigDraft`、`ImportIssue(kind: course|timeConfig)`、`SourceEvidence(localOnly: true)`；提供 `importDraftFromRows` / `importDraftFromGrid` / `importDraftFromWeb` 三个来源适配器与 `withTimeConfig` / `withTimeConfigFailure`。课程与作息是互不依赖的两份草稿。
- **U2.2 网页直映射**：`importDraftFromWeb(capture)` 直接消费 `platform.eduBrowserCapture` 形状（content / pageText / heads / pageUrl），表格经 `gridFromHtml → rowsFromGrid → DraftEntry` 一次落地，无二次粘贴；不执行脚本、不读 cookie/隐藏输入。
- **U2.3 PDF**：沿用既有 `validatePdfMeta`（≤20MB/≤50 页/未加密/签名）与 pdfjs 文本层；新增 `core/regionTranscript.ts`：页/区域坐标 + 文本行 → 同一 `TimeConfigDraft`，识别不出返回 `draft:null` + `TIME_CONFIG_UNREADABLE`，**无 OCR、不编造钟点**；`regionEvidence` 只记录本机坐标与"未上传"。
- **U2.4 extras 透传**：
  - 导入侧 `FieldRow → DraftEntry → PublishEntry` 守恒测试转绿；`PublishEntry.conflict` 改为 `review_conflict`（`review_` 前缀 = 不持久化，服务器不存该字段）。
  - schedule-view 归一化一跳（`ui/data.ts` 丢弃 extras）仍是断链点：新增 `ui/data.test.ts` 预期红并登记 `red-list.json`（第 19 条），U3.1 用严格 Decoder 修复后转绿。
- **U2.5 分步命令（算法零 IO）**：`algorithms.ts` 新增 `schedule-view:time-config:save:v1`（`TimeConfigDraft → validateTimeConfig → POST /api/v1/time-configs` 写请求构造）、`buildBindTimeConfigRequest` / `buildUnbindTimeConfigRequest`（`PATCH /api/v1/schedules/{id}`，null=显式不提供作息）；`algorithm-provider.ts` 注册该算法；manifest `provides.algorithms` 同步。三者均为纯构造，实际写仍由调用方经既有 `data.write` 执行，**不新增端点**。
- **U2.6 无作息路径**：
  - `schedule-view/src/core/time.ts`：`resolveEntryInterval(entry, null)` / `calculateDurations(entry, null)` 通过重载返回 `{kind:"unresolved"}`——**未换算**，与"节次缺失/时间非法"的 `null`（无效）严格区分；旧调用点传数组时类型与行为不变。
  - `course-import/src/core/configBinding.ts`：`resolveSelectedConfigId` 不再默认绑定第一份配置；`describeCoverageChoices` 给出"保留节次不关联作息"与"补齐作息后重选"两条路径并明示**不会自动解绑**。
  - `shell/page.ts`：`loadConfigs` 改用上述决策（未选过 → `timeConfigId=null` + 提示）；`autoReleaseConfigIfInsufficient` 改为 `warnConfigCoverage`，只提示、不再修改绑定状态。

#### 测试

| 测试文件 | 覆盖 | 结果 |
|---|---|---|
| `course-import/src/core/importDraft.test.ts` | 五来源同构、作息失败不阻断课程、网页直映射与证据本机化、extras 导入侧守恒、空草稿不可发布 | 5/5 通过 |
| `course-import/src/core/regionTranscript.test.ts` | 文本层/区域转录进同一 TimeConfigDraft、识别不出保持空草稿、部分行问题、区域证据不外传 | 5/5 通过 |
| `course-import/src/core/extrasChain.test.ts` | FieldRow→DraftEntry→PublishEntry 字段守恒、`review_conflict` 复核态、confidence 明示 | 3/3 通过 |
| `course-import/src/core/configBinding.test.ts` | 不默认绑定第一份、配置消失回 null、缺覆盖两选项且不自动解绑 | 3/3 通过 |
| `schedule-view/src/core/timeConfigSave.test.ts` | 合法→POST 构造、失败→null 请求、绑/解绑 PATCH、算法清单与源码零 IO | 4/4 通过 |
| `schedule-view/src/core/time.test.ts`（追加） | `slots=null` → unresolved；空数组仍是覆盖不足 | 通过 |
| `schedule-view/src/ui/data.test.ts`（新增） | schedule-view 归一致 extras 断链点 | **预期红**（登记 red-list 第 19 条，U3.1 转绿） |
| `algorithms.test.ts` / `algorithm-provider.test.ts`（更新） | 算法清单由 2 个增至 3 个 | 通过 |

#### U2 门禁结果

| 项 | 结果 |
|---|---|
| `npm run typecheck` | **通过** |
| `npm test` | **19 failed / 610 passed**；失败集合与 `red-list.json` **19/19 逐条相等**，无清单外意外红 |
| `cargo test -p sched-server` | 未改 Rust，保持 U1 的通过状态 |
| `validateTimeConfig` 唯一源 | 全仓唯一定义于 `schedule-view/src/core/validate.ts`；调用方均在 schedule-view 内（含新算法） |
| 端点 | 仅使用既有 `/api/v1/time-configs`、`/api/v1/schedules/{id}`；无新增服务器/Host 端点 |
| 默认绑定/静默解绑 | 代码中已无 `configs[0]` 默认绑定与自动解绑分支；反向测试覆盖 |
| `schedule-view/src/ui/**` 边界 | 仅新增测试 `data.test.ts` 与在 `algorithm-provider.ts` 注册纯算法（U2.5 指定的算法注册点）；未改 `data.ts` 实现 |

#### U2 未完成项 / 缺证据

- `shell/page.ts` 仍走既有解析管线，尚未把页面状态整体切到 `ImportDraft`（纯适配器与测试已就绪；切换属 U3/U5 的页面重构，避免本轮同时改 112KB shell 与 U3 的 ui 重构）。
- PDF 页/区域**选择与预览 UI**、截图本机留存属动态项：缺启动器与浏览器工具链（U7.1/U7.2），当前只有纯模型与测试。
- 网页抓取、PDF 上传、分步保存的真实端到端操作属 U7 E2E；本轮以夹具 + 纯函数证据交付。
- `ImportDraft` 尚未成为 `page.ts` 的唯一类型来源；`DraftEntry` 仍是页面内草稿结构（两者字段一致，导入适配器负责桥接）。

### U3.1 严格 Decoder + data.ts extras 归一化（子阶段报告）

**状态：完成（U3.2/U3.3 待续）**

#### 实现

- `plugins/builtin/schedule-view/src/ui/decoder.ts` 由契约骨架转为实现：
  - `ENTITY_SPECS` 与 `fixtures/ui-contract/decode-whitelist.json` 逐实体逐字段一致（契约测试机械核对 type/required/nullable/nonEmpty/values/min/max/gteField/gtTimeField/maxLength）。
  - `decodeRows`：非对象行 `not_object`；必填缺失 `missing_field`；类型/枚举/范围/跨字段约束分别 `wrong_type`/`bad_enum`/`out_of_range`；`time_config_id` 显式 null 成功、字段缺失失败；无效行不进入 `items`，失败清单全量保留。
  - `safeDisplay`：转义 `<>&"'` 并截断到 120 字符，仅用于诊断；`received` 不进任何渲染字符串。
  - `decodeSchedule/decodeEntry/decodeTimeSlot/decodeUser/decodeTimeConfig` 复用同一套规则与路径（`kind[index].field`）；未知实体抛 `UNKNOWN_ENTITY_KIND`。
- `ui/data.ts` 的 `normalizeEntry` 增加 extras 解析（TEXT/对象 → 对象，非法为 null）；`core/types.ts` 的 `ScheduleEntry` 增加 `extras` 字段（ADR-7 只增不改）。

#### 门禁结果

| 项 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | **9 failed / 621 passed**；decoder 9 条 RED 与 `data.test.ts` 断链点**全部转绿**；剩余 9 条为 U3.2/U3.3 的 viewmodel(5)+render-model(4) |
| 契约一致性 | `ENTITY_SPECS` vs `decode-whitelist.json` 全字段一致 |
| 兜底默认值 | `data.ts` 的 `s()`/`n()` 仍服务于旧消费者（U3.6 切换后移除）；新 Decoder 路径零兜底 |

#### 未完成

- U3.2 `buildSchedulePageViewModel`、U3.3 `toRenderModel`、U3.4 Action dispatch、U3.6 五个 data.ts 消费者切换均未开始；`red-list.json` 保持 19 条作为 U3 门禁的完整清单。

### U3.2 / U3.3 PageViewModel 与 RenderModel（子阶段报告）

**状态：完成；U3.4/U3.5/U3.6 待续**

#### 实现

- `ui/viewmodel.ts`：
  - `selectRenderForm`：`preferredForm !== "auto"` 直接采用；auto 下 `<768 → mobile`、有作息 → `week`、无作息 → `slot`；auto 永不产出 list（`BP_MOBILE_PX=768` 暂存于此，U4.2 迁到 styles.ts 唯一来源）。
  - `buildSchedulePageViewModel`：定位当前学期已发布课表；`deriveCurrentWeek` 由 `term_start_date` 周一为起点纯计算；日期区间 `YYYY-MM-DD 至 YYYY-MM-DD`；`timeConfigLabel` 为「作息：名称 vN」或「未提供作息」；toolbar 的 `canPrev/canNext/canToday`、缩放可用性、形态均由显式输入推导。
  - 四形态 body：`week`（真实分钟线性几何、标尺、7 列、冲突计数、segments/aria）、`slot`（rowspan 合并）、`mobile`（按星期切换 + 比例条）、`list`（等价列表）；**每次只构建当前 `render.form` 一种**。
  - phase：无该学期课表 → `load-error` + 三要素错误 notice；本周无课 → `empty`；解码失败非空 → warning notice（`received` 不进入任何显示字符串）。
  - `pxPerMinute` 严格限制在 `[0.8, 1.2]`；`revision` 原样携带。
- `ui/render-model.ts`：`toRenderModel` 输出 `{form, phase(PhaseModel), toolbar, meta, notices, body, picker}`；`ready` 的 PhaseModel 为空文案，`empty/load-error/loading/permission-error` 给出显示文案与 actionId；`picker` 恒为 null（多周实例选择由 shell 挂载，不静默取 `weeks[0]`）。
- `red-list.json`：19 条 RED 全部转绿并核销为 `retired`，`count=0`。

#### 门禁结果

| 项 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | **630 passed / 0 failed**（54 个测试文件）；VM 黄金夹具、767/768/769 形态矩阵、空周、warning notice、load-error、RM 无实体泄露与「只构建当前形态」全部转绿 |
| 无实体泄露 | RM JSON 键结构中无 `entry`/`course_name`/`teacher`/`location`/`weeks`/`extras`/`confidence`/`logical_entry_id` |
| 纯函数约束 | VM/RM 源码无 `Date.now`/`Math.random`/`window`/`document`/`fetch`（contract.test 扫描） |

#### 未完成

- **U3.4**：Action ID dispatch 表与 `open-discussion` 深链生成尚未落到 shell；`schedule-page.ts` 仍 import `../../../discussion/src/core/route`。
- **U3.5**：VM 已产出 notices/phase，但页面 shell 尚未消费（仍走旧渲染路径）。
- **U3.6**：`schedule-page.ts` / `publish-page.ts` / `time-config-page.ts` / `algorithm-provider.ts` / `shell.ts` 五个 `data.ts` 消费者尚未切到 Decoder；`data.ts` 的 `s()/n()` 兜底仍在服务旧页面。
- 动态 UI 证据（真实焦点/滚动/键盘/ARIA 生效）仍待 U7.1/U7.2。

### U3.4 / U3.5 Action dispatch 与失败可见性（子阶段报告）

**状态：完成；U3.6 按用户决定与 U5 页面重构合并**

#### 实现

- 新增 `ui/actions.ts`：
  - `discussionDeepLink({scheduleId, logicalEntryId, entryDate})` 按 §6.6 公开路由约定生成 `/plugins/discussion/s/.../e/.../d/...`，参数逐个 `encodeURIComponent`。
  - `planAction(action, ctx)` 把 `{actionId, payload}` 翻译为 `route / refresh / reducer`：`nav.*` 走宿主路由，`refresh` 只重取数据，`open-discussion` 生成深链，其余交页面 reducer。
- `schedule-page.ts` 删除 `import { buildDiscussionRoute } from "../../../discussion/src/core/route"`，两处导航改用 `discussionDeepLink`（测试断言源码不再包含该 import 与函数名）。
- U3.5 失败可见性：
  - `data.ts` 的 `LoadedData` 增加 `decodeFailures`，`loadData` 对 8 类 Host 原始行跑 `decodeRows` 收集失败清单（不改变旧渲染路径）。
  - `schedule-page.ts`：`schedules` 整批解码失败且无可用学期 → `renderLoadFailure`（不渲染伪造数据）；存在部分失败 → 页面顶部 warning notice，只报数量，不出现 `received` 原文。

#### 门禁结果

| 项 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | **635 passed / 0 failed** |
| 跨插件私有依赖 | `schedule-page.ts` 无 `discussion/src/core/route` / `buildDiscussionRoute`（测试 + grep 双证） |
| 失败可见性 | 整批失败 → load-error；部分失败 → warning notice；均不泄露 diagnostic received |

#### 未完成

- **U3.6**（按用户决定后置）：三页仍以 `data.ts` 归一化结果渲染；`toRenderModel` 尚未进入页面渲染；`data.ts` 的 `s()/n()` 兜底仍在服务旧页面。计划与 U5 页面重构合并，届时删除旧归一化入口并让 `data.test.ts` 之外的消费者全部切到 Decoder/VM/RM。
- 页面级 notices/phase 目前只覆盖「解码失败」这一条；完整的 VM 驱动渲染随 U3.6/U5 落地。
- 动态证据（真实 notice 可见性、load-error 呈现）待 U7.1/U7.2。

### U4 Tokens / 十组件 / 四态命名 slot（阶段报告）

**状态：完成（组件尚未接入页面渲染，随 U3.6/U5 合并）**

#### 实现

- **U4.1 component tokens**：`frontend/src/tokens.css` 新增 component 段 20 个 `--sv-*`（卡片/单元格/工具栏/通知/网格/节次/移动卡/列表/选择器），全部映射到 primitive/semantic；头注释「三层」从此与实现一致。
- **U4.2 断点单一来源**：`ui/styles.ts` 导出 `BP_MOBILE_PX=768`、`BP_NARROW_MAX_PX=520`；生成 CSS 用模板插值 `max-width: ${BP_MOBILE_PX - 1}px`（767）与 `${BP_NARROW_MAX_PX}px`；`viewmodel.ts` 从 styles 导入常量（删除本地定义）；`frontend/src/styles.css` 壳层派生点由 768 改 767 并注明允许派生点 ②；所有 `@media` 条件内无 `var()`。
- **U4.3 十组件**：`ui/components/` 下 `schedule-toolbar`、`schedule-meta-bar`、`week-grid`、`entry-card`、`slot-grid`、`mobile-card-list`、`equivalence-list`、`notice-stack`、`state-slot`、`instance-picker`；均为纯字符串渲染（Node 可测），只接收显示模型，输出 `data-sv-*` 与 actionId；`index.ts` 的 `renderSurface(rm)` 产出 `{status, notice, body, picker}` 四个显式槽。
- **U4.4 四态命名 slot**：`frontend/src/ui/states.ts` 新增 `StateSlots{status,notice,body}`、`isStateSlots`、`slotForState`、`createStateSlots`；四个渲染函数只写 `status` 槽，不再清空同容器 notice/body；旧式单容器调用保持兼容。
- **契约表补全**：`fixtures/ui-contract/data-sv.json` 增加 `data-sv-weekday` / `data-sv-entry` / `data-sv-week` 三个 payload 钩子（实例选择与星期切换），仍为唯一白名单来源。

#### 测试

| 测试文件 | 覆盖 | 结果 |
|---|---|---|
| `ui/components.test.ts` | 周表/窄窗只建当前形态、显式 list、空态、整批失败 assertive、InstancePicker 上送、data-sv 白名单、组件源码不读 Host/实体/路由 | 9/9 通过 |
| `ui/breakpoints.test.ts` | 768/520 常量、派生 767、无 `@media var()`、壳层 767 | 3/3 通过 |
| `ui/tokens.test.ts` | 三层结构、20 个 `--sv-*` 全部定义并消费、组件样式无自造色值 | 3/3 通过 |
| `frontend/src/states.test.ts` | 显式 slot 只写 status、旧式单容器兼容 | 2/2 通过 |

#### 门禁结果

| 项 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | **651 passed / 0 failed** |
| `npm run build` | 通过（`dist/assets/app.js` 765.6kb） |
| 断点扫描（17.6 范围） | schedule-view `src/**` 无 768 字面量派生，仅 styles.ts 的 767/520 插值；壳层 styles.css 为登记派生点 |
| 组件边界 | `ui/components/**` 无 `host.`/`.entry`/`ctx.navigate`/`data.query` |

#### 未完成

- 组件尚未接入 `schedule-page.ts` 的渲染（页面仍走旧 DOM 构造）；`renderSurface` 与 `dispose/revision` 的接线属 U3.6/U5。
- computed style、跨 Shadow Root 实际生效、键盘遍历与 live region 播报属浏览器层证据，待 U7.1/U7.2。
- `--sv-*` 视觉数值沿用 3.0 设计研究基调，未做新一轮设计研究；U5.9 截图门禁中以实际改版时再调（调整只改 tokens.css）。

### U3.6（部分）+ U5 课表体验与生命周期（阶段报告）

**状态：核心链路完成；C7/C14 与动态证据未完成**

#### 实现

- **页面数据链路切换（U3.6，schedule-view 部分）**：`ui/schedule-page.ts` 重写为
  `Host raw → decodeRows/decodeUser → DomainData → buildSchedulePageViewModel → toRenderModel → renderSurface`；
  页面不再调用 `data.ts` 的静默归一化。`LoadedData`/`loadData` 仍服务 publish/time-config/algorithm-provider 三处（见未完成）。
- **生命周期（U5.7）**：
  - `index.ts` 三个路由回调直接 `return render*`，不再 `void` 丢弃 Promise；进入配置/发布页前调用 `disposeSchedulePage()`。
  - 页面运行时持有 `AbortController`、`revision`、幂等 `dispose`（释放点击/键盘监听、退订 sync）；`shouldWriteDom` 在每次异步续段写 DOM 前核对 `signal.aborted` 与代次。
  - `host.onSync` 改为 `async onSync(cb): Promise<Unsubscribe>`，桥接 Tauri `event.listen` 的异步退订；浏览器模式返回 noop。页面在 dispose 时调用。
- **状态与恢复（U5.1/U5.2/U5.3）**：
  - `ui/page-state.ts` 提供 `reduceUiAction`（前后周/回本周/缩放/形态/星期/关键字）、`restoreViewState`（只认合法字段）、`focusSelectorFor`、`shouldWriteDom`。
  - ViewState 持久到插件私有 `dataStore`；刷新与 sync 回调只重取数据并重建 VM，不重置筛选/周次/缩放。
  - 重渲染前记录 `data-sv-focus-key` 与周表 `scrollTop`，渲染后恢复；找不到原目标时焦点回落到 meta bar。
- **体验动作（U5.5/U5.6）**：形态切换 `schedule.view.form`、窄窗 `mobile.day`、缩放、刷新；组件输出 `data-sv-action` + payload 钩子；content 上做点击与 Enter/Space 委托，统一走 `handle(UiAction)`；通知经 `aria-live` 输出。
- **多周实例选择（U5.4）**：`InstancePicker` 组件与契约已就绪；当前页面始终带具体周次，尚不存在「全部周」模式，因此未接线（C7 未完成）。

#### 测试

| 测试文件 | 覆盖 | 结果 |
|---|---|---|
| `ui/page-state.test.ts` | 周导航边界、缩放区间、形态/星期动作、刷新保留筛选、恢复越界回退、焦点选择器、代次守卫 | 6/6 通过 |
| `ui/lifecycle.test.ts` | onSync 无 Tauri 返回 noop / 有 Tauri 交还真实退订；路由 Promise 与 dispose 源码断言 | 3/3 通过 |
| 全量 | 既有 653 + 新增 | **662 passed / 0 failed** |

#### 门禁结果

| 项 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | **662 passed / 0 failed** |
| `npm run build` | 通过（`dist/assets/app.js` 764.3kb） |
| `void render*` 残留 | 0（lifecycle 测试源码断言） |
| onSync 丢弃退订 | 0（桥接测试） |

#### 未完成 / 缺证据

- **C7 多周实例选择**：缺「全部周」视图模式；`InstancePicker` 未挂载。
- **U5.8 配置页交互修补**：`time-config-page.ts` 仍为旧实现（未走 Decoder→VM→RM）。
- **U3.6 其余消费者**：`publish-page.ts`、`time-config-page.ts`、`algorithm-provider.ts`、`shell.ts` 仍用 `data.ts` 归一化；`data.ts` 的函数入口未删除。
- **U5.9 动态证据登记表**：`docs/reports/**` 归验证 Agent，本轮未写；C 组动态项（真实焦点/滚动/键盘/live region/窄窗截图）全部标「缺证据（待 U7.1/U7.2）」。
- sync 退订与 dispose 的**真实环境监听器计数**属浏览器层证据，缺证据。

### U6.2 / U6.3 机械检查套件（阶段报告）

**状态：核心套件 + U6.1b + 一致性清理完成；U6.4 仅机械等价，运行时统一未重构**

#### 实现（`scripts/checks/**`，零依赖 Node ESM，在仓库根执行一条命令）

| 脚本 | 检查 | 对应条目 |
|---|---|---|
| `pure-core.mjs` | 前端 pure core 禁用 `invoke(`/`document.`/`fetch(`/`localStorage`/`Date.now(`/`Math.random(`；Rust core 禁用 `std::fs/process/net`、`reqwest`、`#[cfg(target_os)]` | E1 / H4 |
| `deps.mjs` | 组件不得 import Decoder/data.ts/Host/registry、不得导航；ViewModel 不得 import Component；插件间不得私有 import | ADR-17 17.1 / D8 |
| `contracts.mjs` | actions 唯一、aria 文案齐全、`data-sv-action` 与 actionId 逐值一致、槽位为 status/notice/body、白名单主键与 `time_config_id` 语义 | D7 / 17.2 |
| `breakpoints.mjs` | `BP_MOBILE_PX=768`、派生 767、narrow 520；范围内无未登记断点、`@media` 无 `var()`；壳层派生 767 | D12 / 17.6 |
| `manifest-apis.mjs` | 按 `host.<method>` 真实调用集合推导 API 分组，与 `requiresHostApi` 双向比对 | E5 / U6.2 |
| `plugin-parity.mjs` | 五个内置 manifest 的 kind/pluginId/两规范版本/内核区间/requiresHostApi/author 与动态安装校验同口径；main.ts 两条路径共享 `resolveEnabled` + `makePluginContext` | E7 / U6.4 |
| `visual-gate.mjs` | 17.8：`--visual --base=<rev>` 时校验改动文件集合 ⊆ allowlist，并对 denylist 逐文件比对 base/当前 SHA-256；未传 `--visual` 只输出清单与哈希 | D14 |

- `run-all.mjs` 聚合全部检查，任一失败退出码 1（E8 的阻断行为）。
- 因 `manifest-apis` 首次运行发现真实漂移，按「代码向契约收敛」修正声明：compare 补 `session.current`；course-import 去掉未调用的 `data.write`，补 `data.store`/`session.current`/`platform.eduBrowser`/`platform.openExternal`/`platform.recentImportFiles`/`platform.readImportFile`；onboarding-admin 补 `data.store`/`session.login`；schedule-view 补 `data.store`/`session.current`/`sync.onSync`/`sync.status`。

#### U6.1b slots 双向夹具

- `core/tests/compare_test.rs` 夹具输入增加可选 `mode`，`slots` 模式走 `to_slot_intervals`（`[start, end+1)`）；新增 4 个 `fixture_slots_*` 用例读取与前端**同一批** `fixtures/compare/slots-*.json`。
- `compare/src/core/fixtures.test.ts` 的 slots 用例由「仅结构加载」升级为**逐字段语义等价**断言。
- 结果：同一批夹具在 Rust（`cargo test -p sched-core`）与 TS（`npm test`）双侧全部通过。

#### U6.5 一致性清理

- `host.ts` onSync 注释与实现一致（`Promise<Unsubscribe>`）；
- `ui/data.ts` 头部标注「迁移期旧归一化，新代码禁用」；
- `schedule-view/README.md` 版本口径改为 `DEV-GUIDE-3.2`/`PLUGIN-GUIDE-3.2`/`3.2.0`，新增「V3.2 架构（ADR-17）」与迁移期例外说明。

#### 门禁结果

| 项 | 结果 |
|---|---|
| `node scripts/checks/run-all.mjs`（仓库根） | **7/7 通过** |
| `cargo test -p sched-core` | 通过（含 4 个 slots 夹具） |
| `npm test` | **666 passed / 0 failed** |
| `npm run typecheck` / `npm run build` | 通过 |

#### 未完成 / 缺证据

- **U6.4 运行时统一（已补齐）**：bundle 与 Blob 两条路径在代码层合并到 `registry.activatePluginModule`（入口解析统一为 `resolvePluginEntry`），`plugin_dynamic.test.ts` 增加双路径同序执行与同一失败文案的运行测试；`plugin-parity.mjs` 断言该唯一调用点。动态路径的 manifest 安装校验仍在 Rust 侧，属分层职责，不是缺口。
- **九要素扫描**：未实现（需规格文件路径参数；§10 任务块在仓库外附件中）。
- 17.8 visual-gate 尚无「被标记为纯视觉」的真实提交可验证，仅完成脚本与清单。
- 其他插件（course-import/compare/discussion）样式里的历史断点未纳入 3.2 门禁范围，按 §17.6 登记为技术债。

### U5 缺口补齐 + U3.6 消费者收敛（子阶段报告）

**状态：C7/U5.8/两个消费者完成；publish-page 仍待切换**

#### 实现

- **C7 多周实例选择**：
  - `ViewState.weekNo = 0` 表示「全部周」；VM 聚合该课表全部有教学周的条目，前后周禁用、`canToday=true`、`weekFilter=0`、日期区间留空。
  - 工具栏新增「全部周」按钮（`filter.week` + `data-sv-week=0`）；`reduceUiAction` 支持切到 0 与回到具体周（夹在 1..totalWeeks）。
  - 页面在「全部周」点击多周课程时渲染 `InstancePicker`（候选 = `domain.weeks` 的去重周次），选择后上送 `schedule.pick.instance` 并跳转 discussion 深链；单实例课程直接定位，不弹选择器；**无 `weeks[0]` 静默取值**。
- **U5.8 配置页交互**：
  - `isConfigDraftDirty`（纯函数）判定改名/改节次为脏、行序变化不算脏；切换配置前 `confirm` 保护未保存草稿。
  - 校验失败时错误摘要 `role="alert" aria-live="assertive" id="tc-error-summary"`；节次输入在错误态设置 `aria-invalid` 与 `aria-describedby`。
  - 模板确认勾选即时控制创建按钮禁用（原有行为，已回归覆盖）。
- **U3.6 消费者收敛**：
  - `schedule-page.ts`（上一阶段）与 `algorithm-provider.ts` 已切到 `decodeRows`；后者把留言的物理修订 id 解析回逻辑身份。
  - `shell.ts` 的 `requireLogin` 改为最小 `LoginProbe` 接口，不再依赖 `data.ts` 的 `LoadedData`。
  - `publish-page.ts` 仍使用 `data.ts`（45KB，未在本次范围内重写）。

#### 测试

| 测试文件 | 覆盖 | 结果 |
|---|---|---|
| `ui/viewmodel.test.ts`（追加） | 全部周聚合、前后周禁用、`weekFilter=0`、日期区间留空 | 通过 |
| `ui/page-state.test.ts`（追加） | `filter.week` 0/越界/回具体周；配置脏检查（改名/改钟点/行序） | 通过 |
| `ui/algorithm-provider.test.ts` + fixtures | 严格解码后 impact/publish 夹具补齐真实 DB 字段，全部通过 | 通过 |

#### 门禁结果

| 项 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | **669 passed / 0 failed** |
| `npm run build` | 通过 |
| `node scripts/checks/run-all.mjs` | **7/7 通过** |

#### 未完成 / 缺证据

- **publish-page** 未切 Decoder/VM/RM；`data.ts` 的函数入口仍保留给它（`data.test.ts` 仍绿）。
- C7 的真实点击/弹层交互、U5.8 的勾选即时禁用与键盘焦点属浏览器层证据，待 U7.1/U7.2。
- 配置页仍未改用 `StateSlot` 组件（仍用 `ctx.states` 的兼容签名）。

### U3.6 收尾：`data.ts` 改为 Decoder 严格适配层

**状态：完成**

#### 实现

- `ui/data.ts` 重写：删除 `s()/n()/rec()` 静默兜底与 `normalize*` 系列；`loadData` 对 8 类实体统一走 `decodeRows`/`decodeUser`，非法行只进 `decodeFailures`。
- 留言的 `logical_entry_id`（物理修订 id）统一解析回逻辑身份；`LoadedData` 仍保留发布页/配置页所需的最小投影。
- `publish-page.ts` 与 `time-config-page.ts` 在顶部显式展示解码失败 warning（只报数量，不泄露 `received`），不再静默丢行。
- `data.test.ts` 删除；其 extras 断言迁入 `decoder.test.ts`（`decodeEntry` 保留 extras 对象）。

#### 门禁结果

| 项 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | **669 passed / 0 failed**（67 个测试文件） |
| `npm run build` | 通过 |
| `node scripts/checks/run-all.mjs` | **7/7 通过** |
| 旧兜底残留 | `data.ts` 无 `s()/n()`/`normalize*`；全仓数据入口只剩 `decoder.ts` |

#### 未完成 / 缺证据

- 发布页/配置页仍是旧 DOM 构造（未走 `renderSurface` 组件），但数据入口已严格化；组件化属后续视觉/体验迭代，不影响 3.2 的门禁条目。
- 两页的解码失败提示只有静态代码路径，真实呈现属动态证据（U7）。

### U7.1 启动器（本地静态服务）

**状态：完成（浏览器形态实测可拉起）**

#### 实现

- 新增 `scripts/launcher/serve.mjs`：零依赖 Node 静态服务，只绑 `127.0.0.1`，默认端口 5173（`--port`/`PORT` 可改）；SPA/hash 路由未知路径回落 `index.html`；路径做根内校验；带 MIME 与 `no-store`。
- 未安装任何新工具（遵守 9.3 与「本轮不引入浏览器工具链」）。
- 使用前提：`cd frontend && npm run build` 生成 `dist/`。

#### 实测记录

| 命令 | 结果 |
|---|---|
| `node scripts/launcher/serve.mjs --port=5183`（仓库根） | 正常监听，打印 `http://127.0.0.1:5183/` |
| `Invoke-WebRequest http://127.0.0.1:5183/` | **200**，258 字节（index.html） |
| `Invoke-WebRequest http://127.0.0.1:5183/assets/app.js` | **200**，782,392 字节 |
| 浏览器打开首页 | **PASS**：h1「课表比对」、导航（首页/设置/引导与管理/课表/导入/比对/感想留言）、未登录引导与「去登录」；控制台无未捕获错误（截图见临时目录 `page.jpg`，未入库） |

- 浏览器形态是**壳/骨架**：非 Tauri 环境 host 走内存回退、不触网；真实数据联调仍需 `cargo run -p sched-client`（桌面）或 `cargo run -p sched-server -- --mode=server`（服务器，参数以 `main.rs/env.rs` 实测为准）。

#### 未完成 / 缺证据

- 启动器只覆盖浏览器形态；桌面/服务器形态的命令行参数未实测。
- 浏览器工具链（Playwright 类）尚未引入，U7.2/U7.3/U7.4 的自动化截图、DOM 断言、E2E 与视觉回归仍为「缺证据」；引入需按 U7.2 走候选比较 → 提案 → 用户批准 → portable 落地。
- 动态项（焦点/滚动/键盘/live region/窄窗/实例选择真实交互）在 U7.2 前保持缺证据。

### 工具链完整配置与验证（U7.2-lite + U8.1 前置）

**状态：完成（本机已验证；Playwright 类工具未引入，改用零依赖 CDP）**

#### 配置

| 项 | 处理 |
|---|---|
| 图标 | `client/icons/icon.ico` 由 126B（空图案）替换为 6 尺寸真实 ICO（2166B），脚本 `scripts/gen-icon.mjs`（零依赖 PNG→ICO） |
| NSIS | Tauri 缓存的 NSIS（7.18MB，含 `makensis.exe`）复制到 `.toolchain/nsis`，换机不再依赖联网 |
| WebView2 离线包 | 下载到 `.toolchain/webview2`：`MicrosoftEdgeWebView2RuntimeInstallerX64.exe`（215MB）+ `MicrosoftEdgeWebView2Setup.exe`（1.9MB） |
| 离线安装模式 | `client/tauri.conf.json` 设 `webviewInstallMode = offlineInstaller`（安装时不再联网） |
| 浏览器验证 | 新增 `scripts/checks/browser-smoke.mjs`：零依赖 CDP，复用系统 Edge，断言标题/h1/导航/无未捕获异常 |
| 打包脚本缺陷 | `build-installer.mjs` 原先按 `find(*-setup.exe)` 取包，会误取旧 3.0.0；已改为按 `sched-client_<version>_x64-setup.exe` 精确匹配（回退取最新） |

#### 验证证据

| 验证 | 结果 |
|---|---|
| CDP 冒烟 `browser-smoke --url=http://127.0.0.1:5199/` | **passed=true**：title「课表比对」、h1 非空、7 个导航、`exceptions: []`，退出码 0 |
| 安装包构建 `node scripts/build-installer.mjs` | 成功：`sched-client_3.2.0_x64-setup.exe` **315,768,013 B（301MiB）**，FileVersion/ProductVersion = 3.2.0 |
| 静默安装 `/S /D=E:\sched-install-test` | exit 0；`app\sched-client.exe`(16.7MB)、`app\resources\system.schedpkg`(1.94MB)、`devkit.zip`(91MB)、`uninstall.exe` 齐全 |
| 客户端启动 | 进程 6 秒后仍存活，无立即崩溃 |
| 静默卸载 | exit 0；`app\` 被移除，根目录保留（data 设计保留），测试目录已清理 |
| Linux 构建 `node scripts/build-server-linux.mjs` | 成功：`sched-server-3.2.0-linux-x86_64.tar.gz` **4,571,254 B**，含二进制 + systemd unit + 部署.md |
| WSL 服务器冒烟 | `/api/v1/hello` → `serverVersion=3.2.0`、`schemaMin/Max=1`、dev-guide 3.2；`/` → **404**（无页面路由）；`/api/v1/users` → **401**；`/api/dev-guide` 23,382 B |
| 封版 | `release/3.2.0/` 13 个文件（含 setup exe 与 server tar.gz），`SHA256SUMS` 复核一致 |

#### 仍未配置 / 未验证

- **Playwright 类完整浏览器工具链**：未引入；当前用 CDP 冒烟覆盖「页面可加载」级别，C 组细粒度交互/截图基线仍缺证据。
- **干净 VM（G10）与 systemd（H3）**：本机新目录安装/卸载已验证，非全新 VM/Linux 主机。
- **服务器登录冒烟**：本次只验证 hello/根路径/鉴权 401；占坑登录已由 Rust 集成测试覆盖。

### U8 交付封装（默认不部署）

**状态：完成（默认不部署）**

#### 产物

- `release/3.2.0/`（脚本生成，共 13 个文件）：
  - `setup-3.2.0-x64.exe`（301MiB，内置 WebView2 离线安装包、system 包与 devkit）
  - `sched-server-3.2.0-linux-x86_64.tar.gz`（4.57MB，含二进制 + systemd unit + 部署说明）
  - `docs/`：开发改造规范（DEV-GUIDE-3.2）、插件开发规范（PLUGIN-GUIDE-3.2）、README、IMPLEMENTATION_REPORT
  - `packages/`：6 个 `.schedpkg`（5 个插件包 + `kernel-3.2.0.system.schedpkg`）
  - `BUILD_INFO.json`：spec/devGuide/pluginGuide/kernel/schema、git commit、构建时间、产物清单、缺失/内置说明
  - `SHA256SUMS.txt`：由脚本对实际产物逐个计算（禁止手写），`--verify` 复核全部一致
- 打包脚本 `scripts/pack-schedpkg.mjs` 版本口径同步为 3.2；六个包 `verify` 全部 **OK**（含内容哈希回填）。
- `build-installer.mjs` 修正「误取旧版本安装包」的缺陷；`make-release-3.2.0.mjs` 生成 + `--verify`。

#### 制品状态

| 制品 | 状态 |
|---|---|
| `setup-3.2.0-x64.exe` | **已构建并验证**（静默安装/启动/卸载通过） |
| `sched-server-3.2.0-linux-x86_64.tar.gz` | **已构建并验证**（WSL musl；hello 3.2.0 / `/` 404 / 受保护端点 401） |
| `source/{version}/` 与 devkit | 已内置于安装包 `app/resources/`，首启释放；不在 release 目录重复摆放 |

#### 验收（U8.4 范围内）

| 条目 | 状态 | 依据 |
|---|---|---|
| G7 自身 `.schedpkg` 合法完整、无秘密/数据 | **完成** | 六个包 `verify` OK；打包规则排除 `.env`、数据库、私钥、测试与夹具 |
| G1 产物与启动（server 无页面 / Windows 安装本地渲染） | **完成** | server `/` → 404、`/api/v1/hello` 3.2.0；Windows 静默安装 exit 0、客户端启动存活、本地渲染（CDP 冒烟 passed） |
| G10 全新环境离线安装/卸载/无全局残余 | **缺证据** | 本机新目录安装/卸载已验证；缺干净 VM 与全局残余对照 |
| G12 缺证据诚实 | **完成** | 本文件逐阶段列出缺证据项，未以静态代动态 |

#### 部署纪律

- 本轮**未部署**任何服务器；如后续授权部署，必须附：目标环境、备份位置、版本与哈希、回滚步骤（缺一不执行）。

### U8.2 §11 验收逐项自检（92 条）

状态只取「完成 / 未完成 / 缺证据」。动态项在 U7.1 启动器与 U7.2 工具链之前一律「缺证据」，不以静态断言代替。

#### A 组：认证与容量（10）

| # | 状态 | 证据 / 缺口 |
|---|---|---|
| A1 | 完成 | `auth_login_claim.rs` claim 四表同事务 |
| A2 | 完成 | 同文件错误密码前后行数对照 |
| A3 | 完成 | 满员 409 + 零写入 |
| A4 | 完成 | 满员既有账号 200 |
| A5 | 完成 | 4 并发同名仅一行、无 USERNAME_TAKEN |
| A6 | 完成 | 空/65 字/控制字符 400；`identity_test` 管理员入口同规则 |
| A7 | 完成 | disabled 401、不复活、COUNT 仍占名额 |
| A8 | 完成 | `limits.rs` 唯一落点；`from_env` 免疫；7 行库只禁新增；200+{user}+Cookie 未变 |
| A9 | 完成 | `identity_test` 最近 20 条登录 |
| A10 | 完成 | `SCHEMA_VERSION=1`、握手 `[1,1]`、17 表未改 |

#### B 组：导入与节次/作息（12）

| # | 状态 | 证据 / 缺口 |
|---|---|---|
| B1 | 完成 | `importDraft.test.ts` 五来源同构 |
| B2 | 完成 | 作息失败不阻断课程 |
| B3 | 完成 | `importDraftFromWeb` 直映射；界面操作属 U7 |
| B4 | 完成 | 既有 `validate`/PDF 元数据测试（≤20MB/≤50 页/加密/无文本层） |
| B5 | 完成 | `regionTranscript.ts` + 测试；预览 UI 属 U7 |
| B6 | 完成 | `shell/publisher.test.ts`：捕获 `host.algorithmsInvoke` 的发布/影响分析请求体，断言键集合封闭且不含 PDF 头/Base64/页文本/HTML/页面地址 |
| B7 | 完成 | `resolveEntryInterval(entry,null)=unresolved` + 空数组区分 |
| B8 | 完成 | `configBinding` 反向测试（不默认绑定/不自动解绑） |
| B9 | 完成 | 分步命令独立 + 算法零 IO；界面分步呈现属 U7 |
| B10 | 完成 | `extrasChain` + `decodeEntry` extras |
| B11 | 完成 | `validateTimeConfig` 唯一定义/调用源 |
| B12 | 完成 | 端点清单未增（仅 time-configs/schedules 既有） |

#### C 组：课表体验与生命周期（14）

| # | 状态 | 证据 / 缺口 |
|---|---|---|
| C1 | 完成 | 实测「回到本周」→ 第 11 周（11-16 至 11-22）；顺带修掉 `nowIso` 用 UTC 导致凌晨错一周（`viewmodel.test` 回归 + `04-current-week.png`） |
| C2 | 完成 | 下一周/上一周实测 11→12→10；点击课程卡跳 `#/plugins/discussion/s/…/d/2026-11-16`（修复卡片缺 `data-sv-entry`）；`05-week-prev.png`、`12-discussion-link.png` |
| C3 | 完成 | 第 12 周 → 点「刷新课表」→ 仍第 12 周；`08-refresh-keep-filter.png` |
| C4 | 完成 | 第 12 周 → 回首页再进课表页 → 仍第 12 周；`09-route-return.png` |
| C5 | 缺证据 | 焦点/滚动恢复已实现；缺 `activeElement` 动态记录 |
| C6 | 缺证据 | 移动卡组件（键盘委托）已实现；缺截图 |
| C7 | 完成 | 全部周：前后周禁用、聚合 5 门课；点 16 教学周课程弹出 InstancePicker（16 个周次选项）；`06-all-weeks.png`、`07-instance-picker.png` |
| C8 | 完成 | 767 只渲染 mobile 卡、768/769 渲染周表，边界精确；`11-width-*.png` |
| C9 | 完成 | 实测可访问性结构：`role=grid/gridcell/columnheader`、工具栏 `aria-label`、通知区 `aria-live=polite`、错误 `role=alert`、弹层 `role=dialog aria-modal` |
| C10 | 缺证据 | `Promise<Unsubscribe>` 桥接已测；缺真实监听器计数曲线 |
| C11 | 缺证据 | dispose 幂等已实现；缺直接测试与残留检查 |
| C12 | 完成 | 连续 3 次「下一周」：11→14（+3），课程数保持 5，无异常；`10-rapid-switch.png` |
| C13 | 完成 | `index.ts` 全部 `return render*`；lifecycle 源码断言 |
| C14 | 缺证据 | 脏保护/aria 已实现+纯测；缺勾选即时禁用动态证据 |

#### D 组：UI 契约与视觉映射（14）

| # | 状态 | 证据 / 缺口 |
|---|---|---|
| D1 | 完成 | `missing_field` 夹具与测试 |
| D2 | 完成 | `wrong_type`/`bad_enum`/`out_of_range`；无兜底 |
| D3 | 完成 | `time_config_id` null vs 缺失 |
| D4 | 缺证据 | 部分成功测试已过；缺动态截图 |
| D5 | 缺证据 | load-error 测试已过；缺动态截图 |
| D6 | 完成 | RM 键结构无实体泄露 |
| D7 | 完成 | `contracts.mjs` actionId 双向一致 |
| D8 | 完成 | `deps.mjs` 组件边界扫描 |
| D9 | 完成 | 无 discussion 私有 import + 路由测试 |
| D10 | 完成 | body 与 picker 槽同屏共存（`07-instance-picker.png`），槽名由 `renderSurface` 统一产出 |
| D11 | 完成 | `tokens.test.ts` 三层与 20 个 `--sv-*` 消费 |
| D12 | 完成 | `breakpoints.mjs` 767/768/769 与 `@media var()` |
| D13 | 完成 | 几何公式与 `PX_PER_MINUTE_*`/`DEFAULT_MIN_HIT_HEIGHT_PX` 均在 `core/layout.ts`（`positionByMinute`/`heightByMinutes`），VM 只调用，组件零公式 |
| D14 | 缺证据 | visual-gate 脚本与清单已就绪；无真实「纯视觉提交」可验证 |

#### E 组：GSE 与机械检查（10）

| # | 状态 | 证据 / 缺口 |
|---|---|---|
| E1 | 完成 | `pure-core.mjs` + 算法零 IO 测试 |
| E2 | 完成 | ImportDraft/VM/RM 各一处定义 |
| E3 | 完成 | Rust/TS 同一批 minutes+slots 夹具 |
| E4 | 完成 | 无 45 分钟折算常量；slots 独立类型 |
| E5 | 完成 | `manifest-apis.mjs` 逐插件比对 |
| E6 | 完成 | extras 跨插件夹具消费 |
| E7 | 完成 | bundle / Blob 两条路径统一经 `registry.activatePluginModule`（入口解析 `resolvePluginEntry`）；`plugin_dynamic.test.ts` 双路径同序执行、同一失败文案；`plugin-parity.mjs` 断言唯一调用点 |
| E8 | 完成 | manifest 漂移时 run-all 退出码 1（实际发生并修正） |
| E9 | 完成 | 容量/作息校验/深链构造各一处实现 |
| E10 | 完成 | host/data/states/schedule-view README 已对齐 |

#### F 组：性能与流量（8）

| # | 状态 | 证据 / 缺口 |
|---|---|---|
| F1 | 缺证据 | 无低端/限流环境实测（用户 2026-11-16 认可保留缺口） |
| F2 | 缺证据 | 无计时工具 |
| F3 | 缺证据 | 无前后对比（U7.3） |
| F4 | 缺证据 | 无 Long Task/CLS 采集 |
| F5 | 缺证据 | 未做 bench；仅功能测试 |
| F6 | 缺证据 | 未实测轮询字节 |
| F7 | 完成 | 只构建当前形态的构建计数测试 |
| F8 | 完成 | 报告未删除任何预算，缺证据均标注 |

#### G 组：交付与基线延续（12）

| # | 状态 | 证据 / 缺口 |
|---|---|---|
| G1 | 完成 | `setup-3.2.0-x64.exe` 静默安装/启动/卸载通过；server `/`→404、`/api/v1/hello`=3.2.0 |
| G2 | 完成 | 既有 `sync_test`（白名单、游标、断网读）通过 |
| G3 | 完成 | `session_test::wrong_fingerprint_login_rejected`、`tofu_update_fingerprint_gate`、`invalid_fingerprint_hex_rejected_at_construction` 全过 |
| G4 | 完成 | `governance_test`（记名/2-3/撤回/tally）通过 |
| G5 | 完成 | `discussion_test` 权限矩阵与三态通过 |
| G6 | 完成 | `foundation_test` 断言 dev-guide 3.2 |
| G7 | 完成 | 六个 `.schedpkg` verify OK，无秘密/数据 |
| G8 | 完成 | `kernel_test` 多版本：`builtin_upgrade_registers_new_version_without_reviving_disabled`、`plugin_lifecycle_install_enable_switch_delete_uninstall`、`loadable_returns_enabled_third_party_plugin_code` 全过 |
| G9 | 完成 | WSL 双实例演练 §9.4 四步：A(18443) 建号 → 重启取备份(184,320 B) → B(18444) 拷备份+证书+`.env` → 指纹 `88590f…7537` 两机一致、登录 200、`sync/stats` 逐键相同（users=2）、迁移用户可见；7 份保留由 `foundation_test::backup_creates_file_and_keeps_seven` 覆盖 |
| G10 | 缺证据 | 无安装包与干净环境 |
| G11 | 完成 | `.work/evidence-3.2-dyn/` 16 张截图（登录/首页/周表/当前周/全部周/选择器/三断点/深链）+ `.work/design-research.md` |
| G12 | 完成 | 本报告逐项三态、无静态代动态 |

#### H 组：V3.1 旧断言继承（12）

| # | 状态 | 证据 / 缺口 |
|---|---|---|
| H1 | 完成 | `auth_guardrails.rs` 最后管理员保护 |
| H2 | 完成 | `$argon2id$` 前缀与参数实测 |
| H3 | 完成 | WSL Ubuntu + systemd：unit `enable --now` → active，`/api/v1/hello`=3.2.0/schema 1..1、`/`→404、`/api/v1/users`→401、`/api/dev-guide` 23,382 B；`restart` 后仍 active，`disable --now` → disabled/inactive；启动即写备份 |
| H4 | 完成 | `pure-core.mjs` Rust core 扫描零命中 |
| H5 | 缺证据 | 绝对路径扫描已并入 `pure-core.mjs`（`core/src` 零命中）；`can_custom_data_dir` 双态仍缺移动端构建 |
| H6 | 缺证据 | 能力降级/各插件渲染属动态证据 |
| H7 | 完成 | 无数据≠空闲（双端夹具） |
| H8 | 完成 | 08:45 首尾相接（双端夹具） |
| H9 | 完成 | `03-schedule.png`/`04-current-week.png`：100 分钟跨度渲染为 100px 高块，与 RM 几何字段一致 |
| H10 | 完成 | `cargo test -p sched-client` 96 passed / 0 failed（2 ignored 为真实浏览器用例）；顺带修正两条按旧版本写的断言 |
| H11 | 缺证据 | E2E 八场景需 U7.2 |
| H12 | 完成 | 2026-11-16 按四要素把生产服务器 `sched.example.com:8443` 从 3.0.0 升到 3.2.0：目标环境=阿里云 ECS（Ubuntu，systemd）；备份 `/root/sched-backup-2026-11-16-0154`（data + .env + 3.0.0 二进制）；版本 3.2.0 / 包哈希 `fb1f053c…7253`；回滚=换回备份二进制。升级后 hello=3.2.0、指纹不变、管理员登录 200、DB 4 用户/6 课表完整 |

#### 合计（92/92 有条目）

- 完成 **74**；未完成 **0**；缺证据 **18**。
- 缺证据 **18** 的分布：C 组 5（C5/C6/C10/C11/C14）、D 组 3（D4/D5/D14）、F 组 6（F1–F6，用户 2026-11-16 认可不测）、G 组 1（G10）、H 组 3（H5/H6/H11）。

### §11.1 V3.1 旧 31 条 → V3.2 映射（31/31）

| V3.1 # | V3.2 映射 |
|---:|---|
| 1 | G1 |
| 2 | A1、A2、A3、A4、A5、A8、A10 |
| 3 | A6、A7、A9、H1、H2 |
| 4 | G2 |
| 5 | A10、G2 |
| 6 | G3 |
| 7 | B3、B6 |
| 8 | B4、B5、B6 |
| 9 | B1、B2、B7 |
| 10 | B10 |
| 11 | B9、B11 |
| 12 | E3、E4、H7、H8、H9 |
| 13 | C1～C9 |
| 14 | G5 |
| 15 | G6 |
| 16 | G7 |
| 17 | G4 |
| 18 | E3 |
| 19 | H4、H6 |
| 20 | G9、F6 |
| 21 | H3 |
| 22 | E5、G8、H6 |
| 23 | E7、C10、C11 |
| 24 | H5 |
| 25 | G10 |
| 26 | F1、F2、F8 |
| 27 | G11 |
| 28 | E1、E8、E9、E10 |
| 29 | H10 |
| 30 | H11 |
| 31 | H12 |

无未映射条目（31/31）。

### 收尾轮（2026-11-16）

**改动**

- E7：`frontend/src/registry.ts` 新增 `resolvePluginEntry` 与 `activatePluginModule`，内置（bundle）与第三方（Blob）两条加载路径都落在这一个函数上；`main.ts` 内置插件注册改为经该函数，失败项与第三方共用首页 `role="alert"` 清单；`plugin_dynamic.ts` 删掉本地 `pickRegister`。
- E7 测试：`plugin_dynamic.test.ts` 增加双路径同序（`context → register`）、缺导出同一文案、`register` 抛错同一错误三组断言。
- E7 门禁：`plugin-parity.mjs` 追加唯一调用点断言（禁止 `main.ts` 直连 `register`、禁止 `plugin_dynamic.ts` 自带入口解析）。
- B6：新增 `plugins/builtin/course-import/src/shell/publisher.test.ts`，从 `host.algorithmsInvoke` 侧取真实请求体，断言顶层/`schedule`/`entries` 键集合封闭，且不含 PDF 头、Base64、页文本、HTML、页面地址与 `sourceEvidence`。
- G11 静态依据：§6.7 设计研究记录在 `.work/design-research.md`（4 个信息型产品 → token/密度基调），报告中补上指向。
- H5 静态半边：`pure-core.mjs` 增加 `core/src` 绝对路径扫描（Windows/POSIX 两类），当前零命中。
- H10：首次完整跑 `cargo test -p sched-client`，暴露并修正两条按旧版本写的断言——`kernel_range_accepts` 写死 `3.0.0`（改为以 `KERNEL_VERSION` 为基准）、会话测试仍按「用户不存在即 401」断言（按 SPEC-3.2 LoginOrClaim 改为不存在 + 固定密码占坑成功、错误密码仍 401）。
- 同一次全量运行顺带关闭 G3（TLS 指纹拒绝/TOFU 门控/非法指纹）与 G8（多版本升级、启停切换、指定版本加载）。
- H3：在 WSL Ubuntu（systemd 为 PID 1）按包内 `sched-server.service` 实测——`enable --now` 后 active，`/api/v1/hello` 返回 3.2.0 与 schema `[1,1]`，`/`→404，`/api/v1/users`→401，`/api/dev-guide` 23,382 B，`restart` 后仍 active，`disable --now` 后 disabled/inactive，启动即写备份。演练后已移除 unit、目录与运行用户。
- G9：同一 WSL 内双实例迁移演练——旧机 A 建号后重启取备份，新机 B 只拷备份 + `CERT_DIR` + `.env` 启动；两机证书指纹一致（`88590f4f…7537`），管理端登录 200，`sync/stats` 十四个实体逐键相同（users=2），迁移出的账号在新机可见。7 份保留由 `foundation_test` 覆盖，未等自然日产出。

#### 动态证据轮（2026-11-16）

**做法**：装 3.2.0 客户端 → 本地 WSL 服务器（18443）灌 3 份真实课表（12 条课程、90 条节次、176 条周次）→ `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` 打开 CDP → 零依赖脚本按真实鼠标事件驱动。

**动态测试暴露并修掉的两个缺陷**

1. 本周判定用 UTC：`nowIso()` 直接 `toISOString()`，东八区凌晨会把今天算成昨天，本周整体错一周（实测为第 10 周，实际第 11 周）。改为 `formatLocalIso()` 输出本地时区偏移，并补 `viewmodel.test` 回归。
2. 课程卡点击全形态失效：`entry-card` / `slot-grid` / `mobile-card-list` / `equivalence-list` 都没输出 `data-sv-entry`，`readAction` 取不到 `logicalEntryId`，点课程既不跳讨论也不弹周次选择器。四处补齐并加组件断言。

**证据**：`.work/evidence-3.2-dyn/` 16 张截图；结论写回 C1/C2/C3/C4/C7/C8/C9/C12/D10/H9/G11 行。

**门禁**：typecheck 通过、676 passed / 0 failed、build 通过、7/7 机械检查通过；客户端二进制经 `cargo tauri build --no-bundle` 重出并替换本机安装副本（原件备份在 `.work/sched-client-installed-3.2.0.exe.bak`）。

**生产服务器升级（2026-11-16）**

- 现状核对：`https://sched.example.com:8443` 证书指纹 `YOUR_CERT_SHA256_ELLIPSIS`，与 `scripts/release-defaults.json` 完全一致，**不需要重打包**；升级前服务器仍在 3.0.0。
- 四要素：目标环境=阿里云 ECS（Ubuntu 24.04，systemd，`/opt/sched`，4 用户 / 6 课表，integrity ok）；备份 `/root/sched-backup-2026-11-16-0154`（`data/` + `.env` + `sched-server-3.0.0`，18 MB）；版本 3.2.0 / 包哈希 `fb1f053c958865959558b70b275183314242b6578002f2868f47551a004a7253`（上传后二次校验一致）；回滚=换回备份里的 3.0.0 二进制，schema 未变无需回灌数据。
- 结果：`systemctl is-active/is-enabled` 均正常；本地与公网 `hello` 均为 `serverVersion=3.2.0`、`DEV-GUIDE-3.2`、schema `[1,1]`；`/`→404、`/api/v1/users`→401、`/api/dev-guide` 23,382 B；管理员登录 200（role=admin）；日志无 error/panic；DB 仍为 4 用户 / 6 课表、integrity ok；证书与指纹未变（有效期至 2046-01-01）。临时升级包与解包目录已清理，备份保留。

**发布包重建与本机升级（2026-11-16）**

- 六个 `.schedpkg` 按当前工作树重打并逐个 `verify` OK：schedule-view 119,535 B、kernel 1,945,024 B、course-import 132,429 B、compare 46,582 B、discussion 42,942 B、onboarding-admin 64,103 B。
- 安装包用 `release-defaults.json` 的生产地址与指纹重出：`setup-3.2.0-x64.exe` **315,769,371 B**，SHA-256 `949b49f1fa21d833000c3305d70c87ea801926ff0d3c33f2b1c22a03ca1dab24`；服务器包未变（`fb1f053c…7253`，与线上一致）。
- `make-release-3.2.0.mjs` 重新归集 13 个文件并重算 `SHA256SUMS.txt`，`--verify` 全部一致。
- 本机：静默卸载旧装 → 清理残留 → 全新安装该包；首启 `config.toml` 实测写入 `https://sched.example.com:8443` 与 `YOUR_CERT_SHA256_ELLIPSIS`，首页「尚未登录」与登录入口渲染正常，运行时无异常；`hello` 返回 3.2.0。

**口径变化**：完成 63 → 74，缺证据 29 → 18（C1–C4、C7–C9、C12、D10、H9、G11 转完成；F 组按用户认可保留缺口）；H12 补记生产升级四要素。

**门禁实测**

| 项 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | 674 passed / 0 failed（68 文件） |
| `npm run build` | 通过 |
| `node scripts/checks/run-all.mjs` | 7/7 通过 |
| `cargo test -p sched-client` | 96 passed / 0 failed / 2 ignored |
| WSL systemd（H3）/ 双实例迁移（G9） | 手工实测通过，详见 H3、G9 行 |

**口径变化**：完成 56 → 63，未完成 1 → 0，缺证据 35 → 29（B6、E7、H10、H3、G9 补齐，G3、G8 由全量客户端测试关闭；H5 静态半边入库）。

---

## WBET 改名与视觉改版（2026-11-16）

**需求**：① 产品名改 `What_BBLs_eat_today`，简称 `WBET`；② 同一界面不要平铺太多同级按钮，分层放；③ 整体风格对齐 Hermes 官网（https://hermes-agent.nousresearch.com/ ）；④ 给下一位接手者写交接文档（`WBET_交接_UI改版.md`，已单独交付）。

**口径**：只改用户可见层。crate 名 `sched-*`、插件 ID、路由 `/plugins/{pluginId}`、`com.sched.client`、数据库表与字段、数据目录均不变。`productName` 由 `sched-client` 改为 `WBET`，安装目录随之变为 `%PROGRAMFILES%\WBET`（旧装需先卸载）。

**设计参考**：直接抓 Hermes 首页与其 8 个 CSS chunk，提取 `--hermes-*` 变量：primary `#0000f2`、accent `#f2f200`、paper `#f2f2f2`、neutral `#616191`、radius 0/3/6px、hairline 0.5px、等宽字承载命令与元信息。记录见 `.work/design-ref/hermes-notes.md`。不搬字体、logo 与文案。

**落地**

1. `frontend/src/tokens.css` v2：变量名与层结构不变，只改值（paper 底、电光蓝主色、荧光黄小块强调、2px/6px 圆角、hairline）；新增 display 字阶 28/44px、等宽字栈、`--color-highlight`、`--color-accent-hover/pressed`、`--nav-width`、`--content-max`。20 个 `--sv-*` 全部保留。
2. 壳层：导航分三层（品牌块 `WBET` + 长名副标 / 直达「首页·课表·导入」/ 「更多」收起其余插件与设置）；首页从「表格 + 状态行」改为 Hermes 结构：主张式标题 + 一句话定位 + 两个动作（进入课表、首次使用引导）+ 编号能力块 + FAQ 折叠；登录页与设置页同语言。插件 Shadow Root 的默认按钮改为描边次级，新增 `.primary` / `.danger` / `.link` 三档，一屏只留一个主按钮。
3. 课表页：工具栏 12 个同级按钮收敛为「周切换主操作组 + 形态分段控件 + ⋯ 菜单（全部周/缩放/刷新）」；课程卡改为白底 + 左侧强调条；移动端工具栏换行、菜单左对齐。
4. **修掉一个既有视觉缺陷**：V3.2 组件重构后，`components/**` 产出的类名（`.sv-week-col`、`.sv-week-cols`、`.sv-week-ruler`、`.sv-ratio`、`.sv-notice-*` 等）与 `styles.ts` 规则（`.sv-day`、`.sv-ruler` 等）不一致，周表实际退化成单列堆叠，移动卡、通知与选择器也没有样式。本次按实际 DOM 重写 `styles.ts`，并按 RenderModel 的分钟几何补横线层（`.sv-week-lines`），不引入第二套时间换算。
5. 导入页：stepper 当前步改为左侧强调条 + 等宽编号；教务取数原本 5 个并排按钮收成「用内置浏览器打开教务（主）+ 抓取当前页面 + 更多方式」；发布按钮标 `.primary`。
6. 改名扫尾：`frontend/src/index.html`、`client/tauri.conf.json`（productName 与窗口 title）、`onboarding-admin` 交接文案、`scripts/assets/system/manifest.json`、`README.md`、`docs/架构现状_2026-11-15.md`、`docs/续作交接.md`、`scripts/checks/browser-smoke.mjs` 标题断言、`scripts/gen-icon.mjs` 与 `client/icons/icon.ico`（电光蓝底 + 白色 W + 荧光黄底线）。

**证据**：`.work/evidence-wbet/`（`home-1440x900.png`、`home-1024x768.png`、`home-767x900.png`、`schedule-1440x900.png`、`schedule-767x900.png`、`client-first-run.png`、`client-schedule.png`、`capture-report.json`）；课表页静态预览生成器 `.work/preview/schedule-preview.ts`（契约夹具 → RenderModel → 单页 HTML，供截图核对）；客户端首屏由 `.work/app-probe.mjs` 走 WebView2 CDP 回读并截图。

**门禁实测**

| 项 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | 676 passed / 0 failed（68 文件） |
| `npm run build` | 通过（app.js 786.7 kb） |
| `node scripts/checks/run-all.mjs` | 7/7 通过 |
| `node scripts/checks/browser-smoke.mjs` | passed（title=`WBET · What_BBLs_eat_today`，h1 非空，无未捕获异常） |

**发布**：`node scripts/build-installer.mjs` 重打安装包（新前端内嵌），产物 `WBET_3.2.0_x64-setup.exe` → `release/artifacts/setup-3.2.0-x64.exe`，**315,787,134 B**，SHA-256 `f835149402d8a3ed3c04cf243afffb6ac57be70932d52a906f22b89af39df93c`。`scripts/make-release-3.2.0.mjs` 重新归集 13 个文件并重算 `SHA256SUMS.txt`，`--verify` 全部一致；服务器包未变（`fb1f053c…7253`）。服务器不动。

**本机升级验证**：备份旧数据到 `.work/backup-sched-client-20261116/`（233.7 MB）→ 静默卸载旧 `%LOCALAPPDATA%\sched-client` → 静默安装新包（`%LOCALAPPDATA%\WBET`，`sched-client.exe` FileVersion 3.2.0）→ 把旧 `data/` 迁到新安装目录。首启 WebView2 CDP 回读：窗口标题 `WBET · What_BBLs_eat_today`、导航三层、能力块 #1 课表…#5 引导与管理、同步状态 `Connected`（游标 449）、`config.toml` 仍为生产地址与指纹 `YOUR_CERT_SHA256_ELLIPSIS`；课表页周表七列、时间轴与课程卡正常，无运行时异常。

### 第二轮校订（按用户五条规则，2026-11-16）

**规则与落实**

1. **全称/缩写只在一处同现**：左侧导航只显示 `WBET`；`What_BBLs_eat_today` 只出现在首页首屏的 eyebrow（`WBET · What_BBLs_eat_today`）；窗口标题与 `<title>` 都是 `WBET`。登录/设置页删掉重复的 eyebrow，标题回落为「登录」「设置」。
2. **每页 ≤3 档字号**：实测 8 个页面（遍历 document + Shadow Root 的 computed font-size）——首页 12/14/44，登录与设置 12/14/28，课表/导入/比对/引导 12/14/20，感想留言仅 14。做法：品牌字 20→14、副标题 16→14、`h2` 16→14、四态标题 16→14，并清掉 compare/onboarding/discussion 里 16px 的特例。字体族与字重未改。
3. **同页不出现同功能按钮**：首页去掉能力块里的「打开 →」（入口由首屏两个动作 + 左侧导航承担）；导航去掉「首页」（品牌块承担）；课表子页去掉「课表」自身页签；导入页删掉「用系统浏览器打开」（与内置浏览器同一功能）并清理诊断区重复的「转手工录入 / 粘贴校对结果」。
4. **分层按语义而非截断**：课表工具栏改为两行四组、组名可见——「周次」「视图」为主操作行，「时间轴」「数据」为次级行，`⋯` 菜单已移除；导入页的「其他取数方式」从折叠菜单改为并列说明块。
5. **装饰**：首页首屏加一枚原创 SVG（多立克柱式 + 像素块），配色只取 `--color-accent` / `--color-highlight`；不引用 Hermes 站点的图形资源。参考项目（Radix/Headless UI、daisyUI、Ant/Carbon/Cloudscape 等）只取规则，不引依赖，清单记在 `.work/design-ref/hermes-notes.md`。

**审计方法**：`.work/page-audit.mjs` 连接 WebView2 CDP，遍历 document 与开放 Shadow Root，输出每页字号分布、按钮文案、品牌出现次数；改前改后各跑一遍。

**门禁与发布（第二轮）**：typecheck 通过、676 passed、build 通过、run-all 7/7；安装包重打为 **315,791,617 B**，SHA-256 `70c63c49a28486fafc483cf11a3c469e2dc215451c43bdc59d2db107fc0b059c`，`make-release --verify` 一致；本机覆盖安装后 8 个页面实测字号均 ≤3 档、长名只在首页出现。

---

## WBET UI Redesign（2026-11-17）

**性质**：UI、effect shell、静态内容与界面契约改造。服务器、Rust core、数据库 schema、同步协议、插件 ID 与路由命名空间均未改动。

**基线**：分支 `redesign/ui-v4`，冻结提交 `0c323e6`（`chore(ui): freeze pre-redesign baseline`），上游 HEAD `2e7e12e`。基线证据 `.work/evidence-redesign-2026-11-17/baseline.md`。

**实施顺序**（每阶段独立提交，门禁全绿后才进入下一阶段）

| 阶段 | 提交 | 内容 |
|---|---|---|
| 0 | `0c323e6` | 冻结第三轮未提交改动，跑通类型、测试、构建与机械检查 |
| 1 | `06a68e2` | token v4（纸灰/蓝/墨、直角、1px 线、无内容阴影）、kit 组件与图标集、九项目录 descriptor、状态带、壳层色场换手 |
| 2 | `de0e31c` | 首页改为 wordmark + 副名 + 版画（零 CTA），新增使用说明（条件→对策+决策树）与深入了解 WBET（定位 FAQ） |
| 3 | `e8d4726` | 课表视图两态、7 天 × N 带、双刻度、48px 密度、选人面板、状态恢复；删除四形态/缩放/发布页与旧渲染栈；UI 契约 v2 |
| 4 | `6ba456e` | 导入页目标学期前置、三条路分级、上传前每次重算影响、学期记录、回执去版本号 |
| 5 | `2b14e29` | 感想留言全局索引（core/index-view.ts）与同页详情；DETACHED 保留四项坐标 |
| 6 | `e15bc8b` | 设置页合并账号、作息、连接、登录记录与管理员账号管理；旧 admin/logins 路由重定向 |
| 7 | `3ec0e43` | 插件管理合并安装包校验；治理页改名 History of Democracy；退役卡片总站、独立比对页与旧发布入口 |
| 8 | `46f10d1` | 全量门禁、三档视口截图、键盘走查、文案扫描与证据归档 |

**最终提交**：`46f10d1`（`test(ui): verify redesign acceptance and record evidence`），分支 `redesign/ui-v4`。

**门禁实测（最终）**

| 项 | 结果 |
|---|---|
| `npm --prefix frontend run typecheck` | 通过 |
| `npm --prefix frontend run test` | 694 passed / 0 failed（66 文件） |
| `npm --prefix frontend run build` | 通过 |
| `node scripts/checks/run-all.mjs` | 7/7 通过（未使用 `--visual` 快速通道） |
| `node scripts/checks/browser-smoke.mjs` | passed（title `WBET`，h1 非空，9 个目录项，无未捕获异常） |
| `cargo test -p sched-client --lib --offline` | 17 passed |
| `cargo test -p sched-client --test kernel_test --offline` | 18 passed |

**键盘与交互证据**（`.work/keyboard-check.mjs`，真实课表页 + 假 Host）

- 打开选人面板后焦点进入面板首个参与者按钮
- Esc 关闭面板，`aria-expanded` 回到 `false`，焦点回到「选择参与者」
- 单人课程块带 `role=button` 与 `data-sv-action=open-discussion`；多人时不带动作、无手型光标

**截图证据**：`.work/evidence-redesign-2026-11-17/{1440x900,1024x768,767x900}/`，每个视口 12 张：首页、使用说明、深入了解 WBET、课表 1 人、课表 6 人、选人面板、导入首屏、感想留言索引、感想留言详情、设置、插件管理、治理记录。离线预览器在 `.work/preview/`（`schedule-live.ts` 用真页面 + 假 Host；`import-preview.ts`、`discussion-preview.ts`、`discussion-detail.ts` 为静态页面夹具）。

**偏差与已知残留**

1. **删除旧渲染栈**：`schedule-view/src/ui/{viewmodel,render-model,page-state(部分),components/**,publish-page}.ts` 与对应测试被删除或改写；旧形态测试改写成新规则测试（`presentation/presentation.test.ts` 覆盖 7 天 × N 带、1～6 人、重排、双刻度、48px、多人不可点、历史学期单人、无共同空闲、无发布修改控件）。
2. **机械检查适配**：`scripts/checks/deps.mjs` 的检查对象从旧 components/viewmodel 改到 `ui/presentation`（规则本身未放宽：呈现层仍禁止 Host/registry/导航/组件依赖）。`visual-gate.mjs` 的 denylist 未改，本轮走普通提交，未使用 `--visual`。
3. **开发模式会话**：`frontend/src/host.ts` 的浏览器回退会话补了 `id` 字段，使设置页在无 Tauri 的 dev 模式下也能进入已登录视图；不涉及生产路径。
4. **onboarding-admin 旧渲染函数**：`renderAdmin` / `renderLogins` 已无路由可达（旧路径重定向到 `/settings`），实现暂时保留在文件内，避免一次性大段删除带来无关风险；后续可随插件清理删除。
5. **未做的事**：未重打安装包、未改服务器、未做深色模式；未新增 Host API；未改插件 ID、路由命名空间与权限矩阵。

**业务核对**（复用既有 core 与服务器语义，未改规则）

- `08:45` 结束与 `08:45` 开始不算冲突：沿用 `core/time.ts` 区间比较，既有测试通过
- 无数据不等于空闲：呈现层只画课程块，不生成空闲带或共同空闲清单
- 一人缺作息整页节次轴：`presentation/geometry.ts` 轴判定 + 测试
- 未发布不可选：`presentation/select.ts` 过滤 + 面板置灰原因 + 测试
- 上传前核对等于 impact：`doUpload` 在上传前重新调用 `schedule-view:impact:v1`，不沿用预览结果

---

## 发布记录 · 3.3.0（2026-11-17）

**范围**：客户端 UI 改版。服务端、数据库 schema、同步协议、插件 ID、路由命名空间、Tauri identifier 均未改；内核仍为 3.2.0，schema_version 仍为 1。

**提交链**（相对发布准备起点 `1bea078`）：

| 提交 | 内容 |
|---|---|
| `d9c98e6` | 退役插件页清理、失效门禁条目修复、文档同步 |
| `adcc70d` | 客户端版本 3.2.0 → 3.3.0，发布脚本参数化 |
| `ddb8a8c` | 真机发现的选人面板焦点缺陷修复 |
| `46c4dd2` | 发布归集目录清理旧插件包 |
| `f9a601f` | 蓝色改哑光墨蓝、灰阶加深、悬停蓝底白字、标题斜体加大、左栏固定 |
| `171d16e` | 当前项悬停时序号与说明一并转白 |
| `008044b` | 目录去掉「回到首页」，保留八项功能页 |
| `d8473bf` | 左上 logo 可点击回首页 |

**门禁实测（定版）**

| 项 | 结果 |
|---|---|
| `npm --prefix frontend run typecheck` | 通过 |
| `npm --prefix frontend run test` | 694 passed / 67 文件 |
| `npm --prefix frontend run build` | 通过 |
| `node scripts/checks/run-all.mjs` | 7/7 |
| `cargo test -p sched-client --lib --offline` | 17 passed |
| `cargo test -p sched-client --test kernel_test --offline` | 18 passed |

**产物**：`release/3.3.0/setup-3.3.0-x64.exe`，318,072,980 B，SHA-256 `a5fac07ace1b4f7c4e1a38c6bf999bde7dc1c17e74826a0c7a6489f104a6469e`；`release/3.3.0/` 共 13 个文件，`make-release.mjs --verify` 全部一致。

**真机验收**：证据在 `.work/evidence-release-3.3.0/` 与 `.work/evidence-ui-tune/`。已验证八项目录与 1–8 连续序号、logo 回首页、哑光墨蓝 / 加深灰阶、蓝底白字、左栏滚动时固定、登录态与镜像库覆盖安装后保留。只读链路（壳层、课表、导入、感想索引、设置、插件管理、治理、键盘）通过。

**未验证项**：只有生产服务器（6 账号名额），无测试环境；所有写路径（上传课表、建号、停用、重置密码、吊销会话、治理投票）未在本轮验收。多份已发布课表相关的 6 人并排 / 序号前移 / 窄人带浮层未验证。未做全新安装演练。详见 `.work/evidence-release-3.3.0/RELEASE_NOTES.md`。

**偏差与残留**：`visual-gate` 本轮只走普通提交（`--visual --base=1bea078` 如预期报越界）；`compare` 插件只保留 `compare:v1` 算法与重定向；`onboarding-admin` 的 `renderAdmin` / `renderLogins` 已删除。

**回退包**：`release/3.2.0/setup-3.2.0-x64.exe`，315,791,617 B，SHA-256 `70c63c49a28486fafc483cf11a3c469e2dc215451c43bdc59d2db107fc0b059c`；schema 未变，数据目录不需回滚。

---

## 变更记录 · 管理员账号注销（2026-11-17）

**范围**：服务端新增管理员注销账号能力（软删除）。内核规则、schema_version（仍为 1）、
同步协议格式、插件 ID、路由命名空间均未改；产品版本仍为 3.3.0，内核协议版本仍为 3.2.0。

**语义**：

- 注销 = 账号行保留（`status='disabled'` + 新增 `users.revoked=1`），维系治理外键、
  用户名永久保留不可重用；该账号不可登录、不占 6 人名额。
- 注销账号的课表族/感想/留言/作息对一切用户不可见（sync 可见性判定新增注销隐藏，
  delete 事件例外放行以便其他客户端清除本地副本）；治理记录（提案/选民/票/票事件）不删不改。
- 权限：仅管理员可注销（`AdminUser` 提取器）；不可注销自己、不可注销最后一名有效管理员；
  重复注销幂等。

**改动文件**：

| 文件 | 内容 |
|---|---|
| `server/src/schema.sql` | `users.revoked` 列（默认 0） |
| `server/src/db.rs` | 旧库补列迁移（ADR-7 只增不改） |
| `server/src/limits.rs` | 名额计数排除注销账号 |
| `server/src/routes/sync.rs` | 注销账号内容隐藏 + delete 放行 |
| `server/src/routes/identity.rs` | `POST /admin/users/{id}/revoke` 端点 |
| `frontend/src/pages/settings.ts` | 管理员账号列表「注销」按钮（二次确认） |
| `server/tests/revoke_account.rs` | 7 个端到端测试（新增） |

**门禁实测**：

| 项 | 结果 |
|---|---|
| `cargo check -p sched-server` | 通过 |
| `cargo test -p sched-server` | 全绿（含新增 7 测试） |
| `npm --prefix frontend run typecheck` | 通过 |
| `npm --prefix frontend run test` | 694 passed / 67 文件 |
| `npm --prefix frontend run build` | 通过 |
| `node scripts/checks/run-all.mjs` | 7/7 |

**版本说明**：`users.revoked` 以 `ALTER TABLE ADD COLUMN ... DEFAULT 0` 增量加入，旧库与新库
兼容，schema_version 不变；客户端解码白名单不含该列，注销账号在同步载荷中仅表现为
`status='disabled'`，无 `bad_enum` 风险。

## 上线记录 · 生产服务器部署（2026-11-17）

**目标主机**：`sched.example.com`（Ubuntu 24.04，systemd `sched-server`，监听 8443）

**构建方式**：服务器直编（WSL 仍被本机安全策略拉黑）。源码经 tar 同步至
`/tmp/sched-deploy-3.3.0`，复用 `/tmp/sched-build/target` 依赖缓存离线编译，
`cargo build --release -p sched-server --offline` 用时 24.85s。

**上线前演练**：用 `sqlite3.Connection.backup()` 导出生产库副本，在隔离端口 18443
启动新二进制，确认 `revoked` 列增量添加成功、6 个账号原样保留、
9 课表/128 课程/1112 变更日志无丢失、`PRAGMA integrity_check` 为 ok。

**上线动作**：

| 步 | 内容 |
|---|---|
| 备份 | 旧二进制 → `/opt/sched/sched-server.bak-20261117-1335`；启动时自动写库备份 `sched-20261117-053546.623.db` |
| 替换 | 停服务 → `install -o sched -g sched -m 755` → 启动 |
| 迁移 | 启动时自动补 `users.revoked` 列，6 行默认 0 |
| 指纹 | **未变**：`YOUR_CERT_SHA256_HEX`（与客户端内嵌一致，ADR-13 无需重打包） |
| 协议 | `KERNEL_VERSION` 仍为 `3.2.0`，握手值不变 |

**回滚点**：`systemctl stop sched-server && cp -p /opt/sched/sched-server.bak-20261117-1335 /opt/sched/sched-server && systemctl start sched-server`

**执行结果**（管理员 `TogawaSoyo` 经 `POST /api/v1/admin/users/{id}/revoke`）：

- 已注销 5 个测试账号：`testuser01`、`uxuser03`、`uxuser04`、`Togawasoyo`、`南梁tsy的叠hzy`
- 名额口径 `SELECT COUNT(*) FROM users WHERE revoked = 0` = **1 / 6**
- 注销账号名下 15 个会话全部撤销；其 4 课表 / 33 课程条目 / 3 留言 / 1 作息配置的 delete 事件已入
  change_log（seq 1113–1127），客户端拉取可收到并清除本地副本
- 2 条感想作者为管理员本人，故无 delete 事件（正确）
- 治理记录未删：提案/选民/票/票事件保持原样
- `integrity_check` = ok

**验证**：客户端视角全量同步（翻页至 `hasMore=false`）可见 4 课表（已发布/归档）+
`includeDrafts=1` 时为 5（含 1 份草稿）；注销账号的 4 课表只以 delete 事件出现。
`users` 同步载荷不含 `revoked` 字段，注销账号仅表现为 `status='disabled'`。

**待办**：本次只换服务端二进制。`frontend/src/pages/settings.ts` 的「注销」按钮需重新
打包客户端安装包后才会在界面上出现；当前注销是经 API 完成的。

## 变更记录 · 注销账号冻结与「已注销」标识（2026-11-17，产品版本 3.3.2）

**为什么有这一版**：3.3.1 本机实跑时发现一个真漏洞——注销后管理员在界面上点「启用」
能把账号 status 改回 active，而 `revoked` 仍为 1（不占名额），于是形成
「能登录却不占名额」的通道，且与「注销不可撤销」的界面承诺矛盾。

**根因**（两处叠加）：

1. `login` 的 `verify_existing` 只校验 `status='active'`，不看 `revoked`；
   `patch_user` / `reset_password` 完全不知道 `revoked` 存在。
2. `db::rows_to_json` 对名为 `revoked` 的列统一转成 **JSON 布尔**（为兼容
   `sessions.revoked`），所以守卫里写 `and_then(Value::as_i64)` 拿到的是 `None`，
   守卫被静默绕过。第一版修复就是这样失效的，被新增测试抓出后才改成 `is_revoked()`。

**服务端改动**：

| 文件 | 内容 |
|---|---|
| `server/src/routes/identity.rs` | `LOGIN_COLS`/`USER_PAYLOAD_COLS` 加 `revoked`；新增 `is_revoked()`（布尔/整数两形态都认）；`verify_existing` 拒绝已注销账号登录；`patch_user`/`reset_password` 对已注销账号返回 `409 ACCOUNT_REVOKED` |
| `server/src/db.rs` | `migrate()` 补列后调用 `backfill_users_revoked()`：存量 `users` 载荷缺 `revoked` 的账号补发一条 upsert（append-only），否则客户端镜像分不清「已注销」与「停用」。幂等，只补一次 |

**客户端改动**：

| 文件 | 内容 |
|---|---|
| `plugins/builtin/onboarding-admin/src/core/admin.ts` | `UserRow.revoked`；`visibleUserRows()` 过滤已注销行；`statusLabel(status, revoked)` → `已注销`；`accountRows` 仍对已注销行冻结全部操作（防御性，列表里通常已看不到） |
| `plugins/builtin/onboarding-admin/src/core/api.ts` | `explainCode` 增 `ACCOUNT_REVOKED` 文案 |
| `frontend/src/pages/settings.ts` | 账号列表改用 `visibleUserRows`：**已注销账号整行不显示**，表下提示「另有 N 个已注销账号不在列表中显示」。重名预检仍按全集，避免反复试一个不可能建成功的用户名 |
| `plugins/builtin/schedule-view/src/ui/data.ts` / `schedule-page.ts` | `withoutRevokedUsers()` 在 `decodeRows` 之前过滤——严格解码器只输出白名单字段，解码后就分不出「已停用」与「已注销」 |
| `frontend/src/ui/kit.css` | 补 `.k-input:disabled` 禁用外观（此前只有按钮有） |

**展示口径**：已注销账号在界面上**完全不出现**（账号管理列表、课表视图选人面板、参与人列表）。
账号行仍留在服务端库里，用于维持治理外键与用户名永久占用；界面下沿给出「另有 N 个已注销账号」
的计数提示，避免管理员误以为名额没释放。治理记录里的姓名解析路径不做过滤——
那是历史记录的归属，删名字会让投票记录不可追溯。

**兼容性**：`users` 同步载荷新增 `revoked` 字段属 ADR-7 允许的增量；老客户端忽略未知字段，
仍按 `status='disabled'` 显示。内核 `KERNEL_VERSION` 仍为 3.2.0，schema_version 仍为 1，
证书指纹未变。

**测试**：`server/tests/revoke_account.rs` 10 个（新增 3 个：冻结、注销后不可登录、载荷回填幂等）；
`onboarding-admin/src/admin.test.ts` 新增 3 个（已注销标识与冻结、列表隐藏、老服务器缺列兼容）。
全量：cargo 14 套件全绿 / Vitest 697 通过 67 文件 / typecheck / build / run-all 7/7。

**本机复检**（3.3.2 装到 `%LOCALAPPDATA%`→`D://WBET`）：账号表只剩 `TogawaSoyo（本人）` 一行，
下沿提示「另有 5 个已注销账号不在列表中显示」；设置页、课表视图、感想留言、首页全文检索
5 个已注销用户名均无命中；课表视图仍正常渲染（参与人 1 人）。

**生产部署**：2026-11-17 14:37 上线 3.3.2（`/opt/sched/sched-server.bak-20261117-1437` 为回滚点）。
启动后迁移+回填完成：6 个账号载荷全部含 `revoked`；实测 3 个已注销账号登录均 401，
对其「启用/改角色/重置密码」均 409 `ACCOUNT_REVOKED`，管理员正常登录不受影响。
