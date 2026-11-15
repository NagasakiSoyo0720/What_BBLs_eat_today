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
// minutes 模式黄金夹具（V3.0 五个）；slots-*.json 属 V3.2 节次夹具集，
// 语义断言在 U6.1b 接入，本文件先做结构加载校验。
const allFiles = readdirSync(fixtureDir).filter((name) => name.endsWith(".json"));
const files = allFiles.filter((name) => !name.startsWith("slots-")).sort();
const slotFiles = allFiles.filter((name) => name.startsWith("slots-")).sort();

describe("compare:v1 slots 夹具集（V3.2 §6.4）", () => {
  it("夹具目录含 4 个 slots 黄金夹具", () => {
    expect(slotFiles).toHaveLength(4);
  });

  for (const file of slotFiles) {
    it(`${file}：结构合法且 mode=slots`, () => {
      const fixture = JSON.parse(readFileSync(new URL(file, fixtureDir), "utf8")) as FixtureFile;
      expect(fixture.name).toBe(file.replace(/\.json$/, ""));
      expect(fixture.input.mode).toBe("slots");
      expect(Array.isArray(fixture.input.participants)).toBe(true);
      expect(fixture.input.window.start_minute).toBeGreaterThanOrEqual(1);
      expect(fixture.expected).toHaveProperty("pairwise_conflicts");
      expect(fixture.expected).toHaveProperty("common_free");
      expect(fixture.expected).toHaveProperty("no_data_user_ids");
    });

    it(`${file}：与 expected 逐字段一致（slots 语义）`, () => {
      const fixture = JSON.parse(readFileSync(new URL(file, fixtureDir), "utf8")) as FixtureFile;
      expect(compare(fixture.input)).toEqual(fixture.expected);
    });
  }
});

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
