# 感想与留言（discussion）

SPEC-3.0 §6.5 / §11.8 的内置插件：按「一次课程发生实例」组织感想与留言，
感想区与留言区分离，不使用混合时间流。

- pluginId：`discussion`
- 入口：`src/index.ts`（经 `registerPlugin` 自注册；路由 `#/plugins/discussion` 及子路径）
- 运行时：**runtime: webview only**（无 Python/Node 等外部运行时；`runtimeDependencies: []`）
- 构建 devkit：`DEV-GUIDE-3.0` / `PLUGIN-GUIDE-3.0`（TypeScript 5.6、Vitest 3，随前端 devDependencies 提供）

## 用途

- **感想区**：课表所有者对某次课程发生实例（`logical_entry_id` + `entry_date`）的
  唯一未删除感想。正文 1~2000 字纯文本、保留换行；显示更新时间、来源状态
  （ACTIVE / SOURCE_CHANGED / DETACHED）与创建时条目快照对比。
  重复提交即更新；软删除后可重建。
- **留言区**：普通根留言、对感想的回复、以及后续回复按线程展示。
  感想回复以根卡片「回复 X 的感想」引用摘要（含快照摘要）；感想删除后保留
  「原感想已删除」快照，禁止新的直接回复，已有回复仍可继续回复。
- **层级**：逻辑层级无限；视觉最多缩进 3 层，更深层按时间顺序扁平显示
  「回复 @某用户」（`visual_depth` / `flattened` 由 pure core 产出）。
- **排序与分页**：根线程按最新活动倒序；线程内按 `(created_at, id)` 正序；
  分页以根线程为单位。
- **删除**：留言软删除后正文位显示「该留言已删除」，子回复仍可查看与回复。
- **时间**：服务器存 UTC，界面按用户时区格式化（缺省 `Asia/Shanghai`）。
- **安全**：正文一律经 `textContent` 渲染，禁 `innerHTML` 等 HTML 注入 sink，
  纯文本不解析 HTML。

## 路由约定（§6.6 经 URL 解耦）

```
#/plugins/discussion/s/{scheduleId}/e/{logicalEntryId}/d/{entryDate}
```

- 兼容短式 `#/plugins/discussion/{scheduleId}/{logicalEntryId}/{entryDate}`。
- 未带齐参数时页面显示空态并提供「去课表视图」入口；`entryDate` 必须是
  真实 `YYYY-MM-DD`。
- 链接生成/解析在 `src/core/route.ts`（纯函数），课表视图只需产出该 URL，
  无需与本插件共享运行时状态。

## 扩展点

- 本插件不提供算法（`provides.algorithms: []`），因此 §8.7 第 2 项的
  「算法提供器输入输出夹具」**不适用**；没有 importer，也没有导出给其他插件的
  调用契约。
- 若后续内核开放「感想重新关联」写接口，UI 已有状态徽章与快照对比位，
  只需在 `src/ui/discussion.ts` 的「重新关联」入口接入 `dataWrite`，并把规则
  下沉到 `src/core/*`。
- 若需增加消息编辑，需服务器新增端点；当前服务器不提供编辑，故 UI 不展示。

## 集成说明

本插件模块在加载时经 `registerPlugin` 自注册。前端入口（`frontend/src/main.ts`）
目前只遍历注册表、不主动 import 任何内置插件；把下列 import 加入集成单元即可挂载：

```ts
import "../../plugins/builtin/discussion/src/index";
```

插件自身不修改 `frontend/src/**`（单元边界），路由/导航的接线在集成阶段完成。
导航项为「感想留言」，空态提供「去课表视图」入口。

## 主机 API 依赖与降级行为

硬依赖（manifest `requiresHostApi`，缺任一则安装时拒绝）：

| 能力 | 用途 | 缺失时表现 |
|---|---|---|
| `data.query` | 读取本地镜像中的 schedules / schedule_entries / reflections / schedule_messages / users | 打开页面时探测，缺失则显示错误三要素，不崩溃 |
| `data.write` | 感想 upsert/删除、留言发布/回复/删除 | 同上；写入前按钮可用性由权限矩阵决定 |
| `session.current` | 判定查看者、所有者/管理员身份与按钮可见性 | 同上 |

- 非硬依赖：无（本插件不调用 `algorithms.invoke`、`ui.dialog` 等）。
- 能力探测：`host.has(group)`；任何探测异常按「缺失」处理（§8.3 禁止崩溃）。
- 重新关联（retarget）：服务器已支持在同一感想端点上携带
  `retarget_from_id`（`PUT /api/v1/schedules/{sid}/entries/{lid}/reflection?date=`，
  ADR-MAIN-40）：仅所有者可用，目标日期复用 `validateReflectionTarget` 校验，
  保留 `source_entry_revision_id`、`schedule_id_at_creation` 与 `entry_snapshot`。
  本版本 UI 尚未接入目标课程实例选择流程：SOURCE_CHANGED / DETACHED 时展示
  状态与快照对比，「重新关联」按钮明确说明界面入口尚未接入，绝不自动转移感想。
- 409 并发冲突：显示「提交冲突」三要素，提供「重新载入后再提交」；
  401 引导重新登录；403 显示只读/治理说明；400 展示服务器字段校验信息。

## 数据访问

- 读：`host.dataQuery(entity, filter)`，只读本地镜像，按
  `logical_entry_id` + `entry_date`（及 `schedule_id`）过滤。
- 写：`host.dataWrite(method, path, body)`，在线直连服务器并自动附幂等键：
  - `PUT /api/v1/schedules/{sid}/entries/{lid}/reflection?date=`
  - `DELETE` 同上
  - `POST /api/v1/schedules/{sid}/entries/{lid}/messages?date=`
    （`target_type` = `entry` 普通根留言 / `reflection` 直接回复感想）
  - `POST /api/v1/messages/{id}/replies`
  - `DELETE /api/v1/messages/{id}`
- 读路径不使用服务器分页端点；根线程分页在前端按已同步镜像切片（每页 20 个根线程）。

## 代码结构（§8.1 分层）

```
src/core/           pure core（无 DOM/宿主/网络/时钟/随机源）
  types.ts          服务器行类型
  route.ts          URL 约定解析/生成
  time.ts           时区格式化（时区参数注入）
  reflection.ts     草稿校验、状态徽章、快照对比、唯一感想选取
  permission.ts     权限矩阵 → 按钮可见性
  thread.ts         线程树、视觉 3 层封顶/扁平标签、排序、根线程分页
  viewmodel.ts      双板块视图模型组装
  errors.ts         写失败分类 → 错误三要素
  api.ts            写路径构造
  *.test.ts         纯函数单测
src/ui/
  discussion.ts     effect shell：取数 → 调 pure core → 渲染（Shadow Root、设计 token）
src/index.ts        路由与导航注册
```

自检：`src/core/safety.test.ts` 静态扫描 core 不含 `document`/`window`/`fetch`/
`Date.now`/`Math.random` 等，壳不含 `innerHTML`/`insertAdjacentHTML`/`eval` 等 sink。

## 测试

```sh
cd frontend
npx vitest run
```

覆盖：权限矩阵逐格（所有者/非所有者/管理员 × 感想存在/删除 × 自己/他人）、
4 层以上扁平「回复 @某用户」与视觉封顶、根线程/线程内排序、软删除占位、
「原感想已删除」快照、时区格式化（含跨日与夏令时）、URL 约定、草稿长度边界、
409/401/403/400/5xx 分类、XSS sink 扫描。

类型检查（插件不在前端 tsconfig 的 include 内，需显式）：

```sh
cd frontend
npx tsc --noEmit --strict --target ES2022 --module ESNext --moduleResolution bundler \
  --lib ES2022,DOM,DOM.Iterable --skipLibCheck \
  ../plugins/builtin/discussion/src/index.ts src/css.d.ts
```
