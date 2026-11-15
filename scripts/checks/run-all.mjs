// U6.3：一条命令复跑全部机械检查。
// 用法：node scripts/checks/run-all.mjs [--visual --base=<rev>]
import { run as pureCore } from "./pure-core.mjs";
import { run as deps } from "./deps.mjs";
import { run as contracts } from "./contracts.mjs";
import { run as breakpoints } from "./breakpoints.mjs";
import { run as manifestApis } from "./manifest-apis.mjs";
import { run as pluginParity } from "./plugin-parity.mjs";
import { run as visualGate } from "./visual-gate.mjs";

const args = process.argv.slice(2);
const visual = args.includes("--visual");
const baseArg = args.find((a) => a.startsWith("--base="));
const base = baseArg ? baseArg.slice("--base=".length) : null;

const reports = [pureCore(), deps(), contracts(), breakpoints(), manifestApis(), pluginParity(), visualGate({ visual, base })];
const failed = reports.filter((r) => !r.ok);
for (const report of reports) {
  console.log(JSON.stringify(report, null, 2));
}
console.log(`\n[checks] ${reports.length - failed.length}/${reports.length} 通过`);
if (failed.length > 0) process.exit(1);
