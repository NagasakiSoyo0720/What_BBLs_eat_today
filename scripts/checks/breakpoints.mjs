// D12/17.6：mobile 断点族唯一性与 @media var() 扫描（范围严格限定）。
import { join } from "node:path";
import { makeReport, read, rel, ROOT, walk } from "./lib.mjs";

const SCOPE_STYLES = join(ROOT, "plugins/builtin/schedule-view/src/ui/styles.ts");
const SHELL = join(ROOT, "frontend/src/styles.css");
const TOKENS = join(ROOT, "frontend/src/tokens.css");

function constant(text, name) {
  const m = new RegExp(`${name}\\s*=\\s*(\\d+)`).exec(text);
  return m ? Number(m[1]) : null;
}

export function run() {
  const issues = [];
  const stylesText = read(SCOPE_STYLES);
  const mobile = constant(stylesText, "BP_MOBILE_PX");
  const narrow = constant(stylesText, "BP_NARROW_MAX_PX");
  if (mobile !== 768) issues.push(`BP_MOBILE_PX 必须为 768，实际 ${mobile}`);
  if (narrow === null) issues.push("缺少 BP_NARROW_MAX_PX 具名常量");

  const expectedDerived = mobile - 1;
  if (!stylesText.includes(`\${BP_MOBILE_PX - 1}px`) && !stylesText.includes(`${expectedDerived}px`)) {
    issues.push(`styles.ts 未用 BP_MOBILE_PX - 1 派生 ${expectedDerived}px`);
  }
  if (/(max-width:\s*768px)/.test(stylesText)) issues.push("styles.ts 仍出现 768px 字面量");

  // 范围内扫描：schedule-view src + tokens.css + styles.css。
  const scopeFiles = [
    ...walk(join(ROOT, "plugins/builtin/schedule-view/src"), (p) => p.endsWith(".ts") && !p.endsWith(".test.ts")),
    TOKENS,
  ];
  for (const file of scopeFiles) {
    const text = read(file);
    for (const m of text.matchAll(/@media\s*\(([^)]*)\)/g)) {
      const condition = m[1];
      if (condition.includes("var(")) issues.push(`${rel(file)}: @media 条件使用 var()（无效声明）`);
      const width = /max-width:\s*(\d+)px/.exec(condition);
      if (width) {
        const n = Number(width[1]);
        if (n !== expectedDerived && n !== narrow) {
          issues.push(`${rel(file)}: 范围内出现未登记的断点 ${n}px`);
        }
      }
    }
  }

  const shell = read(SHELL);
  if (!shell.includes(`@media (max-width: ${expectedDerived}px)`)) {
    issues.push(`壳层 styles.css 派生点必须为 ${expectedDerived}px`);
  }
  if (/@media\s*\(max-width:\s*768px\)/.test(shell)) issues.push("壳层 styles.css 仍出现 768px");

  return makeReport("breakpoints", issues);
}
