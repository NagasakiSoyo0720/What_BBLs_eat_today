// ADR-17 17.2 严格解码验收（U0 先红，U3.1 转绿）。
// Node 层只断言纯对象与失败清单；不操作真实 DOM。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ENTITY_SPECS, decodeEntry, decodeRows, decodeSchedule, safeDisplay, type DecodeFailure } from "./decoder";

const dir = new URL("../../../../../fixtures/decode-failures/", import.meta.url);
const contractDir = new URL("../../../../../fixtures/ui-contract/", import.meta.url);

interface FailureFixture {
  entity: string;
  rows?: unknown[];
  cases?: Array<{ case: string; row: unknown; expected: Record<string, unknown> }>;
  expected: {
    items?: unknown[];
    failures?: Array<Pick<DecodeFailure, "path" | "code" | "expected">>;
    throws?: boolean;
    message?: string;
  };
}

function load(name: string): FailureFixture {
  return JSON.parse(readFileSync(new URL(name, dir), "utf8")) as FailureFixture;
}

function pick(f: DecodeFailure): Pick<DecodeFailure, "path" | "code" | "expected"> {
  return { path: f.path, code: f.code, expected: f.expected };
}

describe("decoder（ADR-17 17.2）", () => {
  it("missing_field：缺必填字段的行不进入 DomainData", () => {
    const fx = load("missing-field.json");
    const out = decodeRows(fx.entity as never, fx.rows ?? []);
    expect(out.items).toHaveLength(0);
    expect(out.failures.map(pick)).toEqual(fx.expected.failures);
  });

  it("wrong_type：类型不符即失败，禁止补默认值", () => {
    const fx = load("wrong-type.json");
    const out = decodeRows(fx.entity as never, fx.rows ?? []);
    expect(out.items).toHaveLength(0);
    expect(out.failures.map(pick)).toEqual(fx.expected.failures);
  });

  it("out_of_range：范围外即失败", () => {
    const fx = load("out-of-range.json");
    const out = decodeRows(fx.entity as never, fx.rows ?? []);
    expect(out.items).toHaveLength(0);
    expect(out.failures.map(pick)).toEqual(fx.expected.failures);
  });

  it("bad_enum：枚举外值即失败", () => {
    const fx = load("bad-enum.json");
    const out = decodeRows(fx.entity as never, fx.rows ?? []);
    expect(out.items).toHaveLength(0);
    expect(out.failures.map(pick)).toEqual(fx.expected.failures);
  });

  it("not_object：非对象行逐条报 not_object", () => {
    const fx = load("not-object.json");
    const out = decodeRows(fx.entity as never, fx.rows ?? []);
    expect(out.items).toHaveLength(0);
    expect(out.failures.map(pick)).toEqual(fx.expected.failures);
  });

  it("未知实体类型：明确抛出 UNKNOWN_ENTITY_KIND", () => {
    const fx = load("unknown-entity.json");
    expect(() => decodeRows(fx.entity as never, fx.rows ?? [])).toThrow(/UNKNOWN_ENTITY_KIND/);
  });

  it("time_config_id：显式 null 成功且表示无作息，字段缺失是 missing_field", () => {
    const fx = load("null-vs-missing.json");
    const [nullCase, missingCase] = fx.cases ?? [];
    expect(nullCase).toBeDefined();
    expect(missingCase).toBeDefined();
    const nulled = decodeSchedule(nullCase.row);
    expect(nulled.ok).toBe(true);
    expect(nulled.ok && nulled.data.time_config_id).toBeNull();
    const missing = decodeSchedule(missingCase.row);
    expect(missing.ok).toBe(false);
    expect(missing.failures.map(pick)).toEqual(missingCase.expected.failures);
  });

  it("集合部分成功：有效行继续产出，失败行只留 failure", () => {
    const fx = load("missing-field.json");
    const base = (fx.rows ?? [])[0] as Record<string, unknown>;
    const valid = { ...base, course_name: "数据结构" };
    const invalid = { ...base, id: "rev-10", logical_entry_id: "le-10" };
    const out = decodeRows(fx.entity as never, [valid, invalid]);
    expect(out.items).toHaveLength(1);
    expect(out.failures).toHaveLength(1);
    expect(out.failures[0].path).toBe("entries[1].course_name");
  });

  it("safeDisplay：转义并截断，不产生可执行 HTML", () => {
    const shown = safeDisplay("<script>alert(1)</script>");
    expect(shown).not.toContain("<");
    expect(shown).not.toContain(">");
    expect(shown.length).toBeLessThanOrEqual(120);
    expect(safeDisplay({ malicious: "<img src=x onerror=alert(1)>" })).not.toContain("<");
  });

  it("extras TEXT 解析为对象（U2.4 断链点已由 Decoder 修复）", () => {
    const result = decodeEntry({
      id: "rev-1",
      logical_entry_id: "le-1",
      schedule_id: "s-1",
      weekday: 1,
      start_slot_no: 1,
      end_slot_no: 2,
      course_name: "编译原理",
      extras: JSON.stringify({ classGroup: "软工2201", campus: "主校区" }),
    });
    expect(result.ok).toBe(true);
    expect(result.ok && result.data.extras).toEqual({ classGroup: "软工2201", campus: "主校区" });
  });

  it("解码规格与 decode-whitelist.json 逐字段一致", () => {
    const whitelist = JSON.parse(
      readFileSync(new URL("decode-whitelist.json", contractDir), "utf8"),
    ) as {
      entities: Record<
        string,
        { fields: Record<string, Record<string, unknown>>; key?: string[] }
      >;
    };
    expect(Object.keys(ENTITY_SPECS).sort()).toEqual(Object.keys(whitelist.entities).sort());
    for (const [kind, entity] of Object.entries(whitelist.entities)) {
      const spec = ENTITY_SPECS[kind as keyof typeof ENTITY_SPECS];
      expect(spec, kind).toBeDefined();
      expect(Object.keys(spec.fields).sort(), kind).toEqual(Object.keys(entity.fields).sort());
      for (const [name, field] of Object.entries(entity.fields)) {
        const mine = spec.fields[name];
        expect(mine.type, `${kind}.${name}.type`).toBe(field.type);
        expect(Boolean(mine.required), `${kind}.${name}.required`).toBe(Boolean(field.required));
        expect(Boolean(mine.nullable), `${kind}.${name}.nullable`).toBe(Boolean(field.nullable));
        expect(Boolean(mine.nonEmpty), `${kind}.${name}.nonEmpty`).toBe(Boolean(field.nonEmpty));
        if (field.values) expect(mine.values, `${kind}.${name}.values`).toEqual(field.values);
        if (typeof field.min === "number") expect(mine.min).toBe(field.min);
        if (typeof field.max === "number") expect(mine.max).toBe(field.max);
        if (typeof field.gteField === "string") expect(mine.gteField).toBe(field.gteField);
        if (typeof field.gtTimeField === "string") expect(mine.gtTimeField).toBe(field.gtTimeField);
        if (typeof field.maxLength === "number") expect(mine.maxLength).toBe(field.maxLength);
      }
    }
  });
});
