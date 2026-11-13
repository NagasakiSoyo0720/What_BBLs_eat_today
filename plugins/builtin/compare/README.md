# 课表比对（compare）插件

内置插件 `pluginId: compare`（author: system）。2~6 名参与者按各自时间配置换算真实钟点后
并排比对：两两冲突、共同忙碌、共同空闲与共享时间轴。全部计算在客户端本机完成，
服务器只存结构化数据（§6.4）。

## 用途

- 选 2~6 名用户，指定学期、教学周、星期范围、比较窗口与共同空闲最短时长；
- 桌面：统一时间标尺 + 每人一列并排，课程块按真实时间比例显示时长；
- 冲突：红框 + 冲突图标 + 「冲突：某某」文字与涉及人员；
- 共同忙碌 / 部分忙碌（「2/3 人忙碌」）/ 共同空闲（图文 + 时长）都有非颜色载体；
- 无已发布课表的参与者单独成列，标「无数据」+ 问号，**不参与计算、绝不当作空闲**；
- 窄容器：参与者切换（标签页）+ 共同空闲清单；
- 参与者或任一条件变化立即重算：先清空旧结果进入骨架加载态，代际 token 不一致的
  旧计算直接丢弃，旧结果不会冒充新结果。

算法口径（compare:v1）：

- 半开区间 `[start, end)`，分钟整数；08:45 结束与 08:45 开始首尾相接不算冲突；
- 正时长交集 `max(a.start, b.start) < min(a.end, b.end)`；
- 每人每周课程先按开始排序再合并重叠与首尾相接，合并保留 `source_entry_ids`；
- 展示保留原始课程项（不显示合并后的块）；
- 各用户按自己的时间配置换算真实分钟，禁止按「第几节」编号比较；
- 有课表但当天无课 = 忙碌为空 = 真实空闲。

## 目录

```text
manifest.json           # §8.6 字段；sha256 留空，阶段五打包时计算
README.md / LICENSE
src/index.ts            # effect shell：取数 → 调 core → 渲染（无业务规则）
src/algorithms.ts       # 模块级算法表 registerCompareAlgorithms()
src/core/intervals.ts   # 钟点换算、区间合并/裁剪/交集/补集
src/core/compare.ts     # 五函数 + compare() 流水线
src/core/assemble.ts    # 镜像行 → 参与者（无课表判定、按周展开、按日裁剪）
src/core/viewmodel.ts   # 列布局、段分类与文字标签、默认窗口
src/core/*.test.ts      # pure core 单测（node 环境，不依赖宿主）
tsconfig.json           # 插件类型检查配置
types/node-fs.d.ts      # 仅供测试读夹具的最小 node:fs 声明
```

## 扩展点

- **算法提供器（ADR-MAIN-37）**：`src/algorithms.ts` 导出模块级算法表
  `compareAlgorithmTable` 与 `registerCompareAlgorithms()`；`src/index.ts` 原样再导出。
  主 Agent 的集成任务（阶段四任务 7）在宿主注册表接入：

  ```ts
  import { registerCompareAlgorithms } from "../plugins/builtin/compare/src";
  for (const [name, fn] of Object.entries(registerCompareAlgorithms())) {
    // 注册到 host 算法分发（algorithms.invoke 的本地实现）
  }
  ```

  其他插件只经 `algorithms.invoke("compare:v1", input)` 调用，禁止直接 import 本插件。
- **契约（§8.7 第 2 条）**：输入 = `fixtures/compare/*.json` 的 `input`，
  输出 = `expected` 同构。五个黄金夹具同时驱动 Rust 与 TS，两侧逐字段一致。
- 新增展示形态（例如按天折叠）：只改 `viewmodel.ts` + shell，五函数不变。

## 主机 API 依赖与降级（§8.3）

| 能力 | 类型 | 用途 | 缺失时 |
|---|---|---|---|
| `data.query` | 硬依赖（manifest `requiresHostApi`） | 读 users / schedules / time_slots / schedule_entries / schedule_entry_weeks | 安装期拒绝；运行期 `host.has` 探测失败 → 错误三要素（「无法读取课表数据」），不崩溃 |
| `session.current` | 非硬依赖 | 默认学期/默认参与者优先当前用户 | 探测失败静默降级：默认学期取已发布课表的第一个学期 |
| `algorithms.invoke` | 非硬依赖 | 本插件 UI 不调用（本地计算）；算法表供宿主分发 | 与本插件无关；其他插件调用缺失时按 §8.3 自行降级 |
| `sync.onSync` | 未使用 | — | 不订阅；数据变化后改任一条件或重进页面即重算（是否订阅自动刷新待主 Agent 决定） |

读取失败不会把「查不到」当空闲：无匹配已发布课表即 `has_published_schedule:false`（无数据）。

## 测试与类型检查

```bash
cd frontend
npx vitest run                                        # 全部插件 pure core 单测（node 环境）
npx tsc -p ../plugins/builtin/compare/tsconfig.json   # 插件类型检查（含测试）
```

覆盖：五个黄金夹具逐字段一致；阈值 0/60；空输入；单人；08:45 首尾相接；
异构时间配置；重叠合并与来源回溯；无数据 vs 当天无课；查看窗口外课程计数；
默认窗口；窄窗口模型；ViewModel 文字标签。

## 依赖环境声明（§8.7 第 5 条）

- **runtime: webview only**。无 Python/Node 等外部运行时，`runtimeDependencies: []`；
- 构建：esbuild 0.25.12（随前端 devkit），TypeScript 5.9.3（devkits 声明 ^5.6），
  Vitest 3.2.7；插件以 TS 源码随前端 bundle 打包，无独立安装步骤；
- 包格式：`.schedpkg`（ZIP），manifest `sha256` 由阶段五打包工具按「除 manifest 外
  全部内容」计算后回填；
- 样式只消费内核 `frontend/src/tokens.css` 的 token（身份色六对 `--person-N-fg/bg`、
  状态三件套），不定义全局 CSS、不自造色板与字号阶梯。

## 安装

经包安装器安装（§7.4）：校验 manifest 与内容 SHA-256 → 展示作者与信任声明 → 确认。
更新需安装新版本，不自动升级；卸载先禁用再清理。

## 变更说明

- 1.0.0：首个版本。五函数（toMinuteIntervals/mergeIntervals/findPairwiseConflicts/
  findCommonBusy/findCommonFree + buildTimelineSegments）、并排时间轴、共同空闲清单、
  compare:v1 算法提供器、五个黄金夹具回归。
