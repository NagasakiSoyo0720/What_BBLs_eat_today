// 感想与留言插件入口（§6.5）：自注册路由与导航。
// 路由：#/plugins/discussion[/s/{scheduleId}/e/{logicalEntryId}/d/{entryDate}]
// 壳不含业务规则；所有规则在 src/core/* 纯函数中。

import { registerPlugin, type PluginContext } from "../../../../frontend/src/registry";
import { parseDiscussionRoute, isCompleteRoute } from "./core/route";
import { renderDiscussionRoute } from "./ui/discussion";
import { renderDiscussionIndexPage } from "./ui/index-page";

export const pluginId = "discussion";

registerPlugin({
  pluginId,
  register(ctx: PluginContext): void {
    ctx.registerNav({ label: "感想留言", path: "/plugins/discussion" });
    // 路由前缀匹配：/plugins/discussion 及其子路径统一由本插件承接。
    // 无参数时渲染全局索引；完整三元组时渲染同一次课程发生的详情（同一页面，不是第二套详情）。
    ctx.registerRoute("/plugins/discussion", async (root, params) => {
      const rest = params.rest ?? "/";
      const route = parseDiscussionRoute(rest);
      if (!isCompleteRoute(route)) {
        await renderDiscussionIndexPage(ctx, root);
        return;
      }
      await renderDiscussionRoute(ctx, root, rest);
    });
  },
});
