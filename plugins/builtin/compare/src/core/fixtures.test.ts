// 黄金夹具回归（§8.7 第 2 条）：与 Rust core/src/compare.rs 同一批
// fixtures/compare/*.json，逐字段一致（ADR-MAIN-9 跨语言契约）。
// 测试可用 node fs 读取夹具；被测代码仍为纯函数。

import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compare } from "./compare";
import type { CompareInput, CompareResult } from "./types";

interface FixtureFile {
  name: string;
  description?: string;
  input: CompareInput;
  expected: CompareResult;
}

const fixtureDir = new URL("../../../../../fixtures/compare/", import.meta.url);
const files = readdirSync(fixtureDir)
  .filter((name) => name.endsWith(".json"))
  .sort();

describe("compare:v1 黄金夹具", () => {
  it("夹具目录包含五个黄金夹具", () => {
    expect(files).toHaveLength(5);
  });

  for (const file of files) {
    const fixture = JSON.parse(
      readFileSync(new URL(file, fixtureDir), "utf8"),
    ) as FixtureFile;
    it(`${fixture.name}：与 expected 逐字段一致`, () => {
      expect(compare(fixture.input)).toEqual(fixture.expected);
    });
  }
});
