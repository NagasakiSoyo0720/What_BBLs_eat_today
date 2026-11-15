//! SPEC-3.0 §3.3 —— schema 记录校验器（纯函数，无 IO、无时钟自取）。
//!
//! [`validate_record`] 做单记录结构级校验：必填、类型、范围、枚举、
//! `HH:mm` 格式与先后关系、内容长度、username 结构级约束、
//! 留言内部一致性、schema_version。收集全部错误而非首错即停。
//! 跨记录不变量（父子同 logical_entry_id/entry_date、唯一性等）
//! 由讨论模块与服务器写路径强制，不在本函数范围。
//!
//! 未知字段一律忽略（ADR-7），各实体类型未声明 `deny_unknown_fields`。

use serde_json::Value;

// ---------------------------------------------------------------------------
// 错误结构（§7.7-6：code/message 稳定，不返回堆栈或秘密）
// ---------------------------------------------------------------------------

/// 单条结构级校验错误。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidationError {
    /// 出错字段名；根节点错误使用 `"$record"`
    pub field: String,
    /// 稳定错误码：MISSING_FIELD / TYPE_ERROR / OUT_OF_RANGE /
    /// INVALID_ENUM / INVALID_FORMAT / CONSTRAINT_VIOLATION / UNKNOWN_ENTITY
    pub code: String,
    pub message: String,
}

impl ValidationError {
    fn new(field: &str, code: &str, message: &str) -> Self {
        ValidationError {
            field: field.to_string(),
            code: code.to_string(),
            message: message.to_string(),
        }
    }
}

// ---------------------------------------------------------------------------
// 字段规则表
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
enum Kind {
    Str,
    Int,
    Real,
    Bool,
    /// 必须是 JSON 对象
    JsonObj,
    /// 必须是字符串且取值在给定集合内（与枚举 serde 输出一致）
    Enum(&'static [&'static str]),
}

struct Field {
    name: &'static str,
    kind: Kind,
    required: bool,
}

const fn f(name: &'static str, kind: Kind, required: bool) -> Field {
    Field { name, kind, required }
}

// 枚举合法值（与 types.rs 的 serde rename 结果逐一对应）
const ROLE_VALUES: &[&str] = &["user", "admin"];
const USER_STATUS_VALUES: &[&str] = &["active", "disabled"];
const SCHEDULE_STATUS_VALUES: &[&str] = &["draft", "published", "archived"];
const LINK_STATUS_VALUES: &[&str] = &["active", "source_changed", "detached"];
const PROPOSAL_STATUS_VALUES: &[&str] = &[
    "voting",
    "approved",
    "rejected",
    "withdrawn",
];
const BALLOT_VALUES: &[&str] = &["approve", "reject", "abstain"];
const TARGET_TYPE_VALUES: &[&str] = &["entry", "reflection", "message"];
const CHANGE_OP_VALUES: &[&str] = &["upsert", "delete"];

const USERS: &[Field] = &[
    f("id", Kind::Str, true),
    f("username", Kind::Str, true),
    f("display_name", Kind::Str, true),
    f("password_hash", Kind::Str, true),
    f("role", Kind::Enum(ROLE_VALUES), true),
    f("status", Kind::Enum(USER_STATUS_VALUES), true),
    f("avatar_text", Kind::Str, false),
    f("created_at", Kind::Str, true),
    f("schema_version", Kind::Int, true),
];

const SESSIONS: &[Field] = &[
    f("id", Kind::Str, true),
    f("user_id", Kind::Str, true),
    f("token_hash", Kind::Str, true),
    f("created_at", Kind::Str, true),
    f("last_seen_at", Kind::Str, true),
    f("revoked", Kind::Bool, true),
    f("schema_version", Kind::Int, true),
];

const LOGIN_EVENTS: &[Field] = &[
    f("id", Kind::Str, true),
    f("user_id", Kind::Str, true),
    f("created_at", Kind::Str, true),
    f("source_ip", Kind::Str, false),
    f("schema_version", Kind::Int, true),
];

const TIME_CONFIGS: &[Field] = &[
    f("id", Kind::Str, true),
    f("user_id", Kind::Str, true),
    f("name", Kind::Str, true),
    f("version", Kind::Int, true),
    f("created_at", Kind::Str, true),
    f("schema_version", Kind::Int, true),
];

const TIME_SLOTS: &[Field] = &[
    f("id", Kind::Str, true),
    f("config_id", Kind::Str, true),
    f("weekday", Kind::Int, true),
    f("slot_no", Kind::Int, true),
    f("label", Kind::Str, true),
    f("start_time", Kind::Str, true),
    f("end_time", Kind::Str, true),
    f("schema_version", Kind::Int, true),
];

const SCHEDULES: &[Field] = &[
    f("id", Kind::Str, true),
    f("owner_id", Kind::Str, true),
    f("term_name", Kind::Str, true),
    f("term_start_date", Kind::Str, true),
    f("term_end_date", Kind::Str, true),
    f("total_weeks", Kind::Int, true),
    f("time_config_id", Kind::Str, false),
    f("status", Kind::Enum(SCHEDULE_STATUS_VALUES), true),
    f("is_current", Kind::Bool, true),
    f("version", Kind::Int, true),
    f("published_at", Kind::Str, false),
    f("created_at", Kind::Str, true),
    f("updated_at", Kind::Str, true),
    f("schema_version", Kind::Int, true),
];

const SCHEDULE_ENTRY_IDENTITIES: &[Field] = &[
    f("id", Kind::Str, true),
    f("owner_id", Kind::Str, true),
    f("term_key", Kind::Str, true),
    f("created_at", Kind::Str, true),
    f("retired_at", Kind::Str, false),
    f("schema_version", Kind::Int, true),
];

const SCHEDULE_ENTRIES: &[Field] = &[
    f("id", Kind::Str, true),
    f("logical_entry_id", Kind::Str, true),
    f("schedule_id", Kind::Str, true),
    f("weekday", Kind::Int, true),
    f("start_slot_no", Kind::Int, true),
    f("end_slot_no", Kind::Int, true),
    f("course_name", Kind::Str, true),
    f("teacher", Kind::Str, false),
    f("location", Kind::Str, false),
    f("confidence", Kind::Real, false),
    f("extras", Kind::Str, false),
    f("created_at", Kind::Str, true),
    f("updated_at", Kind::Str, true),
    f("schema_version", Kind::Int, true),
];

const SCHEDULE_ENTRY_WEEKS: &[Field] = &[
    f("entry_id", Kind::Str, true),
    f("week_no", Kind::Int, true),
    f("schema_version", Kind::Int, true),
];

const REFLECTIONS: &[Field] = &[
    f("id", Kind::Str, true),
    f("author_id", Kind::Str, true),
    f("logical_entry_id", Kind::Str, true),
    f("entry_date", Kind::Str, true),
    f("schedule_id_at_creation", Kind::Str, true),
    f("source_entry_revision_id", Kind::Str, true),
    f("current_entry_revision_id", Kind::Str, false),
    f("entry_snapshot", Kind::Str, true),
    f("link_status", Kind::Enum(LINK_STATUS_VALUES), true),
    f("content", Kind::Str, true),
    f("created_at", Kind::Str, true),
    f("updated_at", Kind::Str, true),
    f("deleted_at", Kind::Str, false),
    f("schema_version", Kind::Int, true),
];

const SCHEDULE_MESSAGES: &[Field] = &[
    f("id", Kind::Str, true),
    f("schedule_id", Kind::Str, true),
    f("logical_entry_id", Kind::Str, true),
    f("entry_date", Kind::Str, true),
    f("author_id", Kind::Str, true),
    f("target_type", Kind::Enum(TARGET_TYPE_VALUES), true),
    f("target_reflection_id", Kind::Str, false),
    f("parent_message_id", Kind::Str, false),
    f("root_message_id", Kind::Str, false),
    f("depth", Kind::Int, true),
    f("target_snapshot", Kind::Str, false),
    f("link_status", Kind::Enum(LINK_STATUS_VALUES), true),
    f("content", Kind::Str, true),
    f("created_at", Kind::Str, true),
    f("deleted_at", Kind::Str, false),
    f("deleted_by", Kind::Str, false),
    f("schema_version", Kind::Int, true),
];

const UPDATE_PROPOSALS: &[Field] = &[
    f("id", Kind::Str, true),
    f("title", Kind::Str, true),
    f("reason", Kind::Str, true),
    f("package_name", Kind::Str, true),
    f("package_sha256", Kind::Str, true),
    f("proposer_id", Kind::Str, true),
    f("electorate_size", Kind::Int, true),
    f("threshold", Kind::Int, true),
    f("status", Kind::Enum(PROPOSAL_STATUS_VALUES), true),
    f("created_at", Kind::Str, true),
    f("decided_at", Kind::Str, false),
    f("schema_version", Kind::Int, true),
];

const PROPOSAL_ELECTORATE: &[Field] = &[
    f("proposal_id", Kind::Str, true),
    f("user_id", Kind::Str, true),
    f("schema_version", Kind::Int, true),
];

const VOTES: &[Field] = &[
    f("proposal_id", Kind::Str, true),
    f("user_id", Kind::Str, true),
    f("ballot", Kind::Enum(BALLOT_VALUES), true),
    f("updated_at", Kind::Str, true),
    f("schema_version", Kind::Int, true),
];

const VOTE_EVENTS: &[Field] = &[
    f("id", Kind::Str, true),
    f("proposal_id", Kind::Str, true),
    f("user_id", Kind::Str, true),
    f("previous_ballot", Kind::Enum(BALLOT_VALUES), false),
    f("new_ballot", Kind::Enum(BALLOT_VALUES), true),
    f("created_at", Kind::Str, true),
    f("schema_version", Kind::Int, true),
];

const CHANGE_LOG: &[Field] = &[
    f("seq", Kind::Int, true),
    f("entity", Kind::Str, true),
    f("entity_id", Kind::Str, true),
    f("op", Kind::Enum(CHANGE_OP_VALUES), true),
    f("payload", Kind::JsonObj, true),
    f("actor_id", Kind::Str, false),
    f("created_at", Kind::Str, true),
];

const SYNC_STATE: &[Field] = &[
    f("id", Kind::Int, true),
    f("cursor", Kind::Int, true),
    f("server_url", Kind::Str, true),
    f("last_sync_at", Kind::Str, false),
    f("cert_fingerprint", Kind::Str, true),
];

const PLUGIN_RECORDS: &[Field] = &[
    f("id", Kind::Str, true),
    f("plugin_id", Kind::Str, true),
    f("version", Kind::Str, true),
    f("author", Kind::Str, true),
    f("devGuideVersion", Kind::Str, true),
    f("status", Kind::Str, true),
    f("installed_at", Kind::Str, true),
    f("uninstalled_at", Kind::Str, false),
];

// ---------------------------------------------------------------------------
// 公开接口
// ---------------------------------------------------------------------------

/// 单记录结构级 schema 校验（§3.3 纯函数）。
///
/// `entity` 取表名：users, sessions, login_events, time_configs, time_slots,
/// schedules, schedule_entry_identities, schedule_entries,
/// schedule_entry_weeks, reflections, schedule_messages, update_proposals,
/// proposal_electorate, votes, vote_events, change_log, sync_state,
/// plugin_records。未知 entity 返回 `UNKNOWN_ENTITY`。
/// 收集全部错误，而非首错即停。
pub fn validate_record(
    entity: &str,
    payload: &Value,
) -> Result<(), Vec<ValidationError>> {
    let (fields, extras): (&[Field], &[fn(&Value, &mut Vec<ValidationError>)]) =
        match entity {
            "users" => (USERS, &[ex_schema_version, ex_username]),
            "sessions" => (SESSIONS, &[ex_schema_version]),
            "login_events" => (LOGIN_EVENTS, &[ex_schema_version]),
            "time_configs" => (TIME_CONFIGS, &[ex_schema_version]),
            "time_slots" => (
                TIME_SLOTS,
                &[ex_schema_version, ex_weekday, ex_slot_no, ex_slot_times],
            ),
            "schedules" => (SCHEDULES, &[ex_schema_version]),
            "schedule_entry_identities" => {
                (SCHEDULE_ENTRY_IDENTITIES, &[ex_schema_version])
            }
            "schedule_entries" => (
                SCHEDULE_ENTRIES,
                &[ex_schema_version, ex_weekday, ex_slot_order],
            ),
            "schedule_entry_weeks" => {
                (SCHEDULE_ENTRY_WEEKS, &[ex_schema_version, ex_week_no])
            }
            "reflections" => (
                REFLECTIONS,
                &[ex_schema_version, ex_reflection_content],
            ),
            "schedule_messages" => (
                SCHEDULE_MESSAGES,
                &[ex_schema_version, ex_message_content, ex_message_consistency],
            ),
            "update_proposals" => {
                (UPDATE_PROPOSALS, &[ex_schema_version, ex_governance_counts])
            }
            "proposal_electorate" => {
                (PROPOSAL_ELECTORATE, &[ex_schema_version])
            }
            "votes" => (VOTES, &[ex_schema_version]),
            "vote_events" => (VOTE_EVENTS, &[ex_schema_version]),
            "change_log" => (CHANGE_LOG, &[ex_change_log_payload]),
            "sync_state" => (SYNC_STATE, &[ex_sync_state_id]),
            "plugin_records" => (PLUGIN_RECORDS, &[]),
            _ => {
                return Err(vec![ValidationError::new(
                    entity,
                    "UNKNOWN_ENTITY",
                    "unknown entity name; expected one of the 18 schema table names",
                )])
            }
        };

    let mut errors = Vec::new();
    let obj = match payload.as_object() {
        Some(o) => o,
        None => {
            errors.push(ValidationError::new(
                "$record",
                "TYPE_ERROR",
                "record payload must be a JSON object",
            ));
            return Err(errors);
        }
    };

    check_fields(fields, obj, &mut errors);
    for extra in extras {
        extra(payload, &mut errors);
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

// ---------------------------------------------------------------------------
// 字段级检查
// ---------------------------------------------------------------------------

fn check_fields(
    fields: &[Field],
    obj: &serde_json::Map<String, Value>,
    errors: &mut Vec<ValidationError>,
) {
    for field in fields {
        match obj.get(field.name) {
            None => {
                if field.required {
                    errors.push(ValidationError::new(
                        field.name,
                        "MISSING_FIELD",
                        "required field is missing",
                    ));
                }
            }
            Some(Value::Null) => {
                if field.required {
                    errors.push(ValidationError::new(
                        field.name,
                        "TYPE_ERROR",
                        "field must not be null",
                    ));
                }
            }
            Some(value) => check_type(field.name, value, field.kind, errors),
        }
    }
}

fn check_type(
    name: &str,
    value: &Value,
    kind: Kind,
    errors: &mut Vec<ValidationError>,
) {
    match kind {
        Kind::Str => {
            if !value.is_string() {
                errors.push(ValidationError::new(
                    name,
                    "TYPE_ERROR",
                    "field must be a string",
                ));
            }
        }
        Kind::Int => {
            if value.as_i64().is_none() {
                errors.push(ValidationError::new(
                    name,
                    "TYPE_ERROR",
                    "field must be an integer",
                ));
            }
        }
        Kind::Real => {
            if value.as_f64().is_none() {
                errors.push(ValidationError::new(
                    name,
                    "TYPE_ERROR",
                    "field must be a number",
                ));
            }
        }
        Kind::Bool => {
            if !value.is_boolean() {
                errors.push(ValidationError::new(
                    name,
                    "TYPE_ERROR",
                    "field must be a boolean (true/false)",
                ));
            }
        }
        Kind::JsonObj => {
            if !value.is_object() {
                errors.push(ValidationError::new(
                    name,
                    "TYPE_ERROR",
                    "field must be a JSON object",
                ));
            }
        }
        Kind::Enum(allowed) => {
            match value.as_str() {
                None => {
                    errors.push(ValidationError::new(
                        name,
                        "TYPE_ERROR",
                        "field must be a string enum value",
                    ));
                }
                Some(s) => {
                    if !allowed.contains(&s) {
                        errors.push(ValidationError::new(
                            name,
                            "INVALID_ENUM",
                            "value is not one of the allowed CHECK values",
                        ));
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 表级附加检查（范围 / 格式 / 一致性；均为纯函数）
// ---------------------------------------------------------------------------

fn get_i64<'a>(payload: &'a Value, name: &str) -> Option<i64> {
    payload.get(name).and_then(Value::as_i64)
}

fn get_str<'a>(payload: &'a Value, name: &str) -> Option<&'a str> {
    payload.get(name).and_then(Value::as_str)
}

/// 共享记录 schema_version 必须 >= 1（类型错误已在字段级报告）。
fn ex_schema_version(payload: &Value, errors: &mut Vec<ValidationError>) {
    if let Some(v) = get_i64(payload, "schema_version") {
        if v < 1 {
            errors.push(ValidationError::new(
                "schema_version",
                "OUT_OF_RANGE",
                "schema_version must be >= 1",
            ));
        }
    }
}

/// username 结构级：非空、<= 64 字符（NFC 规范化完整校验属 identity 模块）。
fn ex_username(payload: &Value, errors: &mut Vec<ValidationError>) {
    if let Some(u) = get_str(payload, "username") {
        let len = u.chars().count();
        if len == 0 {
            errors.push(ValidationError::new(
                "username",
                "OUT_OF_RANGE",
                "username must not be empty",
            ));
        } else if len > 64 {
            errors.push(ValidationError::new(
                "username",
                "OUT_OF_RANGE",
                "username must be at most 64 characters",
            ));
        }
    }
}

/// weekday CHECK(1..=7)，适用于 time_slots 与 schedule_entries。
fn ex_weekday(payload: &Value, errors: &mut Vec<ValidationError>) {
    if let Some(v) = get_i64(payload, "weekday") {
        if !(1..=7).contains(&v) {
            errors.push(ValidationError::new(
                "weekday",
                "OUT_OF_RANGE",
                "weekday must be between 1 and 7",
            ));
        }
    }
}

/// slot_no CHECK(1..=30)，适用于 time_slots。
fn ex_slot_no(payload: &Value, errors: &mut Vec<ValidationError>) {
    if let Some(v) = get_i64(payload, "slot_no") {
        if !(1..=30).contains(&v) {
            errors.push(ValidationError::new(
                "slot_no",
                "OUT_OF_RANGE",
                "slot_no must be between 1 and 30",
            ));
        }
    }
}

/// week_no >= 1，适用于 schedule_entry_weeks。
fn ex_week_no(payload: &Value, errors: &mut Vec<ValidationError>) {
    if let Some(v) = get_i64(payload, "week_no") {
        if v < 1 {
            errors.push(ValidationError::new(
                "week_no",
                "OUT_OF_RANGE",
                "week_no must be >= 1",
            ));
        }
    }
}

/// 零填充 HH:mm 形状校验（小时 00..=23，分钟 00..=59）。
fn is_hhmm(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 5 || b[2] != b':' {
        return false;
    }
    if !(b[0].is_ascii_digit()
        && b[1].is_ascii_digit()
        && b[3].is_ascii_digit()
        && b[4].is_ascii_digit())
    {
        return false;
    }
    let hour = (b[0] - b'0') * 10 + (b[1] - b'0');
    let minute = (b[3] - b'0') * 10 + (b[4] - b'0');
    hour < 24 && minute < 60
}

/// time_slots：start_time/end_time 为 HH:mm，且 CHECK end_time > start_time
/// （零填充 HH:mm 字典序比较即可）。
fn ex_slot_times(payload: &Value, errors: &mut Vec<ValidationError>) {
    let start = get_str(payload, "start_time");
    let end = get_str(payload, "end_time");
    let start_ok = start.map(is_hhmm).unwrap_or(true);
    let end_ok = end.map(is_hhmm).unwrap_or(true);
    if let Some(s) = start {
        if !is_hhmm(s) {
            errors.push(ValidationError::new(
                "start_time",
                "INVALID_FORMAT",
                "start_time must be zero-padded HH:mm",
            ));
        }
    }
    if let Some(e) = end {
        if !is_hhmm(e) {
            errors.push(ValidationError::new(
                "end_time",
                "INVALID_FORMAT",
                "end_time must be zero-padded HH:mm",
            ));
        }
    }
    if start_ok && end_ok {
        if let (Some(s), Some(e)) = (start, end) {
            if e <= s {
                errors.push(ValidationError::new(
                    "end_time",
                    "CONSTRAINT_VIOLATION",
                    "end_time must be later than start_time",
                ));
            }
        }
    }
}

/// schedule_entries：CHECK start_slot_no <= end_slot_no；节次号 1..=30（与 time_slots.slot_no 一致）。
fn ex_slot_order(payload: &Value, errors: &mut Vec<ValidationError>) {
    let start = get_i64(payload, "start_slot_no");
    let end = get_i64(payload, "end_slot_no");
    for (field, v) in [("start_slot_no", start), ("end_slot_no", end)] {
        if let Some(n) = v {
            if !(1..=30).contains(&n) {
                errors.push(ValidationError::new(
                    field,
                    "OUT_OF_RANGE",
                    "slot number must be within 1..=30",
                ));
            }
        }
    }
    if let (Some(s), Some(e)) = (start, end) {
        if s > e {
            errors.push(ValidationError::new(
                "end_slot_no",
                "CONSTRAINT_VIOLATION",
                "end_slot_no must be greater than or equal to start_slot_no",
            ));
        }
    }
}

/// reflections.content：1..=2000 个 Unicode 字符。
fn ex_reflection_content(payload: &Value, errors: &mut Vec<ValidationError>) {
    if let Some(c) = get_str(payload, "content") {
        let len = c.chars().count();
        if !(1..=2000).contains(&len) {
            errors.push(ValidationError::new(
                "content",
                "OUT_OF_RANGE",
                "reflections.content must be 1 to 2000 characters",
            ));
        }
    }
}

/// schedule_messages.content：1..=500 个 Unicode 字符。
fn ex_message_content(payload: &Value, errors: &mut Vec<ValidationError>) {
    if let Some(c) = get_str(payload, "content") {
        let len = c.chars().count();
        if !(1..=500).contains(&len) {
            errors.push(ValidationError::new(
                "content",
                "OUT_OF_RANGE",
                "schedule_messages.content must be 1 to 500 characters",
            ));
        }
    }
}

/// schedule_messages 内部一致性（单记录部分）：
/// - target_type entry/reflection → parent_message_id 为 null 且 depth = 0；
/// - target_type message → parent_message_id 非 null 且 depth >= 1。
/// （"depth = parent.depth + 1" 与父子同 logical_entry_id/entry_date
///   属跨记录不变量，由讨论模块写路径强制。）
fn ex_message_consistency(
    payload: &Value,
    errors: &mut Vec<ValidationError>,
) {
    let target_type = get_str(payload, "target_type");
    let depth = get_i64(payload, "depth");
    if let Some(d) = depth {
        if d < 0 {
            errors.push(ValidationError::new(
                "depth",
                "OUT_OF_RANGE",
                "depth must be >= 0",
            ));
        }
    }
    match target_type {
        Some("entry") | Some("reflection") => {
            let obj = match payload.as_object() {
                Some(o) => o,
                None => return,
            };
            match obj.get("parent_message_id") {
                None | Some(Value::Null) => {}
                Some(_) => errors.push(ValidationError::new(
                    "parent_message_id",
                    "CONSTRAINT_VIOLATION",
                    "parent_message_id must be null when target_type is entry or reflection",
                )),
            }
            if let Some(d) = depth {
                if d != 0 {
                    errors.push(ValidationError::new(
                        "depth",
                        "CONSTRAINT_VIOLATION",
                        "depth must be 0 when target_type is entry or reflection",
                    ));
                }
            }
        }
        Some("message") => {
            let obj = match payload.as_object() {
                Some(o) => o,
                None => return,
            };
            match obj.get("parent_message_id") {
                None | Some(Value::Null) => errors.push(ValidationError::new(
                    "parent_message_id",
                    "CONSTRAINT_VIOLATION",
                    "parent_message_id is required when target_type is message",
                )),
                Some(_) => {}
            }
            if let Some(d) = depth {
                if d < 1 {
                    errors.push(ValidationError::new(
                        "depth",
                        "CONSTRAINT_VIOLATION",
                        "depth must be >= 1 when target_type is message",
                    ));
                }
            }
        }
        _ => {}
    }
}

/// update_proposals：electorate_size >= 1、threshold >= 1。
fn ex_governance_counts(payload: &Value, errors: &mut Vec<ValidationError>) {
    if let Some(v) = get_i64(payload, "electorate_size") {
        if v < 1 {
            errors.push(ValidationError::new(
                "electorate_size",
                "OUT_OF_RANGE",
                "electorate_size must be >= 1",
            ));
        }
    }
    if let Some(v) = get_i64(payload, "threshold") {
        if v < 1 {
            errors.push(ValidationError::new(
                "threshold",
                "OUT_OF_RANGE",
                "threshold must be >= 1",
            ));
        }
    }
}

/// change_log：表本身无 schema_version 列，其 payload 内含
/// schema_version 且必须 >= 1。
fn ex_change_log_payload(payload: &Value, errors: &mut Vec<ValidationError>) {
    let inner = match payload.get("payload") {
        Some(v) if v.is_object() => v,
        _ => return, // 缺失/类型错误已在字段级报告
    };
    match inner.get("schema_version") {
        None => errors.push(ValidationError::new(
            "payload.schema_version",
            "MISSING_FIELD",
            "change_log payload must embed schema_version",
        )),
        Some(v) => match v.as_i64() {
            Some(n) => {
                if n < 1 {
                    errors.push(ValidationError::new(
                        "payload.schema_version",
                        "OUT_OF_RANGE",
                        "payload schema_version must be >= 1",
                    ));
                }
            }
            None => errors.push(ValidationError::new(
                "payload.schema_version",
                "TYPE_ERROR",
                "payload schema_version must be an integer",
            )),
        },
    }
}

/// sync_state：单行表 CHECK(id = 1)。
fn ex_sync_state_id(payload: &Value, errors: &mut Vec<ValidationError>) {
    if let Some(id) = get_i64(payload, "id") {
        if id != 1 {
            errors.push(ValidationError::new(
                "id",
                "CONSTRAINT_VIOLATION",
                "sync_state is a single-row table; id must be 1",
            ));
        }
    }
}
