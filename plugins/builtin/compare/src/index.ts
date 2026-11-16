// 课表比对插件（redesign 后的最小 effect shell）。
//
// 本文件只做两件事：
// 1. 导出 compare:v1 算法表，供内核在启动时注册（frontend/src/main.ts 调 registerCompareAlgorithms）。
// 2. 把退役的独立比对页 /plugins/compare 重定向到课表视图——多人并排呈现改由课表视图
//    直接读取已发布课表完成，不再需要单独一页。
//
// 业务规则全部在 ./core（区间换算/合并/冲突/共同空闲/分段/ViewModel/参与者组装）
// 与 ./algorithms（算法表）。二者仍是纯函数、不碰 DOM，单测直接引用，不经过本文件。
//
// 历史：redesign 前这里还有 41KB 的选人、周次、共同空闲渲染（mount/renderDay/renderNarrow 等）。
// 那些函数随独立比对页一并退役，已无路由可达，故整段删除；需要看旧实现见 3.2.0 备份源码。

import { registerPlugin, type PluginContext } from "../../../../frontend/src/registry";

export {
  compareAlgorithmTable,
  registerCompareAlgorithms,
  runCompareV1,
  COMPARE_ALGORITHM_NAME,
} from "./algorithms";

const PLUGIN_ID = "compare";
const ROOT_ROUTE = "/plugins/compare";
const SCHEDULE_VIEW_ROUTE = "/plugins/schedule-view";

registerPlugin({
  pluginId: PLUGIN_ID,
  register(ctx: PluginContext): void {
    // redesign：独立比对页与导航项退役；多人并排呈现由课表视图直接读取已发布课表。
    // compare:v1 算法注册保留（见上方 registerCompareAlgorithms），供其他调用方使用。
    ctx.registerRoute(ROOT_ROUTE, () => {
      ctx.navigate(SCHEDULE_VIEW_ROUTE);
    });
  },
});
