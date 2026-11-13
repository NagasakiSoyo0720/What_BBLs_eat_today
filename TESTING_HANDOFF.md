# 课表比对系统 3.0.0 测试交接

- 交接日期：2026-11-14
- 代码状态：`E:\sched-v3`，`main@f2d20b2`，工作区仅剩未跟踪的审计交付物（不要提交）
- 发布件：`E:\sched-v3\release\3.0.0\`
- 适用对象：下一轮负责系统测试与规划的人/Agent

## 0. 一句话现状

3.0.0 已构建、已部署、已做过安装/升级/卸载、插件动态加载、账号与公网登录验证；**功能级端到端测试还没系统做过**，本轮的目标就是把五步向导到治理投票的真实用户流程跑一遍并留证。

## 1. 可用的东西

| 项 | 位置 / 值 |
|---|---|
| 源码 | `E:\sched-v3`（真实 Git，分支 `main`） |
| Windows 安装包 | `E:\sched-v3\release\3.0.0\setup-3.0.0-x64.exe`（SHA-256 `9537589e…49cc2`） |
| Linux 服务器包 | `E:\sched-v3\release\3.0.0\sched-server-3.0.0-linux-x86_64.tar.gz`（`923cc5f3…8fe564c`） |
| 发布清单 | `E:\sched-v3\release\3.0.0\SHA256SUMS.txt`、`BUILD_INFO.json` |
| 本机已安装客户端 | `E:\sched-e2e-fresh\app\sched-client.exe`（数据在 `E:\sched-e2e-fresh\data`） |
| 云服务器 | `sched.example.com`，Ubuntu 24.04，systemd 服务 `sched-server`，端口 8443 |
| SSH | `ssh -i $env:USERPROFILE\.ssh\your-deploy-key root@sched.example.com` |
| 当前唯一账号 | 用户名 `TogawaSoyo`，角色 admin，active |
| 固定密码 | 读 `$env:USERPROFILE\.sched-cloud\fixed-password.txt`；**不要写进日志、提交或对话** |
| TLS 指纹 | `YOUR_CERT_SHA256_HEX`（已内置安装包） |
| 便携工具链 | `E:\sched-v3\.toolchain`；`cargo` 不在 PATH，见第 10 节命令 |
| 前端依赖 | `E:\sched-v3\frontend\node_modules` 已安装 |
| 历史截图 | `E:\sched-v3\.work\phase*.png` |

云上数据库是**全新空库**：只有 `TogawaSoyo` 一个管理员，没有课表、感想、留言、提案。测试需要自己建号与造数据。

## 2. 已经验证过的（不要当新缺陷重复报）

- `cargo test --workspace` 全绿；前端 `tsc --noEmit` 干净、`npm test` 422 项通过。
- 安装包：全新安装、旧平铺布局就地升级、静默卸载；`{root}/app` + `{root}/data` 布局；内置服务器地址与指纹；首启释放 `source/3.0.0` 与 `devkit/2026.11`。
- 卸载后注册表零残余（`HKCU\Software\sched` 与卸载登记键均删除），`data/` 按设计保留。
- 第三方插件：真实 `.schedpkg` 安装后启用、重启出现导航、路由渲染；`plugin_enable` / `plugin_uninstall` 真实 command 验证；禁用/切换/删除版本由 Rust 测试覆盖。
- 云端：systemd active、公网 8443 `hello` 200、`TogawaSoyo` 登录 200、启动即备份、TLS 指纹未变。
- 迁移演练、systemd `kill -9` 自愈、流量实测（约 16.31 MiB/月）、性能六项（warning 内，低端口径为 Edge + 4x CPU 限流模拟）。
- 比对 5 个黄金夹具、schema 兼容矩阵、讨论权限矩阵/线程树、治理计票等**纯函数与集成测试**已通过。
- 已知限制见第 8 节，不要当成本轮新发现。

## 3. 本轮建议的测试顺序

1. **10 分钟冒烟**：启动客户端 → 登录 → 首页状态行 → 建 3 个普通用户 → 建一套作息与课表并发布。
2. **单人主流程**：五步向导 → 建作息 → 建课表 → 发布 → 修订一次 → 冲突 409。
3. **多人比对**：3 人各自建课表 → 比对页验证无数据/空闲/冲突/共同空闲。
4. **讨论**：感想唯一、权限矩阵、线程 3 层折叠、软删除、重新关联与 400 冲突。
5. **同步与离线**：断网读缓存、恢复后追平、重新同步、500+ 变更的 hasMore。
6. **插件**：包安装器装 demo 包 → 插件管理启用 → 重启 → 导航/路由 → 停用/切换/删除/卸载 → 非法包拒绝。
7. **治理**：6 人时发起提案 → 记名投票 → 4 票通过/反对数学否决/撤回 → 客户端本地重算计票。
8. **管理边界**：停用账号、吊销会话、最后管理员保护、登录审计、TOFU 改指纹。
9. **PDF 导入**：准备一份带文本层的真实课表 PDF（≤20MB、≤50 页），跑解析→校正→发布。
10. **性能复测**：按 9.6 六项在当前机器测一次，记录环境。

## 4. 测试用例清单（按优先级）

### P0

| ID | 场景 | 关键步骤 | 预期 |
|---|---|---|---|
| A1 | 登录成功/失败 | 正确密码、错误密码、不存在用户名 | 成功进首页；失败统一提示，不暴露用户名是否存在 |
| A2 | 五步向导 | 服务器与登录 → 学期 → 节次 → 课表来源 → 完成 | 每步可返回；指纹不符时禁止继续；完成后进我的课表 |
| A3 | 建号 | 管理员建 3～5 个普通用户 | 列表可见、可登录、NFC 重名被拒 |
| B1 | 作息与课表 | 建配置、加课程、发布 | 发布生成新版本，旧版本归档；真实时间比例显示 |
| B2 | 修订冲突 | 两个客户端先后用同一 `expectedBaseVersion` 发布 | 后到者 409，重拉后可重放 |
| C1 | 3 人比对 | 3 人不同作息/课表 | 冲突、共同忙碌、共同空闲、无数据区分正确；08:45 首尾相接不冲突 |
| D1 | 感想唯一 | 同一实例重复提交 | 更新而非新增；他人不可写 |
| D2 | 权限矩阵 | 所有者/他人分别尝试根留言、回复感想、删留言 | 与 §6.5 矩阵一致，服务器拒绝越权 |
| D3 | 重新关联 | 目标日期空/已有感想 | 空则移动并跳转；已有则 400 文案，表单保留可换日期 |
| E1 | 断网读/写 | 停服务器或改错地址 | 缓存可读并显示截止时间；写失败且输入保留，恢复后可重试 |
| E2 | 重新同步 | 手工污染本地库后重新同步 | 与服务器 stats 一致，游标重算 |
| F1 | 插件安装 | 包安装器选 demo 包 | 校验、展示作者/信任声明、安装成功 |
| F2 | 插件启停 | 插件管理启用 → 重启 | 导航出现、路由可用；停用/切换/删除/卸载后重启消失 |
| F3 | 非法包 | 哈希不符、入口 `../`、入口缺失、超 4 MiB、ZIP 超限 | 安装器拒绝并给出原因 |
| G1 | 治理通过 | 6 个 active 用户，4 票 approve | 立即 approved；记录同步到各客户端 |
| G2 | 反对否决/撤回 | reject > n−threshold；提案人撤回 | rejected / withdrawn；票事件只追加 |

### P1

| ID | 场景 | 预期 |
|---|---|---|
| A3 | 停用账号、吊销会话 | 已有会话立即失效；不能停用自己/最后管理员 |
| A4 | 登录审计 | 用户看到最近 20 条，含时间与来源 IP |
| A5 | TOFU | 修改指纹必须显式确认，未确认拒绝保存 |
| B3 | 排版 | 周视图比例、课间空白、重叠水平错开、窄窗口卡片 |
| H1 | PDF | 无文本层明确失败；未映射行可见；原文件不出本机 |
| H2 | 大纲 | 50 页/20MB 边界、加密 PDF 明确失败 |
| I1 | 幂等 | 同 key 重放返回首次结果 |
| I2 | schema 握手 | 服务器区间外时客户端拒绝读写并提示取新包 |

## 5. 测试数据准备

- 用户：用 `TogawaSoyo` 在「引导与管理 → 账号管理」建号。建议 `alice`、`bob`、`carol`、`dave`、`erin` 五个普通用户，凑满 6 人做治理与 3 人比对。
- 作息：至少准备两套不同节次时间（例如 08:00 起 vs 08:15 起），验证真实分钟换算。
- 课表：每人 2～4 门课，覆盖同学期、不同星期、有/无课日；至少一人留一张空课表验证“有课表但当天无课”。
- PDF：自己准备一份带文本层的课表 PDF；仓库没有 PDF 夹具。
- 治理：提案需要 6 个 active 用户才能验证 4 票阈值；选民用创建时快照。
- 客户端干净状态：关闭客户端后把 `E:\sched-e2e-fresh\data` 改名备份，再启动会重新走首启；**先征得用户同意**。

## 6. 自动化与证据采集

### 真实 Tauri 应用驱动（推荐）

Windows UIAutomation **看不到 Shadow DOM**，插件页面无法用 UIA 点。用 WebView2 远程调试：

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9333'
Start-Process 'E:\sched-e2e-fresh\app\sched-client.exe'
```

然后 `http://127.0.0.1:9333/json` 找 `tauri.localhost` 页面，WebSocket 发 `Runtime.evaluate`。

- 现成脚本：`E:\sched-plugin-src\cdp_verify.mjs`（enable/uninstall/dump 三种模式），已实测能调用 `window.__TAURI__.core.invoke` 并读 `.nav` 文本；demo 包在 `E:\sched-plugin-pkgs`。这些都在仓库外，不是交付物；若目录不存在，按本节说明重写即可。
- **不要用 9222**：本机 Lenovo Vantage 的 WebView 已占用。
- 可验证命令：`plugin_enable`、`plugin_disable`、`plugin_delete_version`、`plugin_uninstall`、`plugin_loadables`、`plugin_list`、`session_login`、`data_query` 等。

### 截图

- `E:\sched-v3\.work\capture-phase4.ps1` 可枚举 `Tauri Window`、UIA 点击浅层导航、`PrintWindow` 只截应用窗口。
- 注意取面积 ≥ 800×500 的真实窗口，窗口最小化时先 `ShowWindow(SW_RESTORE)`。

### 证据目录

建议全部放 `E:\sched-v3\.work\test-2026-11-14\`（`.work` 已 gitignore），命名 `用例ID-步骤.png`、`用例ID.log`。

## 7. 危险操作与约束

1. **不要改云上数据库**，除非用户明确同意。当前只有一份空库；删了要重建账号。
2. **不要重装/重跑安装包测试而不备份注册表**：安装器会改写 `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\sched-client` 与 `HKCU\Software\sched`，卸载会删除它们，导致本机现有安装失去登记。测试前导出、测试后导入，并重建快捷方式指向 `E:\sched-e2e-fresh\app\sched-client.exe`。
3. **不要提交** `DELIVERY-2026-11-14/`、`HANDOVER.md`、`audit-package/`、`audit-package.zip`。
4. **不要**把固定密码、SSH 私钥写入仓库、日志、截图或对话。
5. **不要**在未改代码时重建发布件；如果改了代码，按第 10 节完整链重建并同步报告哈希。
6. 云上只有 `TogawaSoyo` 一个管理员，测试建号时不要删掉它。
7. 服务器 `systemctl restart` 会触发一次启动备份，属正常。

## 8. 已知限制（不要当新缺陷）

1. `runtimeDependencies` 未实现：带外部运行时的插件不会被安装。
2. 插件私有数据落 `plugin-data/{id}/store.json`，不是规格字面的 `plugin_data_{id}` 表。
3. change_log 90 天归档与 410 未实现（规格为“可归档”）。
4. 离线写只保留页面内输入，应用重启不保留。
5. 会话吊销需已知会话 ID，规格端点清单没有会话列表接口。
6. 干净 Windows VM 未复测；云上备份 7 份未等满自然日。
7. CR-05 schema 迁移器、CR-13 幂等键绑定留 3.0.1。
8. 安装包未签名，SmartScreen 会提示“更多信息 → 仍要运行”。
9. 未做登录限流（ADR-10 明确不做）。
10. 插件无沙箱（ADR-5 明确不做）。

## 9. 交付物与报告格式

建议新建 `TEST_REPORT.md`，至少包含：

- 环境：Windows 版本、CPU/内存、是否限流、客户端版本/commit、服务器指纹。
- 用例表：ID、结果（通过/失败/阻塞）、证据链接、备注。
- 缺陷：严重度、复现步骤、期望/实际、日志或截图、是否新引入。
- 结论：能否发布；未覆盖项与原因。

缺陷分级沿用审计口径：P0 发布阻断、P1 发布前应修、P2 可后续版本。

## 10. 常用命令

```powershell
# Rust 全量测试（cargo 不在 PATH）
$env:CARGO_HOME='E:\sched-v3\.toolchain\cargo'
$env:RUSTUP_HOME='E:\sched-v3\.toolchain\rustup'
& 'E:\sched-v3\.toolchain\cargo\bin\cargo.exe' test --workspace

# 前端
cd E:\sched-v3\frontend
npm run typecheck
npm test
npm run build

# 安装 / 卸载（示例目录，会改写注册表，先备份）
Start-Process 'E:\sched-v3\release\3.0.0\setup-3.0.0-x64.exe' -ArgumentList '/S','/D=E:\sched-test' -Wait
Start-Process 'E:\sched-test\uninstall.exe' -ArgumentList '/S' -Wait

# 客户端
Start-Process 'E:\sched-e2e-fresh\app\sched-client.exe'
Get-Process sched-client | Stop-Process -Force

# CDP
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9333'
node E:\sched-plugin-src\cdp_verify.mjs dump

# 服务器
ssh -i $env:USERPROFILE\.ssh\your-deploy-key root@sched.example.com
systemctl status sched-server
journalctl -u sched-server -n 50 --no-pager
ls -l /opt/sched/data/backups

# 公网握手
Invoke-WebRequest -Uri 'https://sched.example.com:8443/api/v1/hello' -SkipCertificateCheck

# 重建发布件（只在代码变更后）
node E:\sched-v3\scripts\build-installer.mjs
node E:\sched-v3\scripts\build-server-linux.mjs
node E:\sched-v3\scripts\release.mjs
```

## 11. 决策记录（测试时不要推翻）

- retarget 复用 `PUT …/reflection?date=` + `retarget_from_id`；目标已有感想返回 **400**，不是 409。
- 三项性能按当前机器实测 + Edge/4x CPU 限流并标注，用户已确认。
- `packaging/` 已移到 `scripts/assets/system/`；system 包 LICENSE 用 MIT。
- 服务器固定用 `sched.example.com`，客户端内置指纹；换证书必须重建安装包。
- 3.0.0 范围一次补齐；干净 VM 与 7 日备份观察本轮跳过并写入已知缺口。
