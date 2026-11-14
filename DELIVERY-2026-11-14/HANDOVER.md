# 课表比对系统 3.0.0 交接文档

- 文档生成时间：2026-11-14 00:20（GMT+8）
- 适用规格：`SPEC-3.0` / `DEV-GUIDE-3.0` / `PLUGIN-GUIDE-3.0`
- 审计对象：`E:\sched-v3` 源码、`E:\sched-rel-test` 安装测试数据、`E:\课表比对系统_执行规格_V3.md`
- 审计方式：**只做静态架构审计与 Code Review**。没有运行测试、没有构建、没有启动客户端/服务器、没有修改代码或数据。
- 重要边界：本文中的测试数字、性能数字和验收结论，除特别注明“静态可见”外，均来自 `IMPLEMENTATION_REPORT.md` 与 `.work` 日志，**不是本次独立复跑的结果**。

---

## 0. 一句话结论

功能面已经接近完整：core、server、client、前端壳和五个内置插件均已落地，3.0.0 的安装包、Linux 服务器包、插件包和发布清单也已产出。但**现在还不能把 3.0.0 当作正式完成版发布**，原因不是主体架构，而是交付卫生：

1. `release/3.0.0/` 里的安装包是 22:56 的旧构建，`release/artifacts/` 里 23:25 的新安装包哈希不同；正式发布目录与最新源码不一致。
2. 工作区有 4 个已修改文件和 1 个未跟踪测试文件未提交；其中包含首页显示修复、内置插件登记修复，以及真实的云端账号/固定密码。
3. 阶段五仍有两项验收未完成：云上每日备份自然日/7 份保留实测、干净 Windows 虚拟机离线安装与零残余复测。
4. 安装布局仍是“程序与 data 同根”，未达到 spec §9.2 字面要求的 `{root}/app/` + `{root}/data/`。

主体设计是成立的：纯函数内核、拉式游标同步、服务器权威、TLS 指纹钉扎、跨语言黄金夹具这些关键决策都落在代码里，不是纸面架构。真正需要后来者先处理的，是**发布可信度、秘密清理和验收闭环**。

---

## 1. 接手先读什么

按这个顺序读，能最快建立正确上下文：

1. `E:\课表比对系统_执行规格_V3.md`
   - 重点：§0.3 对齐协议、§1 决策表、§4.2 数据模型、§4.3 数据不变量、§5 同步、§9.2 客户端布局、§9.6 性能、§10 阶段五、§11 验收、§12 完成定义。
2. `E:\sched-v3\IMPLEMENTATION_REPORT.md`
   - 这是实施记录，不是当前状态的最终真相。阶段一至四有用户确认记录；阶段五从第 316 行开始，仍是“进行中”。
   - 第 7 行写的项目根是 `E:\qodercli\sched-v3`，与当前实际路径 `E:\sched-v3` 不一致，说明报告经历过迁移或复制。
3. 本文档。
4. `README.md`、`docs/部署.md`、`docs/开发改造规范.md`。
5. `.work/design-research.md`、`.work/phase4-*.png`、`.work/phase5-e2e-home.png`：设计依据与 UI 证据。

---

## 2. 路径与制品快照

### 2.1 源码与运行数据

| 路径 | 性质 | 说明 |
|---|---|---|
| `E:\sched-v3` | 源码仓库 | 当前分支 `main`，HEAD `6317138`（docs: public connectivity and client e2e against cloud server） |
| `E:\sched-rel-test` | 安装后的测试实例 | 只有 `sched-client.exe` 与 `data/`，不是源码副本；`data/config.toml` 指向真实云服务器 |
| `E:\sched-v3\release\3.0.0` | 正式发布目录 | 安装包、Linux 服务器包、三份文档、`SHA256SUMS.txt` |
| `E:\sched-v3\release\artifacts` | 构建产物暂存 | 包含 23:25 重新构建的安装包与 devkit |
| `E:\sched-v3\release\packages` | 六个 `.schedpkg` | 五个插件包 + 一个 system 包 |
| `E:\sched-v3\.work` | 工作证据与临时文件 | 截图、benchmark、测试日志、云端调试脚本、敏感凭据；已 gitignore，但不是安全区 |

### 2.2 发布制品实际状态

| 制品 | 大小（字节） | 修改时间 | SHA-256 前 16 位 |
|---|---:|---|---|
| `release/3.0.0/setup-3.0.0-x64.exe` | 95,546,430 | 2026-11-13 22:56:44 | `0D1D601AE4AA7F55` |
| `release/artifacts/setup-3.0.0-x64.exe` | 95,540,562 | 2026-11-13 23:25:59 | `6A5AE3338024E273` |
| `release/3.0.0/sched-server-3.0.0-linux-x86_64.tar.gz` | 4,544,177 | 2026-11-13 21:55:33 | `4BAF813622D4B0DA` |
| `release/artifacts/sched-server-3.0.0-linux-x86_64.tar.gz` | 4,544,177 | 与正式目录一致 | `4BAF813622D4B0DA` |
| `release/artifacts/devkit-2026.11-win-x64.zip` | 91,330,011 | 2026-11-13 | 未在正式 `SHA256SUMS` 中 |
| `release/packages/kernel-3.0.0.system.schedpkg` | 871,693 | 2026-11-13 23:24:50 | 未在正式 `SHA256SUMS` 中 |

结论：

- 服务器包一致，安装包**不一致**。`release/3.0.0/SHA256SUMS.txt` 里登记的是旧安装包哈希 `0D1D...`，不是 23:25 新构建的 `6A5A...`。
- `release/3.0.0` 不是“从当前 HEAD + 当前工作区重新生成的干净发布”。它更像 22:56 的阶段性产物，之后源码又改了。
- `release/artifacts/setup-3.0.0-x64.exe` 修改于 23:25，晚于 `main.ts`（23:07）和 `plugin_loader.rs`（23:07），因此**可能**已包含未提交修复；但在没有运行安装包验证前，不能假定它一定包含，也不能把它当成正式发布件。

### 2.3 测试实例 `sched-rel-test`

静态可见：

- `sched-client.exe` 14,663,680 字节，2026-11-13 23:23:29。
- `data/config.toml`：
  - `server_url = "https://sched.example.com:8443"`
  - `cert_fingerprint = "YOUR_CERT_SHA256_ELLIPSIS"`（与实施报告中的云上指纹一致）
- `data/data/local.db` 16,384 字节，23:23:41。
- `data/data/mirror.db` 4,096 字节，另有 WAL/SHM 文件。

这说明该目录曾完成真实云端登录并建立本地库；但**没有打开数据库核对行数**，不能据此证明同步内容、游标和权限隔离全部正确。它是“联调证据”，不是“验收证据”。

---

## 3. 当前 Git 状态（重要）

`git status --short` 静态可见：

```text
 M client/src/plugin_loader.rs
 M client/src/state.rs
 M client/tests/kernel_test.rs
 M frontend/src/main.ts
?? client/tests/tmp_cloud_sync.rs
```

### 3.1 已修改但未提交的内容

| 文件 | 变更内容 | 评价 |
|---|---|---|
| `client/src/plugin_loader.rs` | 新增 `BUILTIN_PLUGINS` 和 `seed_builtins()`，首次打开注册表时把五个内置插件登记为 `enabled` | 修复“首页显示没有启用中的插件”的实际问题；需要在干净库和既有库上各验证一次 |
| `frontend/src/main.ts` | 首页改用独立 `slot`，避免四态组件清空 h1 与连接状态行 | 修复实施报告第 344 行记录的“首页空态覆盖 h1/状态行”问题 |
| `client/src/state.rs` | 轮询线程加入 `eprintln!` 调试输出 | **不应进入发布版**；包含 `cookie=yes/no` 与每轮游标输出，属于调试噪音 |
| `client/tests/kernel_test.rs` | 插件生命周期测试按 `pluginId` 过滤；新增内置插件 seed 测试 | 与 seed 变更配套，应一起提交 |
| `client/tests/tmp_cloud_sync.rs` | 未跟踪；硬编码真实云服务器地址、账号和固定密码，并 sleep 35 秒做真实同步冒烟 | **最高优先级安全问题**；绝不能提交，见 §5.1 |

### 3.2 时间线说明

- `release/3.0.0/setup-3.0.0-x64.exe`：22:56:44
- `client/src/plugin_loader.rs` / `frontend/src/main.ts`：23:07
- `client/src/state.rs`：23:18
- `release/packages/kernel-3.0.0.system.schedpkg`：23:24:50
- `release/artifacts/setup-3.0.0-x64.exe`：23:25:59
- `sched-rel-test/sched-client.exe`：23:23:29

因此：**正式发布目录早于最新修复，最新构建晚于修复，但没有重新封装进 `release/3.0.0`**。这是当前最需要先解决的交付一致性问题。

---

## 4. 架构与职责边界

### 4.1 总体数据流

```text
前端壳 + 五个插件（Shadow Root / 本地渲染）
        │ 只通过 Tauri command / HostApi
        ▼
client 内核
  session  ├─ 登录态、写请求、自动幂等键
  http     ├─ 自定义 rustls 证书指纹钉扎
  sync     ├─ 握手 / 增量拉取 / 全量重同步 / 对账
  mirror   ├─ 本地 KV 镜像 + 游标
  plugin   └─ manifest 校验 / 安装 / 启用 / 回退
        │  HTTPS，自签证书 + 内置 SHA-256 指纹
        ▼
server（axum + rustls + rusqlite WAL）
  identity / schedules / discussion / governance / sync
        │
        ▼
SQLite：业务表 + change_log（seq 单调递增）
        │
        └─ 客户端按游标拉取 → 应用整批 → 才推进游标
```

### 4.2 workspace 分层

| 层 | 目录 | 职责 | 关键约束 |
|---|---|---|---|
| `core` | `core/src` | 类型、校验、时间、比对、治理、讨论、用户名 | 纯函数；无 IO、无平台 API、无 `#[cfg]`；时间注入 |
| `platform` | `platform/src` | `Platform` trait 与 Windows 实现 | 平台副作用只经此层 |
| `server` | `server/src` | axum 路由、认证、SQLite、TLS、备份 | 服务器权威；写事务 + `change_log` |
| `client` | `client/src` | Tauri 壳、镜像、同步、会话、插件加载器、HostApi | 前端不直接 fetch；同步先应用后推进游标 |
| `frontend` | `frontend/src` | hash 路由、导航壳、四态、token、插件容器 | 插件只在 `#/plugins/{slug}` 命名空间注册 |
| `plugins/builtin` | 五个插件 | onboarding-admin、schedule-view、pdf-import、compare、discussion | pure core / effect shell；不定义共享持久化类型 |
| `scripts` | `scripts` | 打包、安装包、Linux 构建、devkit、release | 制品与 SHA 由脚本实际计算 |

### 4.3 关键设计判断

做得好的地方：

1. **领域规则下沉到 core**：比对、时间换算、讨论权限、治理计票都是纯函数；Rust 与前端共用 `fixtures/compare/` 黄金夹具，跨语言契约不容易漂移。
2. **同步安全方向正确**：`apply_changes` 单事务全批原子，成功后才 `set_cursor`；`set_cursor` 只前进不回退；握手 schema 不兼容时禁止读写。这是本项目最值得保留的部分。
3. **TLS 指纹钉扎是自研安全核心**：不是“信任系统证书库”，而是叶证书 DER SHA-256 与内置指纹比对；TOFU 更新需要显式确认。
4. **服务器写路径统一事务 + change_log**：幂等键、乐观锁 409、草稿隔离、密码哈希剥离都在服务端做，不只靠前端。
5. **插件同权**：内置插件也走 `PluginContext` 与 manifest 生命周期，没有单独的“后门 API”。
6. **发布脚本不手写哈希**：`release.mjs` 对实际产物计算 SHA-256，方向正确。

需要正视的架构债：

1. **服务器是单 `Mutex<Connection>`**：`server/src/state.rs:6-8` 把所有 DB 访问串行化。6 人规模可接受，备份期间会阻塞请求；这不是当前 bug，但它是明确的扩展上限。
2. **首次同步按 30/120 秒一页**：`poll_once` 只拉一页（`sync_engine.rs:163-208`），`state.rs:97-108` 的轮询线程没有在 `hasMore=true` 时立即续拉。500 条变更/页、首批数据较多时会显得“同步很慢”，需要手动全量重同步才快。
3. **插件包是不可信输入，但安装路径还不够硬**：见 §5.4。
4. **报告、构建、发布三者的可追溯性弱**：没有把 Git commit 写进安装包/关于页，也没有 CI 产物与源码的绑定。当前只能靠人记时间线。

---

## 5. Code Review 发现（按优先级）

### 5.1 P0：真实凭据留在工作区

静态可见：

- `client/tests/tmp_cloud_sync.rs:12-18`：硬编码真实云服务器 URL、用户名和固定密码。本文不复述密码值。
- `.work/cloud-cookies.txt`：云端会话 Cookie。
- `.work/ssh/liyan.pem`：SSH 私钥。
- `.work/appdata-backup`：应用数据备份。

影响：

- 这个未跟踪测试会被 `cargo test --workspace` 收集；一旦有人直接跑全量测试，会真实访问云服务器并尝试登录，既污染测试环境，也可能把凭据带进日志。
- `.work` 虽然被 `.gitignore` 忽略，但仍在磁盘上；任何“打包整个项目目录”的动作都可能把它带出去。
- `pack-schedpkg.mjs` 只打包 frontend/plugins/extras，当前不会把 `.work` 打进 `.schedpkg`；但这不能替代清理。

建议（只列方案，本次未执行）：

1. 立即删除 `tmp_cloud_sync.rs` 或改成 `#[ignore]` + 环境变量读取，且变量缺失时跳过。
2. 把云端 Cookie、SSH 私钥移出工作区，或至少移入受控的秘密存储；确认不再需要后销毁。
3. 若该固定密码曾出现在任何共享目录/聊天/提交中，按泄露处理并更换；同时吊销相关会话。
4. 在提交前加 secret scan（至少扫描 `*.pem`、`cloud-cookies`、`password`、`FIXED_PASSWORD`、真实 IP）。
5. 发布前确认 `release/`、`.work/`、`.env`、`*.db`、`*.pem` 均不在任何制品内。

### 5.2 P0：正式发布件与源码不一致

证据：

- `release/3.0.0/setup` 哈希 `0D1D...`，`release/artifacts/setup` 哈希 `6A5A...`，两者大小也不同。
- 旧安装包时间 22:56，早于首页修复 23:07、插件 seed 修复 23:07、调试输出 23:18。
- `SHA256SUMS.txt` 只覆盖旧 `release/3.0.0` 内容，不能证明当前 HEAD 可构建出该安装包。

影响：群里发出去的“正式包”可能是旧 UI/旧插件注册逻辑，和源码、报告、截图不是同一版本。对 6 人项目这是“装完发现首页还是不对”的直接来源。

建议：

1. 先决定未提交修复是否进入 3.0.0；如果进入，提交它们，删除调试 `eprintln!`，再统一构建。
2. 从干净工作区依次重建：前端 → `kernel-3.0.0.system.schedpkg` → 安装包 → `release.mjs`。
3. 重建后重新生成 `SHA256SUMS.txt`，确认 `release/3.0.0/setup` 与 `release/artifacts/setup` 哈希一致。
4. 在安装包或“关于”页写入构建 commit（例如 `3.0.0+6317138`），否则下次仍会出现同类问题。
5. 旧安装包不要继续分发；保留仅作历史对照并明确标注。

### 5.3 P1：首页异步路由没有兜底

`frontend/src/router.ts:58-65` 对路由 handler 使用 `void m.handler(...)`，没有 `.catch()`。`main.ts` 的 `/home`、`/settings` 都会 `await host.sessionCurrent()` / `syncStatus()` / `pluginList()`。任一 command 拒绝时会留下空页面和未处理 Promise rejection。

建议：在 router 内统一 catch，渲染错误态；或在每个核心路由内 try/catch。这个改动很小，但能避免“白屏无线索”。

### 5.4 P1：插件安装不是原子操作，ZIP 没有资源上限

`client/src/plugin_loader.rs`：

- `install()` 先 `copy_tree` 到目标目录，再插入 `plugin_records`（约 306-325 行）。DB 插入失败会留下未登记的插件目录；下次同版本安装会因目录已存在被拒绝。
- `install_package_zip()` 逐条解压，使用 `enclosed_name` 防路径穿越（这是对的），但没有单文件大小、总解压大小、条目数量上限（约 479-498 行）。恶意/畸形包可以做 ZIP bomb 或耗尽磁盘。
- `validate_manifest()` 不检查 `entry` 指向的文件是否存在；`pack-schedpkg.mjs` 打包时会查，但客户端安装第三方包时不能假定打包器可信。
- `parse_filename()` 与 `ver_parts()` 只接受纯数字 `x.y.z`（约 29-90 行）。带 `-beta` / `+build` 的 semver 会被拒绝；如果未来预发布，会直接卡住。
- `uninstall()` 删除整个 `plugins/{pluginId}` 目录（约 358-369 行），会清掉所有版本；如果产品语义是“卸载当前版本、保留历史版本”，这里需要重新定义。

建议：临时目录完整校验后原子 rename；DB 与目录操作做成可回滚顺序；增加 zip 限额；用成熟 semver crate；校验 entry 存在；明确 uninstall 是“全版本卸载”还是“当前版本卸载”。

### 5.5 P1：备份任务的首日空窗与锁占用

`server/src/backup.rs`：

- `spawn_daily()` 先 `sleep(24h)` 再备份（4-12 行）。服务器第一次启动后的 24 小时内没有备份；如果当天升级/故障，没有可用备份。
- 文件名只有 `%Y%m%d`（18-19 行），同一天多次运行会覆盖同名文件；保留策略按文件数而不是自然日。
- 备份全程持有 `state.db` 的 Mutex（20-27 行），大库备份期间所有请求会被阻塞。

这与 spec §9.1“每日备份、保留最近 7 份”方向一致，但验收 §11.14 要求的“云上自然日实测”尚未完成。建议启动后先做一次备份，再进入 24h 周期；文件名带时间；备份使用独立只读连接或快照，避免长时间占写锁；补一次恢复演练，而不只是“文件存在”。

### 5.6 P1：登录没有速率限制，且存在用户名时序差

`server/src/routes/identity.rs:109-183`：

- 用户名不存在时直接返回 `AUTH_REQUIRED`，不执行 Argon2 校验；用户名存在时才做昂贵哈希。这会造成可观测的时序差，理论上可枚举用户名。统一错误码解决了“响应体枚举”，没有解决“时间枚举”。
- 没有按 IP/用户名限速、失败计数、临时锁定。项目是 6 人熟人网络，风险可接受，但服务在公网 `0.0.0.0:8443`，固定密码又是全环境共用，暴力尝试的收益很高。

建议：对不存在用户也执行一次固定的 dummy Argon2 校验；加简单的失败计数/退避；至少限制单 IP 的登录尝试频率。不要把这套认证扩展成公网多租户。

### 5.7 P2：轮询线程的调试输出与分页

- `client/src/state.rs:96-103` 每个轮询周期 `eprintln!`，包含 handshaken、cookie 是否存在、applied、cursor、错误。没有打印 cookie 值，但仍是不必要的运行日志；发布版应移除或降为 `tracing::debug!`。
- `SyncEngine::poll_once()` 只处理一页；`spawn_polling()` 在 `hasMore=true` 时不会立刻再拉一页，只等下一个 30/120 秒 tick。首次同步/大批量变更会慢。建议在 `poll_once` 外层循环直到 `has_more=false`，或由轮询线程立即续拉。

### 5.8 P2：其他值得记录的点

- `server/src/db.rs:30-32` 只有 `CREATE TABLE IF NOT EXISTS`，没有 schema 版本表/迁移器。v1 无碍；未来“schema 只增不改”需要真正的迁移执行记录与回滚路径。
- `server/src/db.rs:34-60` 只在 `users` 表为空时创建首个管理员。若用户表非空但管理员全部被停用/误删，没有 break-glass 恢复流程。
- 内置插件版本在 `client/src/plugin_loader.rs:239-245` 硬编码，与各 `manifest.json` 重复；manifest 升版时容易忘记同步。建议从内置 manifest 读取，或至少在打包时校验一致。
- `server/src/auth.rs:39-46` 的 Cookie 设置了 `Secure`、`HttpOnly`、`SameSite=Strict`，方向正确；但没有 `__Host-` 前缀，也没有 CSRF token。当前只走 HTTPS + Strict，6 人项目够用；若未来开放跨站嵌入，需要重新评估。
- `frontend/src/main.ts` 首页修复和插件 seed 修复目前只存在于工作区，未提交、未进入旧安装包；不要把它们当成“已经发布”。

### 5.9 可信的优点

- `core/src/compare.rs` 明确采用半开区间 `[start, end)`，08:45 首尾相接不算冲突；两两冲突只取正时长交集，合并区间保留 `source_entry_ids`。这些边界与黄金夹具对应，设计是严谨的。
- `client/src/mirror.rs` 把“整批应用成功才推进游标”和“游标只前进”写进了实现，而不是只写在文档里。
- `server/src/routes/sync.rs` 对草稿可见性、`schedule_entry_weeks` 的父记录回退、`password_hash` 纵深剥离都有明确处理。
- `plugin_loader` 使用 `enclosed_name` 防 ZIP 路径穿越；`pack-schedpkg.mjs` 排除 `.env`、`*.db`、`*.pem`、`*.key`、`target/`、`node_modules/`；这些是实际做过的工作。
- 前端设计 token、Shadow Root、四态组件、空态真实文案，以及 `.work` 里的真实窗口截图，说明 UI 不是“只写规格”。

---

## 6. 阶段与验收状态

### 6.1 阶段门禁

| 阶段 | 报告状态 | 交接判断 |
|---|---|---|
| 阶段一 core 纯函数 | 完成，用户已确认 | 结构完整；有 160 个 core 测试的报告记录 |
| 阶段二 服务器 | 完成，用户已确认 | 端点齐全；有 249 个 workspace 测试的报告记录 |
| 阶段三 客户端内核 | 完成，用户已确认 | 310 个测试的报告记录；窗口截图存在 |
| 阶段四 前端与五插件 | 完成，用户已确认 | 五插件、417 个前端测试的报告记录；UI 截图存在；三项性能延至阶段五 |
| 阶段五 包系统与交付 | **进行中** | 任务 1-5 完成，任务 6 部分完成；正式发布目录已生成但与最新源码不一致 |

阶段五报告声称的最终数字是：

- Rust：**326 passed / 0 failed**（core 164 + server 95 + client 67）
- 前端：**417 passed / 33 files**
- `tsc --noEmit`、esbuild build 通过
- 六个 `.schedpkg` `verify` OK

但静态可见的日志只到较早期：

- `.work/full-test.log`：2026-11-13 19:40，最后可见汇总为 310 级别；
- `.work/p4-test.log`：2026-11-13 20:41，同为 310 级别；
- 没有找到与 326/417 对应的完整新日志。

这不等于报告造假，可能是后来补测但没有落盘；但**交接时应把 326/417 视为“待复跑确认”**，不要直接引用为当前证据。

### 6.2 第 11 节验收项速览

| 验收项 | 当前证据 | 交接判断 |
|---|---|---|
| 1 Linux server / Windows 客户端 | 有 Linux 二进制、安装包、云上联调记录 | 基本具备；干净 VM 未做 |
| 2 管理员建号、NFC 唯一、Argon2id、最近登录、最后管理员保护 | identity 测试报告、route 实现 | 代码与测试存在；未独立复跑 |
| 3 握手同步、断网读缓存、写在线 | sync/mirror/session 实现与测试 | 方向正确；真实数据只到“登录并建库” |
| 4 schema 兼容矩阵 | `fixtures/schema-compat/` + 测试 | 夹具存在；需复跑 |
| 5 TLS 指纹校验 / TOFU | 自定义 verifier + 测试 | 代码存在；未做错误指纹实机演示 |
| 6 PDF 本地解析、失败转手工、原文件不出本机 | pdf-import 七步管线 + 测试 | 设计成立；需真实 PDF 样本复测 |
| 7 比例显示、三人以上比对、08:45 边界、无数据不空闲 | core compare + 5 黄金夹具 + 前端夹具 | 这是项目最扎实的部分之一 |
| 8 感想/留言/权限/ACTIVE-SOURCE_CHANGED-DETACHED/409 | server discussion + core + 测试 | 服务端能力齐；**重新关联 UI 目标选择未接入** |
| 9 `/api/dev-guide` 免认证 | 路由 + foundation 测试 | 有实现 |
| 10 自身可打包、无秘密 | `release/packages/kernel-3.0.0.system.schedpkg` + 打包脚本排除规则 | 制品存在；仍需以最终源码重打 |
| 11 治理提案/快照/记名/2/3/撤回/无自动部署 | governance + 前端治理页 | 测试报告覆盖；未独立复跑 |
| 12 纯函数与黄金夹具 | Rust/前端共用 `fixtures/compare/` | 结构正确；需复跑 |
| 13 core 无平台 API/`#[cfg]` | 实施报告称 grep 零命中 | 未独立 grep；建议交接时复验 |
| 14 迁移/备份/流量 | 迁移演练、132B/次、约 16.31 MiB/月报告 | **云上每日备份自然日/7 份未完成** |
| 15 systemd 自启与崩溃重启 | WSL/ECS 报告记录 | 有记录；未独立复跑 |
| 16 插件 Shadow Root / requiresHostApi / 多版本 | 代码 + 测试 + 报告 | 基本具备；seed 修复未提交 |
| 17 data_dir 整体迁移/回退/能力门控 | `client/src/data_dir.rs` + 测试 | 代码完整；需复跑 |
| 18 干净 Windows VM 离线安装/零残余 | 本机静默安装/卸载记录 | **干净 VM 未做，这是明确缺口** |
| 19 性能预算 | 报告给出冷启动、比对、留言、PDF 数字 | 不是低端机实测；Edge headless + 4x 限流，只算模拟 |
| 20 反 slop / 空态真实内容 / 截图 | `.work` 截图 + 报告 | 有证据；最终包需重截 |

### 6.3 明确未完成项

1. 云上每日备份的**自然日实测**与 7 份保留验证。
2. 干净 Windows 虚拟机离线安装、首启、卸载、全局零残余复测（§11.18）。
3. `{root}/app/` + `{root}/data/` 的字面布局（§9.2）；当前是程序与 `data/` 同根。
4. discussion 的“重新关联”UI 目标选择流程；服务端接口已就绪，UI 未接入。
5. 最终以干净源码重建安装包、system 包、`release/3.0.0` 与 `SHA256SUMS.txt`。
6. 阶段五最终门禁报告与用户确认。

---

## 7. 建议的接手顺序

### 第 0 步：先冻结，不要继续发旧包

1. 停止分发 `release/3.0.0/setup-3.0.0-x64.exe`，在 README/群公告标注“旧构建，待重建”。
2. 清理 §5.1 的真实凭据；不要把它们复制到新目录或新文档。
3. 确认 `tmp_cloud_sync.rs` 不再参与任何测试。

### 第 1 步：决定未提交修复的去留

建议进入 3.0.0 的：

- `plugin_loader.rs` 的内置插件 seed；
- `main.ts` 的首页 slot 修复；
- 对应 `kernel_test.rs` 测试。

建议不要进入发布版的：

- `state.rs` 的 `eprintln!` 调试输出；
- `tmp_cloud_sync.rs`。

如果决定进入，提交时把 seed 修复与测试放在同一个 commit，首页修复单独一个 commit，便于回滚。

### 第 2 步：重建并验证发布链

在干净工作区按顺序执行（以下命令本次未运行，只作为接手方案）：

```sh
# 1. Rust 全量回归
source scripts/dev-env.sh
cargo test --workspace

# 2. 前端回归与构建
cd frontend
npm test
npm run typecheck
npm run build
cd ..

# 3. 插件/system 包
node scripts/pack-schedpkg.mjs all
node scripts/pack-schedpkg.mjs verify release/packages/*.schedpkg

# 4. Windows 安装包
node scripts/build-installer.mjs

# 5. 发布目录与 SHA
node scripts/release.mjs
```

注意：

- 当前机器是 Windows，README 的 `source scripts/dev-env.sh` 假定 POSIX shell；若没有可用 bash，需按 `scripts/dev-env.sh` 设置 `CARGO_HOME`/`RUSTUP_HOME`/`PATH`，或在 WSL 中执行。
- 重建后必须比较 `release/3.0.0/setup` 与 `release/artifacts/setup` 的 SHA，不能只看见文件存在就认为成功。
- 安装包内应能验证到：首页 h1/状态行不被空态覆盖；首页插件表出现五个内置插件；登录后 `local.db` 建立；退出/卸载行为符合 README。

### 第 3 步：补齐验收缺口

1. **云上备份**：让服务连续运行至少 8 个自然日，记录每日备份文件名与大小；停服后把最新备份 + `certs/` + `.env` 恢复到第二实例，比较 `/api/v1/sync/stats` 与指纹。不要用“手动调用一次备份”替代自然日验证。
2. **干净 Windows VM**：全新 Win10/11 快照，断网安装；检查 `resources/`、`data/source/3.0.0/`、`data/devkit/2026.11/`、`dev-env.cmd`；完成登录→配置→课表→PDF→比对→留言；卸载后检查程序目录、PATH、注册表、全局包目录；`data/` 按设计保留。
3. **布局**：自定义 NSIS 模板，把程序放入 `{root}/app`、数据放入 `{root}/data`；验证升级不会覆盖用户数据，卸载不会误删用户数据。
4. **retarget UI**：在 discussion 里补目标日期/条目选择，调用现有 `PUT .../reflection?date=` + `retarget_from_id`；覆盖目标已有感想 400、权限拒绝、成功重关联三种路径。
5. **性能**：用真实低端机或更可信的限流环境，测 Tauri 实际窗口，不用 Edge headless 代替；至少覆盖冷启动、6 人比对首帧、500 条留言、50 页 PDF。

### 第 4 步：再谈“完成”

只有当以下条件同时成立，才建议把 3.0.0 标为完成：

- `release/3.0.0` 由当前 commit 的干净工作区重建，SHA 与 `release/artifacts` 一致；
- 全量 Rust/前端测试有可复现日志；
- 云上备份自然日验证通过；
- 干净 VM 离线安装/卸载通过；
- 布局偏差有明确裁决（修掉或用户书面接受）；
- `IMPLEMENTATION_REPORT.md` 的阶段五门禁更新为实际结果，不再保留“进行中/待完成”。

---

## 8. 运维与安全注意事项

1. `data_dir` 是客户端全部本地状态的边界：`config.toml`、`data/mirror.db`、`plugins/`、`plugin-data/`、`runtimes/`、`devkit/`、`source/`、`cache/`、`logs/`。拷走即迁移，删除即干净卸载（程序本体除外）。
2. 服务器全部权威状态 = SQLite + `certs/` + `.env`。`.env` 不进 Git、不进包；固定密码只存 Argon2id 哈希。
3. 服务器证书是自签长期证书，指纹通过带外方式交付；客户端指纹变更必须显式确认（TOFU）。不要把“跳过证书校验”当成排障手段。
4. 插件没有沙箱（规范明确写了）。只安装认识作者、且哈希/提案可核对的包；系统包必须经过治理投票，且仍然手动安装，不存在自动部署。
5. `.work` 不是发布目录。打包前确认不包含 `.work`、`.env`、`*.db`、`*.pem`、`*.key`、`target/`、`node_modules/`。
6. 当前云服务器地址与指纹在 `E:\sched-rel-test\data\config.toml` 中；该文件属于测试数据，不要复制进安装包或公开仓库。

---

## 9. 需要项目 owner 先裁决的问题

1. 首页修复、插件 seed 修复是否进入 3.0.0？如果不进入，旧安装包可以继续用，但必须明确“首页已知问题”并停止把它当作已修复。
2. `{root}/app` + `{root}/data` 是 3.0.0 的发布阻塞项，还是接受当前“同根大文件夹”作为等价实现？
3. retarget UI 是 3.0.0 必须项，还是 3.1 的功能？服务端已具备，UI 缺失不影响数据正确性，但影响验收第 8 项的完整度。
4. 固定密码是否需要在本次交付前更换？如果 `.work` 或 `tmp_cloud_sync.rs` 曾经离开过本机，应按已泄露处理。
5. 干净 Windows VM 由谁提供、何时可用？这是当前唯一必须依赖外部环境的验收项。

---

## 10. 交接结论

- **可继承的部分**：core 纯函数、同步协议、TLS 钉扎、数据模型、插件框架、构建/发布脚本，均有清晰代码边界和测试结构。
- **不能直接继承的部分**：`release/3.0.0` 的“已完成”叙事、326/417 测试数字、性能数字、首页已修复的假设。它们要么过期，要么缺少可复现证据。
- **接手第一件事**：清理凭据、处理未提交修复、重建发布链；不要先改业务代码。
- **项目性质**：6 人熟人玩具项目。当前的单连接、固定密码、无沙箱插件模型在这个规模内是合理取舍；不要在没有重新设计认证、租户隔离和插件安全的情况下把它推向公网多租户。
