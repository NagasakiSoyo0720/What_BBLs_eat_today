// 17.8：纯视觉改动门禁（第 0 门禁：改动文件集合 ⊆ allowlist；第 1 道：denylist 哈希）。
// 用法：node scripts/checks/visual-gate.mjs --visual --base=<rev>
// 未传 --visual 时只输出 denylist 清单与当前哈希，不阻断（供 U6.3 复跑取证）。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { makeReport, ROOT } from "./lib.mjs";

const ALLOWLIST_PREFIXES = [
  "plugins/builtin/",
  "frontend/src/tokens.css",
  "frontend/src/assets/",
];

const ALLOWLIST_PATTERNS = [
  /^plugins\/builtin\/[^/]+\/src\/ui\/components\//,
  /^plugins\/builtin\/[^/]+\/src\/ui\/styles\.ts$/,
  /^plugins\/builtin\/[^/]+\/src\/assets\//,
  /^frontend\/src\/tokens\.css$/,
  /^frontend\/src\/assets\//,
];

// denylist 语义：允许改的只有样式与标记；下列路径装的是规则、状态与呈现模型，
// 在「纯视觉改动」的提交里必须保持一致（哈希不变）。redesign 后 schedule-view 的
// viewmodel.ts / render-model.ts 已删除，条目同步移除；纯呈现层 ui/presentation/
// （geometry / state / select / view）承接了原 render-model 的职责，纳入保护范围。
const DENYLIST = [
  "plugins/builtin/schedule-view/src/core",
  "plugins/builtin/schedule-view/src/ui/decoder.ts",
  "plugins/builtin/schedule-view/src/ui/presentation",
  "plugins/builtin/schedule-view/src/ui/shell.ts",
  "frontend/src/host.ts",
  "frontend/src/registry.ts",
  "frontend/src/router.ts",
  "frontend/src/ui/states.ts",
  "fixtures/ui-contract",
];

function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "buffer" });
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function currentHash(path) {
  const full = join(ROOT, path);
  if (!existsSync(full)) return null;
  return sha256(readFileSync(full));
}

function baseHash(base, path) {
  try {
    return sha256(git(["show", `${base}:${path}`]));
  } catch {
    return null;
  }
}

export function run({ visual = false, base = null } = {}) {
  const issues = [];
  const notes = [];
  if (!visual) {
    notes.push("未传 --visual：只列 denylist，不做放行判定");
  } else if (!base) {
    issues.push("--visual 需要 --base=<rev> 才能取改动文件集合");
  } else {
    const changed = git(["diff", "--name-only", `${base}..HEAD`])
      .toString("utf8")
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const outside = changed.filter(
      (p) => !ALLOWLIST_PATTERNS.some((re) => re.test(p)) && !ALLOWLIST_PREFIXES.includes(p),
    );
    for (const p of outside) issues.push(`改动越出纯视觉 allowlist: ${p}`);
    for (const entry of DENYLIST) {
      const candidate = changed.filter((p) => p === entry || p.startsWith(`${entry}/`));
      for (const p of candidate) {
        const before = baseHash(base, p);
        const after = currentHash(p);
        if (before !== after) issues.push(`denylist 文件内容变化: ${p}`);
      }
    }
  }
  const report = makeReport("visual-gate", issues);
  report.denylist = DENYLIST;
  report.notes = notes;
  return report;
}
