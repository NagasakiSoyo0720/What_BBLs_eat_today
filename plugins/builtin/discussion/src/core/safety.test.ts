// 分层自检（§8.1）：pure core 不触碰宿主/DOM/网络/时钟/随机源；
// 壳不使用 HTML 注入 sink（§6.5 防 XSS）。
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const coreDir = here;
const uiDir = join(here, "..", "ui");

const FORBIDDEN_IN_CORE: Array<[string, RegExp]> = [
  ["document", /\bdocument\b/],
  ["window", /\bwindow\b/],
  ["fetch", /\bfetch\s*\(/],
  ["localStorage", /\blocalStorage\b/],
  ["sessionStorage", /\bsessionStorage\b/],
  ["Date.now", /\bDate\.now\b/],
  ["Math.random", /\bMath\.random\b/],
  ["host.invoke", /\binvoke\s*\(/],
  ["XMLHttpRequest", /\bXMLHttpRequest\b/],
];

const FORBIDDEN_IN_UI: Array<[string, RegExp]> = [
  ["innerHTML", /\.innerHTML\b/],
  ["outerHTML", /\.outerHTML\b/],
  ["insertAdjacentHTML", /insertAdjacentHTML/],
  ["document.write", /document\.write\s*\(/],
  ["eval", /\beval\s*\(/],
  ["new Function", /new\s+Function\b/],
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => join(dir, name));
}

describe("pure core 分层自检", () => {
  it("core/*.ts 不含 DOM/宿主/网络/时钟/随机源", () => {
    const violations: string[] = [];
    for (const file of sourceFiles(coreDir)) {
      const text = readFileSync(file, "utf8");
      for (const [label, pattern] of FORBIDDEN_IN_CORE) {
        if (pattern.test(text)) violations.push(`${file}: ${label}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("core 不 import 壳或宿主模块", () => {
    const violations: string[] = [];
    for (const file of sourceFiles(coreDir)) {
      const text = readFileSync(file, "utf8");
      if (/from\s+["'][^"']*\/ui\//.test(text)) violations.push(`${file}: imports ui`);
      if (/from\s+["'][^"']*frontend\/src/.test(text)) violations.push(`${file}: imports host`);
    }
    expect(violations).toEqual([]);
  });
});

describe("壳防 XSS 自检", () => {
  it("ui/*.ts 不使用 HTML 注入 sink", () => {
    const violations: string[] = [];
    for (const file of sourceFiles(uiDir)) {
      const text = readFileSync(file, "utf8");
      for (const [label, pattern] of FORBIDDEN_IN_UI) {
        if (pattern.test(text)) violations.push(`${file}: ${label}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("用户内容经 textContent 写出", () => {
    const text = readFileSync(join(uiDir, "discussion.ts"), "utf8");
    expect(text).toContain(".textContent");
  });
});
