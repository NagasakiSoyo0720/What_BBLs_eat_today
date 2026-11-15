// U0.3 契约表自洽性（应绿）：这些断言只读夹具与源码文本，
// 不依赖 U3 实现，故在 U0 门禁里必须是绿的。
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const contractDir = new URL("../../../../../fixtures/ui-contract/", import.meta.url);
const failureDir = new URL("../../../../../fixtures/decode-failures/", import.meta.url);

type Json = Record<string, any>;

function load(dir: URL, name: string): Json {
  return JSON.parse(readFileSync(new URL(name, dir), "utf8")) as Json;
}

const actions = load(contractDir, "actions.json");
const aria = load(contractDir, "aria.json");
const dataSv = load(contractDir, "data-sv.json");
const whitelist = load(contractDir, "decode-whitelist.json");
const policy = load(contractDir, "viewmodel-policy.json");

const actionIds = (actions.actions as Json[]).map((a) => a.actionId as string);

describe("UI 契约表自洽（U0.3）", () => {
  it("actions.json：actionId 唯一且与 D7 摘要清单一致", () => {
    expect(new Set(actionIds).size).toBe(actionIds.length);
    const required = [
      "refresh",
      "filter.owner",
      "filter.term",
      "filter.version",
      "filter.week",
      "filter.weekday",
      "filter.dateRange",
      "filter.keyword",
      "filter.clear",
      "zoom.in",
      "zoom.out",
      "zoom.reset",
      "schedule.week.prev",
      "schedule.week.next",
      "schedule.week.today",
      "schedule.view.form",
      "schedule.pick.instance",
      "mobile.day",
      "open-discussion",
      "nav.time-config",
      "nav.publish",
      "nav.login",
    ];
    expect([...actionIds].sort()).toEqual([...required].sort());
  });

  it("actions.json 每项在 aria.json 有 action.<id>.label 文案", () => {
    for (const id of actionIds) {
      expect(typeof aria.templates[`action.${id}.label`]).toBe("string");
      expect(aria.templates[`action.${id}.label`].length).toBeGreaterThan(0);
    }
  });

  it("data-sv-action 与 actions.json 逐值一致", () => {
    const values = dataSv.attributes["data-sv-action"].values as string[];
    expect(values).toEqual(actionIds);
  });

  it("data-sv 属性名全部使用 data-sv- 前缀，且四态槽为 status/notice/body", () => {
    for (const name of Object.keys(dataSv.attributes)) {
      expect(name.startsWith("data-sv-")).toBe(true);
    }
    expect(dataSv.attributes["data-sv-slot"].values).toEqual(["status", "notice", "body"]);
  });

  it("decode-whitelist：每个实体有主键定义，且 time_config_id 允许显式 null", () => {
    const entities = whitelist.entities as Json;
    expect(Object.keys(entities).sort()).toEqual(
      [
        "users",
        "schedules",
        "entries",
        "weeks",
        "time_configs",
        "time_slots",
        "reflections",
        "schedule_messages",
      ].sort(),
    );
    for (const [name, entity] of Object.entries(entities)) {
      const row = entity as Json;
      const keyFields: string[] = Array.isArray(row.key) ? row.key : ["id"];
      expect(keyFields.length).toBeGreaterThan(0);
      for (const key of keyFields) {
        expect(row.fields[key], `${name}.${key}`).toBeDefined();
        expect(row.fields[key].required).toBe(true);
      }
    }
    expect(entities.schedules.fields.time_config_id.required).toBe(true);
    expect(entities.schedules.fields.time_config_id.nullable).toBe(true);
    expect(whitelist.unknownFields).toBe("ignore");
  });

  it("viewmodel-policy：覆盖 767/768/769 边界且 auto 不产出 list", () => {
    const cases = policy.cases as Json[];
    const widths = new Set(cases.map((c) => c.logicalWidthPx));
    expect(widths.has(767)).toBe(true);
    expect(widths.has(768)).toBe(true);
    expect(widths.has(769)).toBe(true);
    for (const c of cases) {
      if (c.preferredForm === "auto") expect(c.expectedForm).not.toBe("list");
    }
  });

  it("decode-failures：五个失败码与未知实体分支各有夹具", () => {
    const files = readdirSync(failureDir).filter((n) => n.endsWith(".json"));
    expect(files.length).toBeGreaterThanOrEqual(7);
    const codes = new Set<string>();
    for (const file of files) {
      const fx = load(failureDir, file);
      for (const failure of (fx.expected?.failures ?? []) as Json[]) codes.add(failure.code);
    }
    for (const code of ["missing_field", "wrong_type", "out_of_range", "bad_enum", "not_object"]) {
      expect(codes.has(code), code).toBe(true);
    }
    const unknown = load(failureDir, "unknown-entity.json");
    expect(unknown.expected.throws).toBe(true);
  });

  it("decoder/viewmodel/render-model 源码不含禁用 API", () => {
    const forbidden = [/\bDate\.now\s*\(/, /\bMath\.random\s*\(/, /\bdocument\./, /\bwindow\./, /\bfetch\s*\(/, /\blocalStorage\b/];
    for (const file of ["decoder.ts", "viewmodel.ts", "render-model.ts"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      for (const pattern of forbidden) {
        expect(pattern.test(source), `${file} matches ${pattern}`).toBe(false);
      }
    }
  });
});
