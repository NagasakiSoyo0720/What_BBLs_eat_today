// UI 契约表自洽性（redesign v4）：只读夹具与源码文本，不依赖 DOM。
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

describe("UI 契约表自洽（redesign v4）", () => {
  it("actions.json：actionId 唯一，且与规格的动作全集一致", () => {
    expect(new Set(actionIds).size).toBe(actionIds.length);
    const required = [
      "refresh",
      "schedule.term.change",
      "schedule.week.prev",
      "schedule.week.next",
      "schedule.week.today",
      "participants.open",
      "participants.close",
      "participants.toggle",
      "open-discussion",
      "nav.time-config",
      "nav.import",
      "nav.login",
    ];
    expect([...actionIds].sort()).toEqual([...required].sort());
  });

  it("已删除的旧动作不再出现在契约里", () => {
    for (const gone of [
      "filter.version",
      "zoom.in",
      "zoom.out",
      "zoom.reset",
      "schedule.view.form",
      "mobile.day",
      "schedule.pick.instance",
      "nav.publish",
    ]) {
      expect(actionIds).not.toContain(gone);
    }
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

  it("data-sv 属性名全部使用 data-sv- 前缀，四态槽为 status/notice/body", () => {
    for (const name of Object.keys(dataSv.attributes)) {
      expect(name.startsWith("data-sv-")).toBe(true);
    }
    expect(dataSv.attributes["data-sv-slot"].values).toEqual(["status", "notice", "body"]);
    expect(dataSv.attributes["data-sv-region"].values).toEqual(["panel"]);
  });

  it("data-sv-component 只含 redesign 的十个组件", () => {
    expect(dataSv.attributes["data-sv-component"].values).toEqual([
      "schedule-toolbar",
      "participant-key",
      "week-grid",
      "day-column",
      "participant-band",
      "entry-card",
      "participant-panel",
      "course-tooltip",
      "notice-stack",
      "state-slot",
    ]);
    expect(dataSv.attributes["data-sv-axis"].values).toEqual(["minutes", "slots"]);
    expect(dataSv.attributes["data-sv-density"].values).toEqual(["full", "compact"]);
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

  it("viewmodel-policy：覆盖 767/768/769，形态恒为 week，密度阈值 48", () => {
    const cases = policy.cases as Json[];
    const widths = new Set(cases.map((c) => c.logicalWidthPx));
    expect(widths.has(767)).toBe(true);
    expect(widths.has(768)).toBe(true);
    expect(widths.has(769)).toBe(true);
    for (const c of cases) {
      expect(c.expectedForm).toBe("week");
      expect(["minutes", "slots"]).toContain(c.expectedAxis);
      expect(["full", "compact"]).toContain(c.expectedDensity);
    }
    expect(policy.invariants.densityThresholdPx).toBe(48);
    expect(policy.invariants.noMobileOrListForm).toBe(true);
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

  it("decoder / presentation 源码不含禁用 API", () => {
    const forbidden = [/\bDate\.now\s*\(/, /\bMath\.random\s*\(/, /\bdocument\./, /\bwindow\./, /\bfetch\s*\(/, /\blocalStorage\b/];
    for (const file of ["decoder.ts", "presentation/state.ts", "presentation/select.ts", "presentation/geometry.ts", "presentation/view.ts"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      for (const pattern of forbidden) {
        expect(pattern.test(source), `${file} matches ${pattern}`).toBe(false);
      }
    }
  });

  it("页面源码不再保留四形态、缩放与版本发布路径", () => {
    for (const file of ["schedule-page.ts", "shell.ts", "actions.ts"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      for (const word of ["preferredForm", "zoom", "mobile.day", "schedule.view.form", "nav.publish"]) {
        expect(source.includes(word), `${file} still mentions ${word}`).toBe(false);
      }
    }
  });
});
