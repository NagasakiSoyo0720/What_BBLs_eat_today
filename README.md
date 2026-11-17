# WBET · What_BBLs_eat_today（SPEC-3.2 内核 / 客户端 3.3.2）

6 人熟人玩具项目。一切皆插件；Rust 内核 + Tauri 2 客户端 + headless 服务器。
产品名 `What_BBLs_eat_today`，简称 `WBET`；内部包名/插件 ID/`com.sched.client` 保持不变。

## 文档地图

| 文档 | 作用 |
|---|---|
| `课表比对系统_执行规格_V3.2.md`（仓库外） | **唯一权威**：SPEC-3.2 / DEV-GUIDE-3.2 / PLUGIN-GUIDE-3.2 |
| `docs/续作交接.md` | **新会话先读这个**：坐标、构建顺序、测试基线、踩过的坑、待办（脱敏，随仓库走） |
| `IMPLEMENTATION_REPORT.md` | 实施记录、阶段门禁、逐章自检 |
| `docs/开发改造规范.md` / `docs/插件开发规范.md` | 第 7、8 节副本，经 `GET /api/dev-guide` 公开，随包分发 |
| `docs/架构现状-3.0.0.md` | 当前代码结构实况 |
| `docs/交接记录/` | 历史交接文档（按日期存档） |
| `DELIVERY-2026-11-14/` | 2026-11-14 交付快照（含当时的规格副本，作为历史存档保留） |
| `.work/` | **本地工作区**：诊断脚本、探针、真实样本证据。不入库、不进包、不随交付；见 `.work/README.md` |

## 构建与测试

```sh
source scripts/dev-env.sh
cargo test --workspace          # Rust：core / server / client
cd frontend && npm test         # 前端：Vitest（含与 Rust 共用的比对黄金夹具）
cd frontend && npm run build    # 前端产物 -> frontend/dist
```

> ⚠️ 本机已知限制：`cargo test --workspace --all-targets` 会因 `tauri::generate_context!`
> 复制 bcmap 资源被拒（os error 5）而失败。**按包/按 test 分开跑**：
> `cargo test -p sched-core`、`cargo test -p sched-client --lib`、
> `cargo test -p sched-client --test kernel_test`。

Windows 安装包（含源码快照与 devkit）：

```sh
node scripts/devkit.mjs build         # 便携 Node/esbuild/TS/Git -> release/artifacts
node scripts/build-installer.mjs      # NSIS 安装包 -> release/artifacts/setup-3.3.2-x64.exe
```

Linux 服务器（WSL 内 musl 静态构建，glibc 无关）：

```sh
node scripts/build-server-linux.mjs   # -> release/artifacts/sched-server-3.3.2-linux-x86_64.tar.gz
```

发布封装（实际计算 SHA256SUMS）：

```sh
node scripts/release.mjs              # 只收安装包 + 服务器包 + 文档 -> release/3.3.2/
node scripts/make-release.mjs         # 另收 packages/*.schedpkg 与报告，写 BUILD_INFO.json
node scripts/make-release.mjs --verify  # 复算 SHA256SUMS.txt，逐文件比对
```

两个脚本的版本号都从 `Cargo.toml` 的 workspace 版本派生；`make-release.mjs` 还会与 `client/tauri.conf.json`、`frontend/package.json` 交叉核对，三处不一致直接退出。`BUILD_INFO.json` 里 `productVersion` 是客户端版本，`kernelVersion` 读 `core/src/version.rs`，两者本轮不同（3.3.2 / 3.2.0）。

插件/系统包：

```sh
node scripts/pack-schedpkg.mjs all    # 五个插件包 + system 包 -> release/packages/
node scripts/pack-schedpkg.mjs verify <file.schedpkg>
```

客户端构建时默认值（安装包内置服务器地址与证书指纹）：

```sh
SCHED_DEFAULT_SERVER_URL=https://<IP>:8443 \
SCHED_DEFAULT_CERT_FINGERPRINT=<sha256 hex> \
node scripts/build-installer.mjs
```

## 界面（redesign 后）

八项目录固定可见、不折叠，顺序与文案的唯一来源是 `frontend/src/content/navigation.ts`。首页（`#/home`）只作启动落地页，不占目录位：它是品牌页，没有可执行功能。

| # | 目录项 | 路由 | 说明 |
|---|---|---|---|
| 1 | 使用说明 | `#/manual` | 只读说明 |
| 2 | 课表视图 | `#/plugins/schedule-view`、`#/plugins/schedule-view/t/{term}` | 两种形态：全部参与者有作息时按真实分钟轴，任一人缺作息整页切节次轴；页内无发布、版本、形态切换 |
| 3 | 课表的导入、修改和记录 | `#/plugins/course-import` | 目标学期 → 来源（教务 / 手工 / PDF，PDF 降权标注「不推荐」）→ 核对并上传；历史记录按学期一行，本学期置顶 |
| 4 | 感想留言 | `#/plugins/discussion` | 无参数打开是索引，感想与留言分组；原课程已删除的条目仍可见并给出四项坐标 |
| 5 | 插件管理 | `#/plugins/onboarding-admin/plugins` | 唯一入口，安装包校验并入本页 |
| 6 | 登录、设置和账号管理 | `#/settings`、`#/login`、`#/plugins/schedule-view/time-config` | 未登录只显示登录与连接配置；已登录含当前账号、我的作息、证书同步、最近登录、管理员账号管理 |
| 7 | 深入了解 WBET | `#/about` | 定位、边界与数据去向 |
| 8 | History of Democracy | `#/plugins/onboarding-admin/governance` | 提案、选民、记名票、改票、重算 |

各功能的子路由：课表单学期 `#/plugins/schedule-view/t/{term}`；节次时间配置 `#/plugins/schedule-view/time-config`（点亮第 6 项）。

已退役的入口（保留路由只做重定向，不再渲染旧页）：`#/plugins/schedule-view/publish`（旧的版本与发布页）→ 导入页；`#/plugins/compare`（旧的独立比对页）→ 课表视图；`#/plugins/onboarding-admin` 与 `/admin`、`/logins` → 设置页；`#/plugins/onboarding-admin/installer` → 插件管理。多人并排比对改由课表视图直接读取已发布课表完成，`compare` 插件只保留 `compare:v1` 算法导出与上述重定向。



1. 从 QQ 群获取 `release/3.3.2/setup-3.3.2-x64.exe`，双击安装（安装目录可选）。
2. 首次启动落在品牌页（`#/home`：纸灰导航 + 墨蓝主区，只有 wordmark、副名与版画）。左侧八项目录：使用说明 / 课表视图 / 课表的导入、修改和记录 / 感想留言 / 插件管理 / 登录设置和账号管理 / 深入了解 WBET / History of Democracy。连服务器与建号走「登录、设置和账号管理」，首次使用的分步向导仍在「引导与管理」页（`#/plugins/onboarding-admin/wizard`）：服务器地址 → 登录或占坑（用户名 + 固定密码）→ 学期 → 作息（可选）→ 课表来源（教务导出/网页抓取/PDF/粘贴/手工）→ 完成。
3. 数据目录默认在安装根目录 `data/`（可写时），内含本地镜像、插件、插件私有数据、`source/{version}/` 源码快照与 `devkit/2026.11/`；删除安装目录与 `data/` 即干净卸载。
4. 开发改造：双击 `data/dev-env.cmd` 进入带便携 Node/esbuild/TS/Git 的构建环境；源码从 `data/source/3.3.2/` 出发。

## 服务器部署

1. 一键部署（把发布包与 `scripts/deploy-server.sh` 放同一目录，root/sudo 执行）：

```sh
sudo FIXED_PASSWORD='<统一固定密码>' ADMIN_USERNAME='<首个管理员>' \
     bash deploy-server.sh sched-server-3.3.2-linux-x86_64.tar.gz
```

2. 或按 `docs/部署.md` 手动放置 `sched-server`、systemd unit 与 `.env`（`.env` 不进 Git、不进包）。
2. 固定密码来源：部署 `.env` 的 `FIXED_PASSWORD`（库内只存 Argon2id 哈希）；首个管理员由 `ADMIN_USERNAME` 创建。
3. 登录即占坑：任何人在名额（6，含管理员与 disabled 账号）未满时，用新用户名 + 固定密码登录即自动建号；已有账号满员仍可登录。管理员建号仅作辅助入口，不绕过容量。无注册端点、无邀请码。
4. 首启动日志打印 TLS 证书 SHA-256 指纹；把指纹带外交给客户端打包者，用上面的构建变量内置。
5. 服务器地址：`https://<公网IP>:8443`；开发改造规范与插件开发规范：`GET /api/dev-guide`（免认证）。

## 分发

- 系统包与插件包均为 `.schedpkg`（ZIP），经 QQ 群手动分发；服务器不托管安装包与源码。
- 接收方用 `SHA256SUMS.txt` 校验传输完整性；系统包需先在服务器创建提案并完成记名投票，通过后手动安装。
- 安装界面展示作者、版本、`devGuideVersion` 与信任声明（无沙箱，按作者用户名信任）。

## 已知限制（阶段五收尾）

- 安装包默认布局为「程序与 `data/` 同根」，尚未把程序文件放入 `{root}/app/` 子目录（§9.2 字面布局待自定义 NSIS 模板）。
- 比对首帧、500 条留言渲染、50 页 PDF 三项端到端性能待低端机补测（§9.6）。
