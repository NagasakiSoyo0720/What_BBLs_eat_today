// U6.2 / §8.3：manifest requiresHostApi 与真实调用集合一致。
import { join } from "node:path";
import { makeReport, read, rel, ROOT, walk } from "./lib.mjs";

const METHOD_GROUP = {
  dataQuery: "data.query",
  dataWrite: "data.write",
  dataStoreGet: "data.store",
  dataStoreSet: "data.store",
  onSync: "sync.onSync",
  syncStatus: "sync.status",
  sessionCurrent: "session.current",
  sessionLogin: "session.login",
  sessionLogout: "session.logout",
  algorithmsInvoke: "algorithms.invoke",
  platformCapabilities: "platform.capabilities",
  openExternal: "platform.openExternal",
  recentImportFiles: "platform.recentImportFiles",
  readImportFile: "platform.readImportFile",
  eduBrowserOpen: "platform.eduBrowser",
  eduBrowserCapture: "platform.eduBrowser",
  eduBrowserStatus: "platform.eduBrowser",
};

const PLUGIN_IDS = ["compare", "course-import", "discussion", "onboarding-admin", "schedule-view"];

export function run() {
  const issues = [];
  const table = {};

  for (const id of PLUGIN_IDS) {
    const dir = join(ROOT, "plugins/builtin", id);
    const manifest = JSON.parse(read(join(dir, "manifest.json")));
    const declared = new Set(manifest.requiresHostApi ?? []);
    const used = new Set();
    for (const file of walk(join(dir, "src"), (p) => p.endsWith(".ts") && !p.endsWith(".test.ts"))) {
      const text = read(file);
      for (const [method, group] of Object.entries(METHOD_GROUP)) {
        if (new RegExp(`\\.${method}\\s*\\(`).test(text)) used.add(group);
      }
    }
    const missing = [...used].filter((g) => !declared.has(g));
    const extra = [...declared].filter((g) => !used.has(g));
    table[id] = { declared: [...declared].sort(), used: [...used].sort(), missing, extra };
    for (const g of missing) issues.push(`${id}: requiresHostApi 缺少真实调用的 ${g}`);
    for (const g of extra) issues.push(`${id}: requiresHostApi 声明了未调用的 ${g}`);
  }

  const report = makeReport(`manifest-apis (${rel(join(ROOT, "plugins/builtin"))})`, issues);
  report.table = table;
  return report;
}
