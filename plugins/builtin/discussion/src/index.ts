// 感想与留言插件入口（§6.5）：自注册路由与导航。
// 路由：#/plugins/discussion[/s/{scheduleId}/e/{logicalEntryId}/d/{entryDate}]
// 壳不含业务规则；所有规则在 src/core/* 纯函数中。

import { registerPlugin, type PluginContext } from "../../../../frontend/src/registry";
import { renderDiscussionRoute } from "./ui/discussion";

export const pluginId = "discussion";

registerPlugin({
  pluginId,
  register(ctx: PluginContext): void {
    ctx.registerNav({ label: "感想留言", path: "/plugins/discussion" });
    // 路由前缀匹配：/plugins/discussion 及其子路径统一由本插件承接，
    // scheduleId/logicalEntryId/entryDate 由 URL 约定解耦传入（§6.6）。
    ctx.registerRoute("/plugins/discussion", async (root, params) => {
      await renderDiscussionRoute(ctx, root, params.rest ?? "/");
    });
  },
});
