// 课表导入插件入口：自注册（§6 内置与第三方同权）。
// 主 Agent 集成点：在 frontend/src/main.ts 的 boot 之前
//   import "../../../plugins/builtin/course-import/src/index";
// 即可加载本插件（路由 #/plugins/course-import，导航「导入」）。
import { registerPlugin } from "../../../../frontend/src/registry";
import { mountPdfImport } from "./shell/page";

export const pluginId = "course-import";

registerPlugin({
  pluginId,
  register(ctx) {
    ctx.registerRoute(`/plugins/${pluginId}`, (root) => {
      mountPdfImport(root, ctx);
    });
    ctx.registerNav({ label: "课表的导入、修改和记录", path: `/plugins/${pluginId}` });
  },
});
