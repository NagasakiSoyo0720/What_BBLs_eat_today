// 机械检查公共工具（零依赖，Node 18+）。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const ROOT = process.cwd();

export function walk(dir, filter = () => true) {
  const out = [];
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (name === "node_modules" || name === "dist" || name === "target" || name === ".git") continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full, filter));
    else if (filter(full)) out.push(full);
  }
  return out;
}

export function read(path) {
  return readFileSync(path, "utf8");
}

export function rel(path) {
  return relative(ROOT, path).split(sep).join("/");
}

export function makeReport(check, issues) {
  return { check, ok: issues.length === 0, issues };
}

export function printReport(report) {
  console.log(JSON.stringify(report, null, 2));
}
