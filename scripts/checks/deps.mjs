// ADR-17 17.1：依赖方向与跨插件私有 import。
import { join } from "node:path";
import { makeReport, read, rel, ROOT, walk } from "./lib.mjs";

const COMPONENT_FORBIDDEN = [
  [/from\s+["'][^"']*decoder["']/, "组件不得 import Decoder"],
  [/from\s+["'][^"']*data["']/, "组件不得 import data.ts 归一化"],
  [/from\s+["'][^"']*\/host["']/, "组件不得 import Host"],
  [/from\s+["'][^"']*registry["']/, "组件不得 import registry"],
  [/ctx\.navigate/, "组件不得自行导航"],
  [/host\./, "组件不得直调 Host"],
];

const PRESENTATION_FORBIDDEN = [
  [/from\s+["'][^"']*\/(host|registry)["']/, "呈现层不得 import Host/registry"],
  [/ctx\.navigate/, "呈现层不得自行导航"],
  [/host\./, "呈现层不得直调 Host"],
  [/from\s+["'][^"']*\/components\//, "呈现层不得 import 组件"],
];

const PLUGIN_IDS = ["compare", "course-import", "discussion", "onboarding-admin", "schedule-view"];

export function run() {
  const issues = [];

  // redesign 后课表视图的纯呈现层在 ui/presentation；渲染器只吃呈现模型，不读实体。
  const presentationDir = join(ROOT, "plugins/builtin/schedule-view/src/ui/presentation");
  for (const file of walk(presentationDir, (p) => p.endsWith(".ts") && !p.endsWith(".test.ts"))) {
    const text = read(file);
    for (const [re, msg] of PRESENTATION_FORBIDDEN) {
      if (re.test(text)) issues.push(`${rel(file)}: ${msg}`);
    }
  }

  // 纯渲染器不得直接读 Decoder 的领域数据。
  const renderer = join(presentationDir, "view.ts");
  if (COMPONENT_FORBIDDEN[0][0].test(read(renderer))) {
    issues.push(`${rel(renderer)}: 组件不得 import Decoder`);
  }

  for (const id of PLUGIN_IDS) {
    for (const file of walk(join(ROOT, "plugins/builtin", id, "src"), (p) => p.endsWith(".ts") && !p.endsWith(".test.ts"))) {
      const text = read(file);
      for (const other of PLUGIN_IDS) {
        if (other === id) continue;
        if (text.includes(`builtin/${other}/src`) || text.includes(`../../../../${other}/src`)) {
          issues.push(`${rel(file)}: 跨插件私有 import（${other}）`);
        }
      }
    }
  }

  return makeReport("deps-direction", issues);
}
