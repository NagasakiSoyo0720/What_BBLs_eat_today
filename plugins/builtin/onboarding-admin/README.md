# 引导与管理（onboarding-admin）

内置插件。承担首次使用向导与日常管理界面：账号管理、本人登录记录、治理记录（提案 /
记名票 / 改票留痕 / 本地计票重算）、`.schedpkg` 包安装器、插件版本查看。
所有页面挂在 `#/plugins/onboarding-admin` 下，侧栏入口「引导与管理」。

## 用途

| 子路径 | 页面 | 说明 |
|---|---|---|
| `/` | 总览 | 服务器 / 证书指纹 / 数据目录 / 当前登录用户，以及各页面入口 |
| `/wizard` | 首次使用向导 | 固定五步，每步可返回：服务器与登录（TOFU 指纹）→ 学期 → 节次时间 → 课表来源 → 完成 |
| `/admin` | 账号管理 | 建号、启用/停用、角色调整、按会话 ID 吊销会话；最后一名有效管理员受保护 |
| `/logins` | 我的登录记录 | 最近 20 次登录时间与来源 IP，仅本人可见 |
| `/governance` | 治理记录 | 提案列表、选民快照、每人当前票与改票留痕、撤回入口、时间线与本地计票重算 |
| `/installer` | 包安装器 | 文件名 / manifest / guide 版本 / kind / 内核区间 / SHA-256 预校验，展示 §7.6 信任声明原文，调用 `plugin_install_package` |
| `/plugins` | 插件管理 | 每个插件的全部安装版本与当前启用版本；启用/停用/切换/删除/卸载入口 |

## 扩展点

- **纯规则层** `src/core/*`：`wizard.ts`（步骤、指纹判定、学期/作息校验与载荷）、
  `admin.ts`（用户名规范化、建号校验、最后管理员保护）、`governance.ts`（计票镜像、
  记名票 ViewModel、提案表单）、`pkg.ts`（文件名、最小 ZIP 目录、内容摘要输入、
  manifest 预校验、信任声明、插件分组）、`api.ts`（写通道返回解析与错误码文案）。
  新增规则一律进入 core 并配单测，壳不写规则。
- **表现层** `src/index.ts`：路由分发与七个页面渲染；新增页面在 `BASE` 下注册子路径并
  在总览 `HUB_LINKS` 加入口。
- `provides.algorithms` / `provides.importers` 为空：本插件不提供算法或导入器契约。

## 主机 API 依赖

| 分组 | 用途 | 硬依赖 |
|---|---|---|
| `data.query` | 读本地同步镜像：`users`、`update_proposals`、`proposal_electorate`、`votes`、`vote_events` | 是 |
| `data.write` | 在线写：登录外的建号/改账号/吊销会话、提案/投票/撤回、作息与学期草稿 | 是 |
| `session.current` | 当前登录用户与管理员判定 | 是 |
| `platform.capabilities` | `host.has` 探测非硬依赖能力 | 是 |

非硬依赖（运行时经 `host.has` 探测）：

- `plugin.manage`：插件启用/停用/切换/删除/卸载的命令，阶段五才提供；缺失时按钮禁用并
  提示「管理命令待阶段五」，不调用不存在的命令。
- `algorithms.invoke`：本插件当前不调用算法契约；若后续需要，先探测、缺失即降级。

## 降级行为（§8.3）

- **插件管理命令缺失**：列表照常显示（`plugin_list` 可用），所有写操作按钮禁用并标注
  「管理命令待阶段五」，不崩溃。
- **`GET /users/me/logins` 不可经写通道读取**：当前内核 `data_write` 只接受
  POST/PUT/PATCH/DELETE，壳会捕获错误并渲染错误三要素（发生了什么 / 原因 / 可做什么），
  其余页面不受影响。待内核补齐只读通道后移除该降级。
- **服务器写入失败**：写通道错误统一经 `core/api.ts` 解析，页面保留输入并显示原因
  （字段明细优先，其次错误码说明），可重试。
- **本地镜像为空**：治理、账号、插件列表走四态中的空态，并给出下一步入口。
- **插件私有存储不可用**：向导进度不落盘（只失去断点续填能力），页面提示后仍可走完流程，
  不影响建号/登录与提交。
- **插件升级/回退**：已发布 `(id, version)` 不可覆盖，包安装器在预校验阶段即拒绝同名同版本
  覆盖；回退依赖「插件管理」切回旧版本（阶段五命令）。

## 测试

pure core 单测不依赖宿主环境（node 环境）：

```bash
cd frontend
npx vitest run
```

`frontend/vitest.config.ts` 的 include 覆盖 `../plugins/builtin/*/src/**/*.test.ts`，
本插件 5 个测试文件共 75 个用例。类型检查：

```bash
cd frontend
npx tsc --noEmit --strict --target ES2022 --module ESNext --moduleResolution bundler \
  --lib ES2022,DOM,DOM.Iterable --skipLibCheck src/css.d.ts \
  ../plugins/builtin/onboarding-admin/src/index.ts
```

## 依赖环境声明

- `runtime: webview only` —— 纯 webview 插件，无 Python/Node 等外部运行时，
  `runtimeDependencies` 为空。
- 构建 devkit 版本：`DEV-GUIDE-3.0`、`PLUGIN-GUIDE-3.0`。
- 内核区间：`minKernelVersion 3.0.0` ～ `maxKernelVersion 3.x`（`plugin_loader` 同时校验）。

## 打包说明（阶段五）

`manifest.json` 的 `sha256` 当前为空串：内容 SHA-256 需在阶段五打包时按
「除 `manifest.json` 外的相对路径排序 + 0x00 + 文件字节 + 0x00」计算后回填，
与 `plugin_loader::content_sha256` 一致。打包还需按 §7.3 附带 `README.md`、
`LICENSE`、`docs/开发改造规范.md`、`docs/插件开发规范.md`。
