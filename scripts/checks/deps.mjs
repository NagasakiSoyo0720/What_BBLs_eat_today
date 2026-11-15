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

const VM_FORBIDDEN = [[/from\s+["'][^"']*\/components\//, "ViewModel 不得 import Component"]];

const PLUGIN_IDS = ["compare", "course-import", "discussion", "onboarding-admin", "schedule-view"];

export function run() {
  const issues = [];

  const componentsDir = join(ROOT, "plugins/builtin/schedule-view/src/ui/components");
  for (const file of walk(componentsDir, (p) => p.endsWith(".ts") && !p.endsWith(".test.ts"))) {
    const text = read(file);
    for (const [re, msg] of COMPONENT_FORBIDDEN) {
      if (re.test(text)) issues.push(`${rel(file)}: ${msg}`);
    }
  }

  const vmFile = join(ROOT, "plugins/builtin/schedule-view/src/ui/viewmodel.ts");
  const vmText = read(vmFile);
  for (const [re, msg] of VM_FORBIDDEN) {
    if (re.test(vmText)) issues.push(`${rel(vmFile)}: ${msg}`);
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
