# WBET · What_BBLs_eat_today

一个 6 人熟人圈子用的课表比对小工具：各自导入自己的课表，然后并排看谁在哪节课有空、哪节课撞车。

产品名 `What_BBLs_eat_today`，简称 **WBET**；内部包名与插件 ID 沿用 `com.sched.client`。

> 客户端 3.3.3 · 内核 3.2.0（SPEC-3.2）· schema v1

## 它是什么

- **一切皆插件**：内核只负责鉴权、同步、路由与插件装载，课表、导入、比对、留言、治理全部是插件
- **自建服务器**：Rust + axum，TLS 自签证书 + 指纹固定（TOFU），数据只在自己那台机器上
- **桌面端 Tauri 2**：Windows 客户端，前端是 TypeScript + esbuild 裸打包，插件跑在 Shadow DOM 容器里
- **没有注册流程**：名额 6 人（含管理员），用「用户名 + 统一固定密码」登录即占坑；库内只存 Argon2id 哈希
- **熟人信任模型**：插件包无沙箱，安装时按作者用户名信任；系统包升级要先在服务器里发起提案、记名投票通过

它不是一个给班级或学校用的排课系统：没有账号体系运营、没有多租户、没有云端托管安装包，定位就是小圈子的玩具。

## 技术栈

| 层 | 目录 | 内容 |
|---|---|---|
| 内核 | `core/` | 实体类型、schema 校验、鉴权、同步协议、治理规则（无 IO，纯逻辑） |
| 平台层 | `platform/` | 路径解析、时钟、文件系统等宿主能力 |
| 服务器 | `server/` | axum 0.8 + rustls + rusqlite（bundled），systemd 单进程 |
| 客户端 | `client/` | Tauri 2 壳 + 插件装载器 + 轮询同步状态机 |
| 前端 | `frontend/` | TypeScript + esbuild，无框架；hash 路由、设计 token、四态组件 |
| 插件 | `plugins/builtin/` | 5 个内置插件，可装卸、可替换 |
| 契约 | `fixtures/` | 前后端共用的黄金夹具（比对算法、导入解码、鉴权响应） |

## 内置插件

| 插件 | 版本 | 干什么 |
|---|---|---|
| `schedule-view` | 0.1.0 | 课表视图。所有人都有作息时按真实分钟轴画，任一人缺作息就整页切节次轴 |
| `course-import` | 2.0.0 | 课表的导入、修改与记录。教务导出 / 手工 / PDF 三条路，历史按学期一行 |
| `compare` | 1.1.0 | 比对算法（`compare:v1`）与旧独立比对页的重定向；并排比对已并入课表视图 |
| `discussion` | 3.0.0 | 感想留言。无参数是全局索引，感想与留言分组，原课程删除后仍给坐标 |
| `onboarding-admin` | 3.0.0 | 建号与首次向导、插件管理、安装包校验、History of Democracy（提案/记名票/改票/重算） |

插件包与系统包都是 `.schedpkg`（ZIP + manifest + sha256）。开发规范随包分发，服务器上也能免认证取到：`GET /api/dev-guide`。

## 界面

左侧八项目录固定可见、不折叠，文案与顺序的唯一来源是 `frontend/src/content/navigation.ts`。首页 `#/home` 是品牌落地页，不占目录位。

| # | 目录项 | 路由 |
|---|---|---|
| 1 | 使用说明 | `#/manual` |
| 2 | 课表视图 | `#/plugins/schedule-view`、`#/plugins/schedule-view/t/{term}` |
| 3 | 课表的导入、修改和记录 | `#/plugins/course-import` |
| 4 | 感想留言 | `#/plugins/discussion` |
| 5 | 插件管理 | `#/plugins/onboarding-admin/plugins` |
| 6 | 登录、设置和账号管理 | `#/settings`、`#/login`、`#/plugins/schedule-view/time-config` |
| 7 | 深入了解 WBET | `#/about` |
| 8 | History of Democracy | `#/plugins/onboarding-admin/governance` |

## 构建

需要 Rust stable（edition 2021）与 Node 20+。前端、服务端、客户端三处版本号必须一致，发布脚本会交叉核对 `Cargo.toml`、`client/tauri.conf.json`、`frontend/package.json`。

```sh
# 前端
cd frontend && npm install && npm run build     # -> frontend/dist
cd frontend && npm test                         # Vitest，含与 Rust 共用的黄金夹具

# Rust：core / platform / server / client
cargo build --workspace
cargo test -p sched-core
cargo test -p sched-client --lib
cargo test -p sched-client --test kernel_test
```

> `cargo test --workspace --all-targets` 在 Windows 上会因 `tauri::generate_context!` 复制 bcmap 资源被系统拒绝（os error 5）而失败，按包或按 test 分开跑即可。

```sh
# Windows 一体安装包（含源码快照 + devkit + WebView2 离线安装器）
node scripts/devkit.mjs build
node scripts/build-installer.mjs                # -> release/artifacts/setup-<version>-x64.exe

# Linux 服务器（WSL 内 musl 静态构建，与 glibc 无关）
node scripts/build-server-linux.mjs             # -> release/artifacts/sched-server-<version>-linux-x86_64.tar.gz

# 插件包 / 系统包 / 发布封装
node scripts/pack-schedpkg.mjs all
node scripts/make-release.mjs
node scripts/make-release.mjs --verify          # 复算 SHA256SUMS.txt 逐文件比对
```

构建安装包时可内置默认服务器地址与指纹（不注入则写空地址 + 64 个 0 的占位指纹，首启由向导填写）：

```sh
SCHED_DEFAULT_SERVER_URL=https://<your-host>:8443 \
SCHED_DEFAULT_CERT_FINGERPRINT=<sha256 hex> \
node scripts/build-installer.mjs
```

## 安装与使用

1. 从 [Releases](https://github.com/NagasakiSoyo0720/What_BBLs_eat_today/releases) 取 `setup-3.3.3-x64.exe`，双击安装（默认 `%LOCALAPPDATA%\WBET`）。公开版安装包**没有内置任何服务器地址与指纹**，首启在「登录、设置和账号管理」里填自己的。
2. 首次向导在「引导与管理」页：服务器地址 → 登录或占坑（用户名 + 固定密码）→ 学期 → 作息（可选）→ 课表来源（教务导出 / 网页抓取 / PDF / 粘贴 / 手工）→ 完成。
3. 数据目录默认在安装根目录 `data/`：本地镜像库、插件、插件私有数据、`source/{version}/` 源码快照、`devkit/2026.11/`。删掉安装目录与 `data/` 就是干净卸载。
4. 想改代码：`data/dev-env.cmd` 进带便携 Node/esbuild/TS/Git 的构建环境，源码在 `data/source/{version}/`。

## 服务器部署

```sh
sudo FIXED_PASSWORD='<统一固定密码>' ADMIN_USERNAME='<首个管理员>' \
     bash deploy-server.sh sched-server-3.3.3-linux-x86_64.tar.gz
```

- 服务器监听 `8443`，首启日志会打印 TLS 证书 SHA-256 指纹；把指纹带外交给打包者，用构建变量内置
- 固定密码来自 `.env` 的 `FIXED_PASSWORD`，库里只存 Argon2id 哈希；`.env` 不进 Git、不进包
- 名额满（6）后新人无法建号，已有账号仍可登录；没有注册端点、没有邀请码
- 系统包升级：先在服务器发起提案 → 记名投票 → 通过后手动安装

## 分发与信任

- 安装包与服务器包通过 Release 分发，接收方用 `SHA256SUMS.txt` 校验完整性
- 插件无沙箱，安装界面展示作者、版本、`devGuideVersion` 与信任声明，按作者用户名信任
- 系统包与插件包都不会带上真实课表样本（`fixtures/` 与测试文件不进包）

## 已知限制

- 安装包布局是「程序与 `data/` 同根」，还没做成 `{root}/app/` 子目录（要改自定义 NSIS 模板）
- 比对首帧、500 条留言渲染、50 页 PDF 三项端到端性能未在低端机补测

## License

MIT，见 `scripts/assets/system/LICENSE`。

## 维护者文档

`docs/续作交接.md`（接手先读：坐标、构建顺序、测试基线、踩过的坑）、`IMPLEMENTATION_REPORT.md`（实施记录与阶段门禁）、`docs/架构现状-3.0.0.md`（代码结构实况）、`docs/交接记录/`（按日期存档）、`docs/开发改造规范.md` 与 `docs/插件开发规范.md`（第 7、8 节副本）。

`.work/`、`target/`、`.toolchain/`、`release/` 都是本机工作区与构建产物，不入库。
