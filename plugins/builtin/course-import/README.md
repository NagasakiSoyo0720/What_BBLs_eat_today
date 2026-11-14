# 课表导入（course-import）

内置插件，`pluginId = course-import`（前身 `pdf-import` 1.0.0）。在本机把教务系统导出的课表
解析为结构化课程草稿，经字段映射、质量检查、人工校正与显式确认后，交由课表视图
（schedule-view）的发布算法落库。原始文件字节不出本机，确认之前不改变任何已发布课表。

**四条来源**（产物统一为 `FieldRow[]`，之后共用同一套流程）：

| 来源 | 读取方式 | 模块 |
|---|---|---|
| PDF | vendored pdfjs 文本层 + 坐标网格重建 | `core/layout.ts` |
| Excel `.xlsx` | 自读 ZIP + OOXML（含合并单元格铺满） | `core/xlsx.ts` + `shell/tableFiles.ts` |
| CSV / TSV / TXT | 分隔符嗅探 + 引号转义 | `core/grid.ts` |
| HTML 表格 | 标签扫描（colspan/rowspan） | `core/htmlTable.ts` |
| 粘贴 | 教务整表复制 / JSON / Markdown 表 / 一行一门课 | `core/paste.ts` + `core/edu.ts` |

- 路由：`#/plugins/course-import`
- 导航项：`导入`
- 入口：`src/index.ts`
- 运行环境：**runtime: webview only**（`runtimeDependencies: []`，无 webview 之外运行时）

## 一、七步管线

| 步骤 | 行为 | 失败/边界表现 |
|---|---|---|
| 1 选源与校验 | PDF：扩展名/MIME/`%PDF`/≤20MB/≤50 页/未加密；表格类：扩展名 + ZIP 目录/表格结构 | 逐条列出问题（错误三要素：什么/为什么/怎么办）；可换文件或转手工录入 |
| 2 提取文本层 | 用 vendored pdfjs 在 webview 内存中读取每页文本项 | 无文本层（扫描件）→ 明确提示「转手工录入」，绝不生成空课表或伪造课程；损坏/加密/超页数分别给出专属提示 |
| 3 规范化 | CRLF/NFKC/零宽字符/全角空格/重复空格归一，保留 `raw_text` | 仅记录移除的空行数，不丢原始文本 |
| 4 字段映射 | 星期、节次、课程、教师、地点、周次；节次经绑定的作息时间配置解析为真实起止时间 | 解析不出的行全部进入「未映射行」清单并附原因，可一键转手工新增 |
| 5 质量检查 | 未知星期/节次、缺失周次、周次越界、缺课程名、节次重叠、低置信度字段、未映射行 | 全部逐条展示；错误阻断确认，警告需显式勾选确认 |
| 6 草稿 | 表格内编辑/新增/删除；低置信度字段带「低置信度」图标与文字；完全重复条目阻断确认并可一键去重；个人冲突仅告警，须显式确认后才保留并标记「冲突」 | 删除/编辑即时重算质量；不写任何共享数据 |
| 7 确认与发布 | 勾选「已逐条校正」→ 调 `schedule-view:impact:v1` 预览影响 → 调 `schedule-view:publish:v1` 发布（携带 `base_version`，与课表视图同一版本/影响机制） | 仅在算法返回显式成功信号时判定成功；失败显示错误三要素，不伪造成功；算法缺失则降级为手工录入 |

## 二、扩展点（manifest `provides`）

- `routes`：`#/plugins/course-import`（含子路径）
- `navItems`：`导入`
- `importers`：`application/pdf`、`…spreadsheetml.sheet`、`text/csv`、`text/tab-separated-values`、`text/html`
- `algorithms`：空。本插件只消费课表视图算法，不提供算法，故无算法输入输出夹具（§8.7.2 不适用）。
  发布/影响契约的样例见下文「五、发布契约」。

## 三、主机 API 依赖

| 能力 | 用途 | 缺失时 |
|---|---|---|
| `data.query` | 读 `time_configs`、`time_slots`（真实时间映射）、`schedules`（status=draft，绑定已有草稿与 `base_version`） | 显式提示不可用；仍可解析与校正，但节次无法映射真实时间，发布时须手填学期信息；不崩溃 |
| `data.write` | 在 manifest 中声明（阶段四契约要求）；**当前实现零调用**——一切写入只经课表视图发布算法，确保「确认前不改变已发布课表」 | 不涉及（未使用） |
| `algorithms.invoke` | `schedule-view:impact:v1`、`schedule-view:publish:v1` | 显式降级提示，发布按钮阻断并说明「按草稿在课表视图手工录入」；探测失败不抛异常 |

`session.current` 用于取当前用户；会话为空时渲染 `renderForbidden` 四态，不渲染表单。

## 四、降级行为（§8.3）

1. `algorithms.invoke` 缺失：页面顶部与第 7 步均显示危险提示；影响预览不可用；确认按钮禁用并列出阻断原因；草稿完整保留供手工录入。
2. `data.query` 缺失或读取失败：顶部提示；时间配置选择器为空态并给出「先在课表视图创建」的入口说明；仍允许 PDF 解析、校正与手工录入。
3. 无文本层：错误态直接给出「转手工录入」动作与原因，绝不把空结果当成功。
4. 发布/影响算法抛错：`AlgorithmOutcome.unavailable` 标记为真时切换为降级文案；其余失败按错误三要素显示并可重试。
5. 响应不可解释（缺显式成功信号）：一律视为未发布，并提示转手工录入，避免「假成功」。

## 五、发布契约（与 schedule-view 对接）

调用方式（壳 `src/shell/publisher.ts`）：`host.algorithmsInvoke(name, input)`，`name` 为
`schedule-view:impact:v1` / `schedule-view:publish:v1`。

输入形状（`core/publish.ts#buildPublishInput`）：

```json
{
  "source": "course-import",
  "schedule_id": "已有草稿 ID 或 null",
  "base_version": 3,
  "schedule": {
    "owner_id": "u1",
    "term_name": "2026 春",
    "term_start_date": "2026-02-23",
    "term_end_date": "2026-06-28",
    "total_weeks": 16,
    "time_config_id": "tc1"
  },
  "entries": [
    {
      "weekday": 1,
      "start_slot_no": 1,
      "end_slot_no": 2,
      "course_name": "高等数学",
      "teacher": "张老师",
      "location": "教A101",
      "confidence": 0.85,
      "weeks": [1, 2, 3, 4],
      "conflict": false
    }
  ]
}
```

响应解释对未知实现保持宽容，但只有以下显式信号才算发布成功：`ok: true`、
`status: "published"`、或 HTTP 状态 2xx（顶层或嵌套 `body`）。`ambiguousMappings`（驼峰或下划线、
数组或数字）大于 0 时阻断并展示歧义条目。影响预览接受 `unchanged / sourceChanged / detached /
ambiguousMappings` 及等价的 snake_case 字段。

> 集成风险：本 worktree 内没有 spec §6.3/§6.6 原文，也没有 schedule-view 的实现（目录为空）。
> 上述输入形状与本插件的解释逻辑由本插件定义并测试；主 Agent 集成时须与课表视图实现对齐，
> 如有差异只改 `core/publish.ts` 的构造/解释，不改管线其余部分。

## 六、集成点（主 Agent 必做）

1. **注册插件**：在 `frontend/src/main.ts` 的 boot 之前加入
   `import "../../../plugins/builtin/course-import/src/index";`
   （路径相对 `frontend/src/main.ts`；插件自注册路由与导航。）
2. **vendored pdfjs 产物**：`frontend/vendor/pdfjs/` 由 `build.mjs` 整体拷到 `frontend/dist/vendor/pdfjs/`。
   壳以运行时相对 URL `/vendor/pdfjs/pdf.min.mjs` 动态 `import()`，worker 为 `/vendor/pdfjs/pdf.worker.min.mjs`；
   `cmaps/` 下的 `.bcmap` 也必须随包分发，否则中文 PDF（Type0 + UniGB-UCS2-H 等预定义 CMap）解不出文本层。
   esbuild 无法静态分析该动态导入，不会把 pdfjs 打进插件包。
   若 Tauri/开发服务器静态目录不同，仅需调整 `src/shell/extract.ts` 的 `PDFJS_VENDOR_BASE`。
3. **确认打包/加载顺序**：`dist/vendor/pdfjs` 必须随应用分发，否则第 2 步报 `PDFJS_LOAD_FAILED`
   （属明确失败，可转手工录入，不会伪造课程）。
4. 其余无需改动 `frontend/src/**`；本插件不注册全局 CSS、不触碰其他插件 DOM。

## 七、测试

纯 core（`src/core/*.ts`）不依赖宿主、DOM 与 pdfjs，全部为确定性纯函数：

```bash
cd frontend
npx vitest run                     # 全量：本插件 89 个用例 + 前端既有用例
npx tsc -p ../plugins/builtin/course-import --noEmit   # 插件类型检查（strict）
```

用例分布：`validate.test.ts` 21、`fields.test.ts` 25、`quality.test.ts` 17、`draft.test.ts` 8、
`publish.test.ts` 18。核心纯度自检（应无输出）：

```bash
grep -rnE "document|window\.|fetch\(|localStorage|Date\.now|Math\.random|algorithmsInvoke" \
  plugins/builtin/course-import/src/core --include=*.ts | grep -v "\.test\.ts"
```

## 八、环境与依赖声明

- `runtime: webview only`；`runtimeDependencies: []`。不要求用户安装 Python/Node 或修改全局环境。
- vendored：**pdfjs-dist 6.5.438**（官方 npm registry 获取），取
  `build/pdf.min.mjs`（474,284 字节）、`build/pdf.worker.min.mjs`（1,271,915 字节）与
  `cmaps/`（169 个 `.bcmap`，约 1.11 MB；中文预定义 CMap 必需），
  许可证 Apache-2.0，全文见 `frontend/vendor/pdfjs/LICENSE`。
  安装时用 `npm install --no-save pdfjs-dist` 取产物、`npm uninstall --no-save pdfjs-dist` 清理，
  `frontend/package.json` 未新增依赖。
- 构建/测试工具链（devkit 基线，frontend 3.0.0）：esbuild 0.25.12、TypeScript 5.9.3、Vitest 3.2.7。
  插件自带 `tsconfig.json`（strict、`noEmit`），不依赖前端 tsconfig。

## 九、隐私与诚实性边界

- PDF 字节只在 webview 内存中读取；不调用任何主机 API、不发网络请求、不写日志、不落盘。
- 只有校正并确认后的结构化课程项，才经 `schedule-view:publish:v1` 进入写路径。
- 解析失败、无文本层、无课程行（`NO_ENTRIES`）均不允许确认发布；未映射行始终可见。
- 完全重复条目阻断确认（提供去重）；个人时间冲突需显式确认并标记冲突后才保留。

## 十、交付状态

- `manifest.json` 的 `sha256` 暂为空字符串，阶段五打包时由打包器按「除 manifest 外全部内容」计算。
- 无算法提供器，故无算法夹具；`importers` 仅声明 PDF。
- 已知未尽：与 schedule-view 的算法契约需主 Agent 对齐（见第五节）；`dist/vendor/pdfjs` 拷贝属集成步骤。
