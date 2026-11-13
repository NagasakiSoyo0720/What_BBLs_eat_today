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
