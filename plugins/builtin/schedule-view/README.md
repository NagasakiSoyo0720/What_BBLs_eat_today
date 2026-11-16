# schedule-view（课表视图）

内核内置插件，`pluginId: schedule-view`，版本 `0.1.0`。在课表比对系统中提供节次时间配置与按真实时长比例的周课表：单人或多人并排、按学期/周次查看已发布课表。写课表统一走「课表的导入、修改和记录」插件，本插件的草稿编辑与发布页已退役。

- 运行形态：**runtime: webview only**（纯前端插件，无 Python / Node / 原生二进制品等额外运行时；`runtimeDependencies` 为空）。
- 引导规范：`devGuideVersion: DEV-GUIDE-3.2`，`pluginGuideVersion: PLUGIN-GUIDE-3.2`。
- 内核范围：`3.2.0` – `3.x`。

## V3.2 架构（ADR-17）

- 唯一数据链路：`Host unknown → ui/decoder.ts（严格解码，非法数据明确失败） → DomainData → ui/presentation/{select,geometry,state}.ts（选人/轴/布局/偏好，纯函数） → ui/presentation/view.ts（纯字符串渲染） → ui/dom.ts 挂载`。
- 呈现层只吃呈现模型与 actionId，不读业务实体、不直调 Host、不拼 URL；`data-sv-*` 与 ARIA 文案唯一来源是 `fixtures/ui-contract/`。
- 路由回调交还页面 Promise；页面持有 `AbortSignal + revision + dispose`，`sync.onSync` 返回 `Promise<Unsubscribe>` 并在 dispose 调用。
- 视觉只消费三层 token（component 层 `--sv-*`）；mobile 断点族唯一来源是 `ui/styles.ts` 的 `BP_MOBILE_PX=768`。
- **迁移期例外**：`ui/data.ts` 的旧归一化现仅服务 `ui/time-config-page.ts`；新增代码不得使用。

## 安装

插件以 `.schedpkg`（ZIP）分发，包内需包含本 README、`LICENSE`、`manifest.json`、`docs/开发改造规范.md`、`docs/插件开发规范.md` 与 `src/`。通过客户端的包安装器导入并确认信任后安装。`manifest.json` 的 `sha256` 覆盖除 manifest 外的全部内容，由阶段五打包脚本计算并回填；仓库内开发态保留空串，未回填前安装器会以 SHA-256 不匹配拒绝安装。

## 用途与页面

| 路由 | 导航 | 能力 |
|---|---|---|
| `#/plugins/schedule-view` | 课表视图 | 周表两种形态：所选参与者都有作息时按真实分钟轴（比例布局、重叠错列、冲突标记）；任一人缺作息整页切节次轴。1 人也可显示，最多 6 人并排，取消中间的人后序号前移；未发布者置灰并给出原因。页内无发布、版本、修改、形态切换、缩放。窄于 768px 仍是 7 天周表，无横向滚动 |
| `#/plugins/schedule-view/t/{term}` | — | 同一页面，指定学期进入（深链） |
| `#/plugins/schedule-view/time-config` | —（点亮「登录、设置和账号管理」） | 新建/编辑用户命名的配置；周一至周日各 0–30 节；每节可设星期、节号、显示名、HH:mm 起止；允许不同时长；无课间占位；复制到周一至周五/全周；默认模板需显式确认 |

旧路由 `#/plugins/schedule-view/publish`（版本与发布页）已退役，只做重定向到 `#/plugins/course-import`。草稿编辑、影响预览、历史版本与回滚随该页一并下线；写课表走导入插件。

## 扩展点

### 路由与导航

`src/index.ts` 调用 `ctx.registerRoute` 注册课表页、深链 `t/{term}` 与节次配置页，并注册一条指向退役发布页的重定向；`ctx.registerNav` 注册「课表视图」导航。所有路径均在 `#/plugins/schedule-view/...` 下。

### 算法提供器（ADR-MAIN-37）

本插件提供两个前端算法，供 `course-import` 等插件经 `algorithms.invoke` 调用。输入契约与 `course-import` 的 `PublishInput` 一致（字段同时接受 snake_case 与 camelCase），因此调用方无需为本插件做特殊分支：

```ts
{
  schedule_id: string | null,       // 目标课表（草稿）；null 表示新建
  base_version: number | null,      // 乐观锁基线版本
  owner_id?: string,                // 缺省时取当前登录用户
  term_name?: string,               // 新建课表时使用
  time_config_id?: string,
  schedule?: { time_config_id?: string },
  src_rows?: unknown[],             // 解析结果（宽松接受）
  entries: Array<{                  // 必须带周次/日期信息
    course_name: string,
    teacher?: string,
    location?: string,
    weekday?: number,
    start_time?: string,
    end_time?: string,
    weeks?: number[],
  }>,
}
```

- `schedule-view:impact:v1`：**直接**返回纯核 `analyzeImpactPreview` 的结果 `{unchanged, sourceChanged, detached, ambiguousMappings}`，不写库、不依赖宿主。
- `schedule-view:publish:v1`：返回 `{ok, status?, body?, error?, blocked?, blockers?, impact?}`。成功为 `{ok: true, status, body}`；歧义阻断为 `{ok: false, blocked: true, blockers, impact}` 且**零写入**；失败不吞错（`ok: false` 附带状态码与服务器 `error/details`）。

实现分层：纯核在 `src/core/algorithms.ts`（名称常量、输入归一化、`runImpactAlgorithm`、`shapeImpactReport`、`emptyImpactReport`）与 `src/core/publish.ts`（外部条目到逻辑身份的映射、条目同步请求序列、发布响应整形）；宿主相关部分在 `src/ui/algorithm-provider.ts`（`loadSnapshot` 取数、`runImpactAlgorithm(input, host)`、`runPublishAlgorithm(input, host)` 与 `registerScheduleAlgorithms(register, host)`）。`src/index.ts` 在 `register(ctx)` 时调用 `registerScheduleAlgorithms`，把 `ctx.host` 绑定进去。

发布流程（`schedule-view:publish:v1`）：

1. `schedule_id` 非空：读取草稿与其基线（当前已发布版本），对草稿条目做影响分析。存在歧义即阻断，不写任何条目。
2. 断言草稿条目与输入条目：以一对一互选 + 贪心匹配把外部条目映射到既有 `logical_entry_id`；`PATCH` 变更、`POST` 新增（新逻辑身份）、`DELETE` 删除（保留历史身份，不删除历史）。
3. `POST /schedules/{id}/publish`，请求体 `{expectedBaseVersion}`，取值优先 `base_version`，缺省用基线版本号。
4. `schedule_id` 为 null：以基线已发布课表的版本号作为 `expectedBaseVersion`，`POST /schedules` 带条目创建课表，再对返回的 `id` 发布。

夹具 `fixtures/impact-v1.json` 与 `fixtures/publish-v1.json` 既是契约文档也是可执行用例：`src/ui/algorithm-provider.test.ts` 用假宿主回放夹具快照，逐条断言写入序列（PATCH 大学物理（改编）、PATCH 周三移动、POST 新增、DELETE、POST publish `{expectedBaseVersion:3}`）与返回结构。

注册通道：`frontend/src/registry` 已导出 `registerAlgorithm`，`src/index.ts` 仍以按需探测方式调用（存在才注册，缺失则跳过注册，UI 不受影响）。回滚受限说明见下文“降级行为”。

### 纯函数核

`src/core/` 为无 IO / 无 DOM / 无当前时间与随机源的纯函数层，覆盖时间与时长解析、校验、默认模板、查询排序、比例布局、影响分析与发布请求组装。`src/ui/` 仅做取数、调用纯函数与渲染。

## 主机 API 依赖

manifest 声明三个硬依赖（缺失时安装器拒绝安装）：

| API | 用途 |
|---|---|
| `data.query` | `host.sessionCurrent()` 取当前用户；`host.dataQuery` 读取 `users`、`schedules`、`schedule_entries`、`schedule_entry_weeks`、`time_configs`、`time_slots`、`reflections`、`schedule_messages` |
| `data.write` | 一切写操作经 `host.dataWrite(method, path, body)`，自动附幂等键 |
| `algorithms.invoke` | 提供 `schedule-view:impact:v1` 与 `schedule-view:publish:v1` 给其他插件；本插件自身 UI 直接使用本地纯函数，不依赖该通道 |

写入端点（均带 `/api/v1` 前缀）：

- `POST /schedules` 新建课表（可带条目）；`PATCH /schedules/{id}` 空体由已发布版本创建/复用草稿。
- `POST|PATCH|DELETE /schedules/{id}/entries[/{logical_entry_id}]`：新增/修改/删除课程，修改与删除均使用跨版本稳定的 `logical_entry_id`。
- `POST /schedules/{id}/publish`，请求体 `{expectedBaseVersion}`。
- `POST /time-configs`；`PUT /time-configs/{id}` 每次修改均由服务器克隆为新配置版本。

## 降级行为

- `data.query` / `data.write` 缺失：manifest 安装校验直接拒绝，不进入运行态。
- 未登录：页面使用 `ctx.states.renderEmpty` 展示“尚未登录”，提供“去登录”跳转。
- 读取失败：使用 `ctx.states.renderError` 展示原因与“重试”，不清空为空白页。
- 无可见数据：区分“加载中”“无数据（该学期无已发布课表）”“筛选无结果”“无权限（草稿仅本人可见）”。
- 前端算法分发缺失（`registerAlgorithm` 不存在）：`src/index.ts` 跳过算法注册，插件页面本身仍可用。
- 算法执行异常或写入失败：`schedule-view:publish:v1` 返回 `{ok: false, status, body, error}`，不吞错、不重试、不静默覆盖；影响分析与发布均为结构化结果，不抛出。
- 时间配置 PUT 后服务器返回克隆配置：UI 明确提示“已复制为新版本”，不假设原配置被原地修改。
- 发布 409：重新拉取最新基线、展示基线与草稿条目差异、提示确认后重放，不自动重试、不静默覆盖。
- 存在歧义映射：影响预览将发布按钮置为阻断态并列出原因，不发送发布请求（服务器仍会二次分析）。
- 回滚限制：服务器暂无保留逻辑身份的专用回滚端点。回滚以历史版本内容 `POST /schedules` 创建新草稿并重新发布，历史版本保留，但新条目会获得新的逻辑身份，与原版本的感想/留言关联不自动延续。UI 在操作前明确提示该限制。

## 视觉与交互约定

- 仅使用内核设计 token，样式封装在 Shadow Root 内；无全局 CSS。
- 空/加载/失败/无权限四态统一走 `ctx.states`。
- 数字（时间、周次、版本号、计数）使用 `.tnum`；不使用 emoji、渐变或装饰性插画。
- 周视图顶部 `(开始分钟 − 视口起点) × 每分钟像素`，高度 `时长 × 每分钟像素`；每分钟像素默认 0.8–1.2，仅纵向缩放，不压扁课程；课间空白按比例保留；短课保持真实比例并另扩点击命中区；重叠课程错列并同时显示图标与“冲突”文字。
- 窄窗（767 宽实测）仍是 7 天周表，靠人带压缩与浮层读信息：人带窄于 48px 时不显示文字，悬停与键盘焦点可读浮层；不需要横向滚动。

## 测试与类型检查

测试分两层：`src/core/*.test.ts` 为纯核心单测（不启动宿主）；`src/ui/algorithm-provider.test.ts` 用假宿主（记录 `dataWrite` 调用）回放 `fixtures/` 快照，验证两个算法提供器的契约与写入序列，不访问真实 Tauri 宿主。前端 Vitest 配置已包含 `../plugins/builtin/*/src/**/*.test.ts`。

```bash
# 在仓库 frontend/ 目录运行（Vitest 3.2.7）
npx vitest run

# 仅本插件类型检查（TypeScript 5.9.3）
npx tsc -p ../plugins/builtin/schedule-view/tsconfig.json --noEmit
```

构建此插件所用 devkit：TypeScript `5.9.3`、Vitest `3.2.7`、esbuild `0.25.12`（打包脚本在阶段五使用）。

## 变更说明

- `0.1.0`：首个版本。节次时间配置编辑器（0–30 节/天、复制、默认模板确认、PUT 克隆提示）、比例周视图与窄屏形态、条件查询与稳定排序、草稿条目增删改（逻辑身份）、发布影响七行矩阵、409 差异确认与重放、历史版本及回滚草稿；提供 `schedule-view:impact:v1` 与 `schedule-view:publish:v1` 两个算法，输入兼容 `course-import` 的发布输入，发布时同步草稿条目（PATCH/POST/DELETE）并带 `expectedBaseVersion`。

## 许可

MIT，见 `LICENSE`。
