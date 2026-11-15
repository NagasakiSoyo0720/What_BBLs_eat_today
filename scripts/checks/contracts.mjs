// D7/17.4/17.6：UI 契约表一致性（actions / aria / data-sv / decode-whitelist）。
import { join } from "node:path";
import { makeReport, read, rel, ROOT } from "./lib.mjs";

function load(name) {
  return JSON.parse(read(join(ROOT, "fixtures/ui-contract", name)));
}

export function run() {
  const issues = [];
  const actions = load("actions.json");
  const aria = load("aria.json");
  const dataSv = load("data-sv.json");
  const whitelist = load("decode-whitelist.json");

  const ids = actions.actions.map((a) => a.actionId);
  if (new Set(ids).size !== ids.length) issues.push("actions.json: actionId 不唯一");

  for (const id of ids) {
    const key = `action.${id}.label`;
    if (typeof aria.templates[key] !== "string" || aria.templates[key].length === 0) {
      issues.push(`aria.json 缺少 ${key}`);
    }
  }

  const svActions = dataSv.attributes["data-sv-action"].values;
  const missing = ids.filter((id) => !svActions.includes(id));
  const extra = svActions.filter((id) => !ids.includes(id));
  if (missing.length) issues.push(`data-sv-action 缺少: ${missing.join(", ")}`);
  if (extra.length) issues.push(`data-sv-action 多出: ${extra.join(", ")}`);

  const slots = dataSv.attributes["data-sv-slot"].values;
  if (slots.join(",") !== "status,notice,body") issues.push(`data-sv-slot 必须为 status/notice/body，实际 ${slots.join(",")}`);

  for (const [name, entity] of Object.entries(whitelist.entities)) {
    const keys = Array.isArray(entity.key) ? entity.key : ["id"];
    for (const key of keys) {
      if (!entity.fields[key] || entity.fields[key].required !== true) {
        issues.push(`decode-whitelist.${name}: 主键字段 ${key} 必须 required`);
      }
    }
  }
  if (whitelist.entities.schedules.fields.time_config_id.required !== true) {
    issues.push("decode-whitelist.schedules.time_config_id 必须 required（缺字段要报 missing_field）");
  }
  if (whitelist.entities.schedules.fields.time_config_id.nullable !== true) {
    issues.push("decode-whitelist.schedules.time_config_id 必须 nullable");
  }

  return makeReport(`contracts(${rel(join(ROOT, "fixtures/ui-contract"))})`, issues);
}
