// E1/H4：pure core 禁用项（ADR-16 / §8.1 / 7.7-14）。
import { join } from "node:path";
import { makeReport, read, rel, ROOT, walk } from "./lib.mjs";

const TS_FORBIDDEN = [
  [/\binvoke\s*\(/, "invoke("],
  [/\bdocument\./, "document."],
  [/\bfetch\s*\(/, "fetch("],
  [/\blocalStorage\b/, "localStorage"],
  [/\bDate\.now\s*\(/, "Date.now("],
  [/\bMath\.random\s*\(/, "Math.random("],
];

const RUST_FORBIDDEN = [
  [/std::fs\b/, "std::fs"],
  [/std::process\b/, "std::process"],
  [/std::net\b/, "std::net"],
  [/reqwest::/, "reqwest"],
  [/#\[cfg\(target_os/, "#[cfg(target_os)]"],
];

// H5/§17：core 不得写死机器绝对路径，数据目录只能由平台层注入。
const ABSOLUTE_PATH = [
  [/["'][A-Za-z]:[\\/]/, "Windows 绝对路径"],
  [/["']\/(?:home|Users|mnt|opt|var|srv)\//, "POSIX 绝对路径"],
];

export function run() {
  const issues = [];

  const tsCoreDirs = ["compare", "course-import", "discussion", "onboarding-admin", "schedule-view"].map(
    (id) => join(ROOT, "plugins/builtin", id, "src/core"),
  );
  for (const dir of tsCoreDirs) {
    for (const file of walk(dir, (p) => p.endsWith(".ts") && !p.endsWith(".test.ts"))) {
      const text = read(file);
      for (const [re, name] of TS_FORBIDDEN) {
        if (re.test(text)) issues.push(`${rel(file)}: pure core 出现禁用 API ${name}`);
      }
    }
  }

  for (const file of walk(join(ROOT, "core/src"), (p) => p.endsWith(".rs"))) {
    const text = read(file);
    for (const [re, name] of RUST_FORBIDDEN) {
      if (re.test(text)) issues.push(`${rel(file)}: Rust core 出现平台 API ${name}`);
    }
    for (const [re, name] of ABSOLUTE_PATH) {
      if (re.test(text)) issues.push(`${rel(file)}: Rust core 写死${name}`);
    }
  }

  return makeReport("pure-core", issues);
}
