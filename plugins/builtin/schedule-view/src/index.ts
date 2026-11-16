// 课表视图插件入口（§8.6）：注册导航、路由与两个算法提供器。
import * as pluginRegistry from "../../../../frontend/src/registry";
import { registerPlugin } from "../../../../frontend/src/registry";
import { ALGORITHM_IMPACT, ALGORITHM_PUBLISH, type AlgorithmRegistrar } from "./core/algorithms";
import { registerScheduleAlgorithms } from "./ui/algorithm-provider";
import { disposeSchedulePage, renderSchedulePage } from "./ui/schedule-page";
import { renderTimeConfigPage } from "./ui/time-config-page";

export { registerScheduleAlgorithms } from "./ui/algorithm-provider";
export { ALGORITHM_IMPACT, ALGORITHM_PUBLISH } from "./core/algorithms";

/**
 * 前端算法注册通道（registry.registerAlgorithm）由前端骨架提供；
 * 内核尚未合并该导出时返回 null 并跳过注册（不影响插件 UI 自带功能）。
 * 一旦可用，两个算法按 ADR-MAIN-37 契约注册，供 course-import 经
 * algorithms.invoke 调用。
 */
function algorithmRegistrar(): AlgorithmRegistrar | null {
  const registrar = (pluginRegistry as unknown as { registerAlgorithm?: AlgorithmRegistrar })
    .registerAlgorithm;
  return typeof registrar === "function" ? registrar : null;
}

registerPlugin({
  pluginId: "schedule-view",
  register(ctx) {
    const registrar = algorithmRegistrar();
    if (registrar) registerScheduleAlgorithms(registrar, ctx.host);

    ctx.registerNav({ label: "课表视图", path: "/plugins/schedule-view" });
    // §17.7：路由回调必须把页面 Promise 交还路由器（禁止 void 丢弃）。
    ctx.registerRoute("/plugins/schedule-view/time-config", (root) => {
      disposeSchedulePage();
      return renderTimeConfigPage(ctx, root);
    });
    // 发布入口退役：统一由「课表的导入、修改和记录」承接（D-79 / D-86）。
    ctx.registerRoute("/plugins/schedule-view/publish", () => {
      disposeSchedulePage();
      ctx.navigate("/plugins/course-import");
    });
    ctx.registerRoute("/plugins/schedule-view", (root, params) =>
      renderSchedulePage(ctx, root, params.rest ?? "/"),
    );
  },
});
