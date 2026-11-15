//! SPEC-3.0 §4.5 课表写路径 —— 时间配置 + 课表草稿/发布/版本。
//!
//! 写模式（§5.4）：单事务内 core 校验 → 业务写入 → 追加 change_log；
//! 写操作读取 `Idempotency-Key` 头做 (user_id, key) 去重，命中返回首次结果。
//! 乐观锁：发布携带 expectedBaseVersion，不匹配 → 409 SCHEDULE_VERSION_CONFLICT。
//! 业务规则一律调 core 纯函数（time::validate_time_config / clone_time_config /
//! resolve_entry_interval、validate::validate_record、discussion::
//! analyze_discussion_impact / propose_entry_mappings）。
//!
//! ADR-MAIN-17（修订）：/time-configs 不提供 DELETE，修改一律克隆新版本
//! （配置创建即同步，原地换集需 change_log delete，违反 §5.5）。
//! ADR-MAIN-19：change_log delete op 仅限草稿场景（草稿放弃、草稿条目
//! 教学周换集/移除）——草稿只同步所有者本人，公共实体永不 delete。

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::Json;
use axum::Router;
use rusqlite::{params, Connection};
use sched_core::discussion::{
    analyze_discussion_impact, propose_entry_mappings, EntryMappingCandidate, ImpactAnalysisInput,
    ImpactAnalysisReport,
};
use sched_core::time::{clone_time_config, resolve_entry_interval, validate_time_config};
use sched_core::types::{
    Reflection, ScheduleEntry, ScheduleEntryWeek, ScheduleMessage, TimeConfig, TimeSlot,
    SCHEMA_VERSION,
};
use sched_core::validate::{validate_record, ValidationError};
use serde_json::{json, Value};
use std::collections::BTreeSet;

use crate::auth::AuthUser;
use crate::db;
use crate::error::ApiError;
use crate::state::AppState;

type R<T> = Result<T, ApiError>;

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

fn sql_err(e: rusqlite::Error) -> ApiError {
    if let rusqlite::Error::SqliteFailure(f, Some(msg)) = &e {
        if f.code == rusqlite::ErrorCode::ConstraintViolation {
            return ApiError::validation(vec![vfield(
                "$record",
                "CONSTRAINT_VIOLATION",
                msg.clone(),
            )]);
        }
    }
    tracing::warn!(error = %e, "db error");
    ApiError::internal()
}

fn internal() -> ApiError {
    ApiError::internal()
}

fn vfield(field: &str, code: &str, message: impl Into<String>) -> ValidationError {
    ValidationError {
        field: field.to_string(),
        code: code.to_string(),
        message: message.into(),
    }
}

fn lock(state: &AppState) -> R<std::sync::MutexGuard<'_, Connection>> {
    state.db.lock().map_err(|_| internal())
}

fn q_rows(conn: &Connection, sql: &str, ps: &[&dyn rusqlite::ToSql]) -> R<Vec<Value>> {
    db::rows_to_json(conn, sql, ps).map_err(sql_err)
}

fn q_one(conn: &Connection, sql: &str, ps: &[&dyn rusqlite::ToSql]) -> R<Option<Value>> {
    db::row_to_json_opt(conn, sql, ps).map_err(sql_err)
}

fn q_count(conn: &Connection, sql: &str, ps: &[&dyn rusqlite::ToSql]) -> R<i64> {
    let mut stmt = conn.prepare(sql).map_err(sql_err)?;
    let mut rows = stmt.query(ps).map_err(sql_err)?;
    let row = rows.next().map_err(sql_err)?.ok_or_else(internal)?;
    row.get(0).map_err(sql_err)
}

fn typed<T: serde::de::DeserializeOwned>(v: Value) -> R<T> {
    serde_json::from_value(v).map_err(|e| {
        tracing::warn!(error = %e, "row->type mismatch");
        internal()
    })
}

/// schema 结构级校验（§5.4：服务器重新执行全部不变量校验）。
fn check_record(entity: &str, rec: &Value) -> R<()> {
    validate_record(entity, rec).map_err(ApiError::validation)
}

fn uid() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn now() -> String {
    db::now_utc()
}

// 记录字段访问器（rusqlite 未启用 serde_json feature，绑定用具体类型）
fn fs<'a>(rec: &'a Value, f: &str) -> String {
    rec[f].as_str().unwrap_or_default().to_string()
}
fn fo(rec: &Value, f: &str) -> Option<String> {
    rec[f].as_str().map(|s| s.to_string())
}
fn fi(rec: &Value, f: &str) -> i64 {
    rec[f].as_i64().unwrap_or(0)
}
fn fof(rec: &Value, f: &str) -> Option<f64> {
    rec[f].as_f64()
}

// ---------------------------------------------------------------------------
// 幂等（§5.4，ADR-MAIN-10）
// ---------------------------------------------------------------------------

fn idem_key(headers: &HeaderMap) -> Option<String> {
    headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn reply(status: u16, body: Value) -> Response {
    let code = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    (code, Json(body)).into_response()
}

fn replay(stored: &str) -> R<Response> {
    let v: Value = serde_json::from_str(stored).map_err(|_| internal())?;
    let status = v["status"].as_u64().unwrap_or(200) as u16;
    Ok(reply(status, v["body"].clone()))
}

/// 写路径统一封装：单事务 + 幂等查/存 + commit；Err 时事务回滚（不落幂等记录）。
fn write_tx<F>(state: &AppState, user: &AuthUser, headers: &HeaderMap, f: F) -> R<Response>
where
    F: FnOnce(&Connection) -> R<(u16, Value)>,
{
    let dbh = lock(state)?;
    let tx = dbh.unchecked_transaction().map_err(sql_err)?;
    let key = idem_key(headers);
    if let Some(k) = &key {
        if let Some(hit) = db::idempotency_lookup(&tx, &user.id, k).map_err(sql_err)? {
            return replay(&hit); // 重复请求返回首次结果，不重复业务写入
        }
    }
    let (status, body) = f(&tx)?;
    if let Some(k) = &key {
        db::idempotency_store(
            &tx,
            &user.id,
            k,
            &json!({ "status": status, "body": body }).to_string(),
        )
        .map_err(sql_err)?;
    }
    tx.commit().map_err(sql_err)?;
    Ok(reply(status, body))
}

// ---------------------------------------------------------------------------
// change_log
// ---------------------------------------------------------------------------

fn log_upsert(conn: &Connection, entity: &str, rec: &Value, actor: &str) -> R<()> {
    let entity_id = if rec.get("id").is_some() { fs(rec, "id") } else { fs(rec, "entry_id") };
    db::append_change_log(conn, entity, &entity_id, "upsert", rec, Some(actor)).map_err(sql_err)?;
    Ok(())
}

fn log_delete(conn: &Connection, entity: &str, entity_id: &str, rec: &Value, actor: &str) -> R<()> {
    let mut payload = rec.clone();
    if let Some(o) = payload.as_object_mut() {
        o.insert("schema_version".into(), json!(SCHEMA_VERSION));
    }
    db::append_change_log(conn, entity, entity_id, "delete", &payload, Some(actor)).map_err(sql_err)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 行读取辅助
// ---------------------------------------------------------------------------

fn config_row(conn: &Connection, id: &str) -> R<Value> {
    q_one(conn, "SELECT * FROM time_configs WHERE id = ?1", &[&id.to_string()])?
        .ok_or_else(ApiError::not_found)
}

fn slots_of_config(conn: &Connection, config_id: &str) -> R<Vec<Value>> {
    q_rows(
        conn,
        "SELECT * FROM time_slots WHERE config_id = ?1 ORDER BY weekday, slot_no",
        &[&config_id.to_string()],
    )
}

fn slots_typed(conn: &Connection, config_id: &str) -> R<Vec<TimeSlot>> {
    slots_of_config(conn, config_id)?
        .into_iter()
        .map(typed::<TimeSlot>)
        .collect()
}

fn schedule_row(conn: &Connection, id: &str) -> R<Value> {
    q_one(conn, "SELECT * FROM schedules WHERE id = ?1", &[&id.to_string()])?
        .ok_or_else(ApiError::not_found)
}

fn entries_json(conn: &Connection, schedule_id: &str) -> R<Vec<Value>> {
    let rows = q_rows(
        conn,
        "SELECT * FROM schedule_entries WHERE schedule_id = ?1 ORDER BY weekday, start_slot_no",
        &[&schedule_id.to_string()],
    )?;
    let mut out = Vec::with_capacity(rows.len());
    for mut r in rows {
        let eid = fs(&r, "id");
        let weeks = q_rows(
            conn,
            "SELECT week_no FROM schedule_entry_weeks WHERE entry_id = ?1 ORDER BY week_no",
            &[&eid],
        )?;
        r["weeks"] = json!(weeks.into_iter().map(|w| w["week_no"].clone()).collect::<Vec<_>>());
        out.push(r);
    }
    Ok(out)
}

fn entries_typed(conn: &Connection, schedule_id: &str) -> R<Vec<ScheduleEntry>> {
    entries_json(conn, schedule_id)?
        .into_iter()
        .map(typed::<ScheduleEntry>)
        .collect()
}

fn weeks_i64(conn: &Connection, entry_id: &str) -> R<Vec<i64>> {
    Ok(q_rows(
        conn,
        "SELECT week_no FROM schedule_entry_weeks WHERE entry_id = ?1 ORDER BY week_no",
        &[&entry_id.to_string()],
    )?
    .into_iter()
    .filter_map(|w| w["week_no"].as_i64())
    .collect())
}

fn weeks_typed_for(conn: &Connection, entry_ids: &[String]) -> R<Vec<ScheduleEntryWeek>> {
    let mut out = Vec::new();
    for id in entry_ids {
        out.extend(weeks_i64(conn, id)?.into_iter().map(|w| ScheduleEntryWeek {
            entry_id: id.clone(),
            week_no: w,
            schema_version: SCHEMA_VERSION,
        }));
    }
    Ok(out)
}

fn current_published(conn: &Connection, owner: &str, term: &str) -> R<Option<Value>> {
    q_one(
        conn,
        "SELECT * FROM schedules WHERE owner_id = ?1 AND term_name = ?2 AND status = 'published' AND is_current = 1",
        &[&owner.to_string(), &term.to_string()],
    )
}

fn is_owner(sch: &Value, user: &AuthUser) -> bool {
    sch["owner_id"].as_str() == Some(user.id.as_str())
}

/// 可见性：草稿仅所有者（他人 404）；已发布/归档可读（§5.5）。
fn visible_schedule(conn: &Connection, id: &str, user: &AuthUser) -> R<Value> {
    let sch = schedule_row(conn, id)?;
    if !is_owner(&sch, user) && sch["status"].as_str() == Some("draft") {
        return Err(ApiError::not_found());
    }
    Ok(sch)
}

fn schedule_detail(conn: &Connection, schedule_id: &str) -> R<Value> {
    Ok(json!({
        "schedule": schedule_row(conn, schedule_id)?,
        "entries": entries_json(conn, schedule_id)?
    }))
}

// ---------------------------------------------------------------------------
// 输入解析
// ---------------------------------------------------------------------------

fn require_obj(v: &Value) -> R<()> {
    if v.is_object() {
        Ok(())
    } else {
        Err(ApiError::validation(vec![vfield("$record", "TYPE_ERROR", "body must be a JSON object")]))
    }
}

/// {weekday,slot_no,label,start_time,end_time} → TimeSlot（id/config_id 调用方注入）。
fn parse_slot(src: &Value) -> R<TimeSlot> {
    let mut errs = vec![];
    let weekday = src.get("weekday").and_then(Value::as_i64);
    let slot_no = src.get("slot_no").and_then(Value::as_i64);
    let label = src.get("label").and_then(Value::as_str);
    let start_time = src.get("start_time").and_then(Value::as_str);
    let end_time = src.get("end_time").and_then(Value::as_str);
    for (name, present) in [
        ("weekday", weekday.is_some()),
        ("slot_no", slot_no.is_some()),
        ("label", label.is_some()),
        ("start_time", start_time.is_some()),
        ("end_time", end_time.is_some()),
    ] {
        if !present {
            errs.push(vfield(name, "MISSING_FIELD", format!("required field is missing: {name}")));
        }
    }
    if !errs.is_empty() {
        return Err(ApiError::validation(errs));
    }
    Ok(TimeSlot {
        id: String::new(),
        config_id: String::new(),
        weekday: weekday.unwrap(),
        slot_no: slot_no.unwrap(),
        label: label.unwrap().to_string(),
        start_time: start_time.unwrap().to_string(),
        end_time: end_time.unwrap().to_string(),
        schema_version: SCHEMA_VERSION,
    })
}

fn slot_record(s: &TimeSlot) -> Value {
    json!({
        "id": s.id, "config_id": s.config_id, "weekday": s.weekday, "slot_no": s.slot_no,
        "label": s.label, "start_time": s.start_time, "end_time": s.end_time,
        "schema_version": s.schema_version
    })
}

fn parse_slots(arr: Option<&Value>) -> R<Vec<TimeSlot>> {
    match arr {
        Some(Value::Array(list)) => list.iter().map(parse_slot).collect(),
        Some(_) => Err(ApiError::validation(vec![vfield("slots", "TYPE_ERROR", "slots must be an array")])),
        None => Err(ApiError::validation(vec![vfield("slots", "MISSING_FIELD", "slots is required")])),
    }
}

/// core validate_time_config 全量错误 → 400 VALIDATION_ERROR。
fn validate_slots(slots: &[TimeSlot]) -> R<()> {
    let errors = validate_time_config(slots);
    if errors.is_empty() {
        Ok(())
    } else {
        Err(ApiError::validation(errors))
    }
}

struct EntryInput {
    weekday: i64,
    start_slot_no: i64,
    end_slot_no: i64,
    course_name: String,
    teacher: Option<String>,
    location: Option<String>,
    confidence: Option<f64>,
    extras: Option<String>,
    weeks: Vec<i64>,
}

fn parse_weeks(v: &Value) -> R<Vec<i64>> {
    let mut errs = vec![];
    let mut ws = Vec::new();
    match v.as_array() {
        Some(arr) => {
            for w in arr {
                match w.as_i64() {
                    Some(n) if n >= 1 => ws.push(n),
                    Some(n) => errs.push(vfield("weeks", "OUT_OF_RANGE", format!("week_no must be >= 1, got {n}"))),
                    None => errs.push(vfield("weeks", "TYPE_ERROR", "weeks entries must be integers >= 1")),
                }
            }
        }
        None => errs.push(vfield("weeks", "TYPE_ERROR", "weeks must be an array of integers")),
    }
    if !errs.is_empty() {
        return Err(ApiError::validation(errs));
    }
    ws.sort_unstable();
    ws.dedup();
    Ok(ws)
}

fn parse_entry_input(src: &Value, weeks_required: bool) -> R<EntryInput> {
    let mut errs = vec![];
    let weekday = src.get("weekday").and_then(Value::as_i64);
    let start_slot_no = src.get("start_slot_no").and_then(Value::as_i64);
    let end_slot_no = src.get("end_slot_no").and_then(Value::as_i64);
    let course_name = src.get("course_name").and_then(Value::as_str);
    if weekday.is_none() { errs.push(vfield("weekday", "MISSING_FIELD", "required field is missing: weekday")); }
    if start_slot_no.is_none() { errs.push(vfield("start_slot_no", "MISSING_FIELD", "required field is missing: start_slot_no")); }
    if end_slot_no.is_none() { errs.push(vfield("end_slot_no", "MISSING_FIELD", "required field is missing: end_slot_no")); }
    match course_name {
        None => errs.push(vfield("course_name", "MISSING_FIELD", "required field is missing: course_name")),
        Some(s) if s.is_empty() => errs.push(vfield("course_name", "OUT_OF_RANGE", "course_name must not be empty")),
        _ => {}
    }
    let weeks = match src.get("weeks") {
        Some(v) => parse_weeks(v)?,
        None => {
            if weeks_required {
                errs.push(vfield("weeks", "MISSING_FIELD", "required field is missing: weeks"));
            }
            vec![]
        }
    };
    // extras 是插件定义的 JSON 文本，服务器不解释内容，只限制体积（防止单条把库撑爆）。
    let extras = match src.get("extras") {
        Some(Value::String(s)) if s.len() > 8192 => {
            errs.push(vfield("extras", "OUT_OF_RANGE", "extras must be at most 8192 bytes"));
            None
        }
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Null) | None => None,
        Some(_) => {
            errs.push(vfield("extras", "TYPE_ERROR", "extras must be a JSON string or null"));
            None
        }
    };
    if !errs.is_empty() {
        return Err(ApiError::validation(errs));
    }
    Ok(EntryInput {
        weekday: weekday.unwrap(),
        start_slot_no: start_slot_no.unwrap(),
        end_slot_no: end_slot_no.unwrap(),
        course_name: course_name.unwrap().to_string(),
        teacher: src.get("teacher").and_then(Value::as_str).map(|s| s.to_string()),
        location: src.get("location").and_then(Value::as_str).map(|s| s.to_string()),
        confidence: src.get("confidence").and_then(Value::as_f64),
        extras,
        weeks,
    })
}

fn entry_record(entry_id: &str, logical_id: &str, schedule_id: &str, ei: &EntryInput, created_at: &str, updated_at: &str) -> Value {
    json!({
        "id": entry_id, "logical_entry_id": logical_id, "schedule_id": schedule_id,
        "weekday": ei.weekday, "start_slot_no": ei.start_slot_no, "end_slot_no": ei.end_slot_no,
        "course_name": ei.course_name, "teacher": ei.teacher, "location": ei.location,
        "confidence": ei.confidence,
        "extras": ei.extras,
        "created_at": created_at, "updated_at": updated_at, "schema_version": SCHEMA_VERSION
    })
}

/// 条目语义校验：节次在时间配置中有定义（core resolve_entry_interval）；
/// 教学周落在 1..=total_weeks。
fn check_entry_semantics(ei: &EntryInput, total_weeks: i64, slots: &[TimeSlot]) -> R<()> {
    let mut errs = vec![];
    let probe = ScheduleEntry {
        id: "probe".into(),
        logical_entry_id: "probe".into(),
        schedule_id: "probe".into(),
        weekday: ei.weekday,
        start_slot_no: ei.start_slot_no,
        end_slot_no: ei.end_slot_no,
        course_name: ei.course_name.clone(),
        teacher: ei.teacher.clone(),
        location: ei.location.clone(),
        confidence: ei.confidence,
        extras: ei.extras.clone(),
        created_at: String::new(),
        updated_at: String::new(),
        schema_version: SCHEMA_VERSION,
    };
    if !slots.is_empty() && resolve_entry_interval(&probe, slots).is_none() {
        errs.push(vfield(
            "$record",
            "CONSTRAINT_VIOLATION",
            format!(
                "entry '{}' references weekday {} slots {}..{} not fully defined in the time config",
                ei.course_name, ei.weekday, ei.start_slot_no, ei.end_slot_no
            ),
        ));
    }
    for w in &ei.weeks {
        if *w < 1 || *w > total_weeks {
            errs.push(vfield("weeks", "OUT_OF_RANGE", format!("week_no {w} out of range 1..={total_weeks}")));
        }
    }
    if !errs.is_empty() {
        return Err(ApiError::validation(errs));
    }
    Ok(())
}

fn insert_identity(conn: &Connection, id: &str, owner: &str, term: &str, actor: &str) -> R<()> {
    let created = now();
    let rec = json!({
        "id": id, "owner_id": owner, "term_key": term,
        "created_at": created, "retired_at": Value::Null, "schema_version": SCHEMA_VERSION
    });
    check_record("schedule_entry_identities", &rec)?;
    conn.execute(
        "INSERT INTO schedule_entry_identities (id, owner_id, term_key, created_at, schema_version) VALUES (?1,?2,?3,?4,?5)",
        params![id, owner, term, created, SCHEMA_VERSION],
    )
    .map_err(sql_err)?;
    log_upsert(conn, "schedule_entry_identities", &rec, actor)?;
    Ok(())
}

fn insert_entry_rows(conn: &Connection, rec: &Value, weeks: &[i64], actor: &str) -> R<()> {
    check_record("schedule_entries", rec)?;
    let (eid, lid, sid) = (fs(rec, "id"), fs(rec, "logical_entry_id"), fs(rec, "schedule_id"));
    let (created, updated) = (fs(rec, "created_at"), fs(rec, "updated_at"));
    conn.execute(
        "INSERT INTO schedule_entries (id, logical_entry_id, schedule_id, weekday, start_slot_no, end_slot_no, course_name, teacher, location, confidence, extras, created_at, updated_at, schema_version)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
        params![
            eid, lid, sid, fi(rec, "weekday"), fi(rec, "start_slot_no"), fi(rec, "end_slot_no"),
            fs(rec, "course_name"), fo(rec, "teacher"), fo(rec, "location"), fof(rec, "confidence"),
            fo(rec, "extras"), created, updated, SCHEMA_VERSION
        ],
    )
    .map_err(sql_err)?;
    log_upsert(conn, "schedule_entries", rec, actor)?;
    for w in weeks {
        let wrec = json!({"entry_id": eid, "week_no": w, "schema_version": SCHEMA_VERSION});
        check_record("schedule_entry_weeks", &wrec)?;
        conn.execute(
            "INSERT INTO schedule_entry_weeks (entry_id, week_no, schema_version) VALUES (?1,?2,?3)",
            params![eid, w, SCHEMA_VERSION],
        )
        .map_err(sql_err)?;
        log_upsert(conn, "schedule_entry_weeks", &wrec, actor)?;
    }
    Ok(())
}

fn valid_iso_date(s: &str) -> bool {
    chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok()
}

// ---------------------------------------------------------------------------
// /time-configs
// ---------------------------------------------------------------------------

async fn list_configs(State(state): State<AppState>, user: AuthUser) -> R<Response> {
    let dbh = lock(&state)?;
    let items = q_rows(
        &dbh,
        "SELECT * FROM time_configs WHERE user_id = ?1 ORDER BY name, version",
        &[&user.id],
    )?;
    Ok(reply(200, json!({ "configs": items })))
}

async fn create_config(
    State(state): State<AppState>,
    user: AuthUser,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> R<Response> {
    require_obj(&body)?;
    write_tx(&state, &user, &headers, |conn| {
        let name = body["name"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| ApiError::validation(vec![vfield("name", "MISSING_FIELD", "name is required and must be non-empty")]))?;
        let mut slots = parse_slots(body.get("slots"))?;
        validate_slots(&slots)?;

        let dup: i64 = q_count(
            conn,
            "SELECT COUNT(*) FROM time_configs WHERE user_id = ?1 AND name = ?2 AND version = 1",
            &[&user.id, &name.to_string()],
        )?;
        if dup > 0 {
            return Err(ApiError::validation(vec![vfield(
                "name",
                "CONSTRAINT_VIOLATION",
                format!("time config '{name}' already exists at version 1; use PUT to update"),
            )]));
        }
        let config_id = uid();
        for s in &mut slots {
            s.id = uid();
            s.config_id = config_id.clone();
        }
        let created = now();
        let crec = json!({
            "id": config_id, "user_id": user.id, "name": name, "version": 1,
            "created_at": created, "schema_version": SCHEMA_VERSION
        });
        check_record("time_configs", &crec)?;
        conn.execute(
            "INSERT INTO time_configs (id, user_id, name, version, created_at, schema_version) VALUES (?1,?2,?3,?4,?5,?6)",
            params![config_id, user.id, name, 1i64, created, SCHEMA_VERSION],
        )
        .map_err(sql_err)?;
        log_upsert(conn, "time_configs", &crec, &user.id)?;
        let mut srecs = Vec::with_capacity(slots.len());
        for s in &slots {
            let srec = slot_record(s);
            check_record("time_slots", &srec)?;
            conn.execute(
                "INSERT INTO time_slots (id, config_id, weekday, slot_no, label, start_time, end_time, schema_version) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                params![s.id, s.config_id, s.weekday, s.slot_no, s.label, s.start_time, s.end_time, SCHEMA_VERSION],
            )
            .map_err(sql_err)?;
            log_upsert(conn, "time_slots", &srec, &user.id)?;
            srecs.push(srec);
        }
        Ok((201, json!({ "config": crec, "slots": srecs })))
    })
}

async fn get_config(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> R<Response> {
    // 数据公开：已登录用户可读任意配置（配置创建即同步、不可删除，ADR-MAIN-17）
    let _ = &user;
    let dbh = lock(&state)?;
    let cfg = config_row(&dbh, &id)?;
    let slots = slots_of_config(&dbh, &id)?;
    Ok(reply(200, json!({ "config": cfg, "slots": slots })))
}

async fn update_config(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> R<Response> {
    require_obj(&body)?;
    write_tx(&state, &user, &headers, |conn| {
        let cfg = config_row(conn, &id)?;
        if cfg["user_id"].as_str() != Some(user.id.as_str()) {
            return Err(ApiError::permission_denied());
        }
        let name: String = match body.get("name") {
            Some(v) => v.as_str().filter(|s| !s.is_empty()).ok_or_else(|| {
                ApiError::validation(vec![vfield("name", "TYPE_ERROR", "name must be a non-empty string")])
            })?.to_string(),
            None => cfg["name"].as_str().unwrap_or_default().to_string(),
        };
        let mut slots = parse_slots(body.get("slots"))?;
        validate_slots(&slots)?;

        // ADR-MAIN-17（修订）：配置修改一律克隆新版本（无论是否被引用）——
        // 配置创建即同步，原地节次换集需要 change_log delete，违反 §5.5
        // （delete 仅限草稿场景）。克隆同时落实 §6.2 历史课表不受影响。
        {
            let new_config_id = uid();
            let mut new_version: i64 = fi(&cfg, "version") + 1;
            loop {
                let taken: i64 = q_count(
                    conn,
                    "SELECT COUNT(*) FROM time_configs WHERE user_id = ?1 AND name = ?2 AND version = ?3",
                    &[&user.id, &name.to_string(), &new_version],
                )?;
                if taken == 0 {
                    break;
                }
                new_version += 1;
            }
            for s in &mut slots {
                s.config_id = new_config_id.clone();
                s.id = uid();
            }
            let old_tc: TimeConfig = typed(cfg)?;
            let slot_ids: Vec<String> = slots.iter().map(|s| s.id.clone()).collect();
            let (mut ncfg, nslots) =
                clone_time_config(&old_tc, &slots, &new_config_id, new_version, &slot_ids, &now());
            ncfg.name = name.to_string();
            let ncrec = json!({
                "id": ncfg.id, "user_id": ncfg.user_id, "name": ncfg.name,
                "version": ncfg.version, "created_at": ncfg.created_at,
                "schema_version": ncfg.schema_version
            });
            check_record("time_configs", &ncrec)?;
            conn.execute(
                "INSERT INTO time_configs (id, user_id, name, version, created_at, schema_version) VALUES (?1,?2,?3,?4,?5,?6)",
                params![ncfg.id, ncfg.user_id, ncfg.name, ncfg.version, ncfg.created_at, SCHEMA_VERSION],
            )
            .map_err(sql_err)?;
            log_upsert(conn, "time_configs", &ncrec, &user.id)?;
            let mut srecs = Vec::new();
            for s in &nslots {
                let srec = slot_record(s);
                check_record("time_slots", &srec)?;
                conn.execute(
                    "INSERT INTO time_slots (id, config_id, weekday, slot_no, label, start_time, end_time, schema_version) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                    params![s.id, s.config_id, s.weekday, s.slot_no, s.label, s.start_time, s.end_time, SCHEMA_VERSION],
                )
                .map_err(sql_err)?;
                log_upsert(conn, "time_slots", &srec, &user.id)?;
                srecs.push(srec);
            }
            return Ok((200, json!({ "config": ncrec, "slots": srecs, "cloned": true })));
        }
    })
}

// ---------------------------------------------------------------------------
// /schedules
// ---------------------------------------------------------------------------

async fn list_schedules(State(state): State<AppState>, user: AuthUser) -> R<Response> {
    let dbh = lock(&state)?;
    // 已发布全员可见 + 本人草稿（§5.5 草稿只同步所有者）
    let items = q_rows(
        &dbh,
        "SELECT * FROM schedules WHERE status = 'published' OR (owner_id = ?1 AND status = 'draft') ORDER BY created_at",
        &[&user.id],
    )?;
    Ok(reply(200, json!({ "schedules": items })))
}

async fn create_schedule(
    State(state): State<AppState>,
    user: AuthUser,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> R<Response> {
    require_obj(&body)?;
    write_tx(&state, &user, &headers, |conn| {
        let mut errs = vec![];
        let term_name = body.get("term_name").and_then(Value::as_str).filter(|s| !s.is_empty());
        let term_start_date = body.get("term_start_date").and_then(Value::as_str);
        let term_end_date = body.get("term_end_date").and_then(Value::as_str);
        let total_weeks = body.get("total_weeks").and_then(Value::as_i64);
        let time_config_id = body.get("time_config_id").and_then(Value::as_str).filter(|s| !s.is_empty());
        if term_name.is_none() { errs.push(vfield("term_name", "MISSING_FIELD", "required field is missing: term_name")); }
        let mut date_ok = |f: &str, v: Option<&str>| -> bool {
            match v {
                Some(s) if valid_iso_date(s) => true,
                Some(s) => { errs.push(vfield(f, "INVALID_FORMAT", format!("{f} must be YYYY-MM-DD, got '{s}'"))); false }
                None => { errs.push(vfield(f, "MISSING_FIELD", format!("required field is missing: {f}"))); false }
            }
        };
        let s_ok = date_ok("term_start_date", term_start_date);
        let e_ok = date_ok("term_end_date", term_end_date);
        match total_weeks {
            Some(n) if n >= 1 => {}
            Some(n) => errs.push(vfield("total_weeks", "OUT_OF_RANGE", format!("total_weeks must be >= 1, got {n}"))),
            None => errs.push(vfield("total_weeks", "MISSING_FIELD", "required field is missing: total_weeks")),
        }
        if s_ok && e_ok && term_end_date.unwrap() < term_start_date.unwrap() {
            errs.push(vfield("term_end_date", "CONSTRAINT_VIOLATION", "term_end_date must not precede term_start_date"));
        }
        let entries_arr: Vec<Value> = body.get("entries").and_then(Value::as_array).cloned().unwrap_or_default();
        if !errs.is_empty() {
            return Err(ApiError::validation(errs));
        }
        let (term_name, term_start_date, term_end_date) =
            (term_name.unwrap(), term_start_date.unwrap(), term_end_date.unwrap());
        let (total_weeks, time_config_id) = (total_weeks.unwrap(), time_config_id.map(str::to_string));
        // 无作息：只校验节次自身范围（1..=30、start<=end），不做时间配置解析。
        let cfg_slots = match time_config_id.as_deref() {
            Some(cid) => {
                config_row(conn, cid)?;
                slots_typed(conn, cid)?
            }
            None => Vec::new(),
        };

        // ADR-MAIN-20：新草稿版本 = 同 (owner, term_name) 最大版本 + 1，
        // 避免与既有发布版本并列（revisions 排序与乐观锁基线唯一）。
        let base_version: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schedules WHERE owner_id = ?1 AND term_name = ?2",
                params![user.id, term_name],
                |r| r.get(0),
            )
            .map_err(sql_err)?;
        let draft_version = base_version + 1;
        let schedule_id = uid();
        let ts = now();
        let srec = json!({
            "id": schedule_id, "owner_id": user.id, "term_name": term_name,
            "term_start_date": term_start_date, "term_end_date": term_end_date,
            "total_weeks": total_weeks, "time_config_id": time_config_id,
            "status": "draft", "is_current": false, "version": draft_version,
            "published_at": Value::Null,
            "created_at": ts, "updated_at": ts, "schema_version": SCHEMA_VERSION
        });
        check_record("schedules", &srec)?;
        conn.execute(
            "INSERT INTO schedules (id, owner_id, term_name, term_start_date, term_end_date, total_weeks, time_config_id, status, is_current, version, created_at, updated_at, schema_version)
             VALUES (?1,?2,?3,?4,?5,?6,?7,'draft',0,?8,?9,?9,?10)",
            params![schedule_id, user.id, term_name, term_start_date, term_end_date, total_weeks, time_config_id.as_deref(), draft_version, ts, SCHEMA_VERSION],
        )
        .map_err(sql_err)?;
        log_upsert(conn, "schedules", &srec, &user.id)?;

        for src in &entries_arr {
            let ei = parse_entry_input(src, true)?;
            check_entry_semantics(&ei, total_weeks, &cfg_slots)?;
            let logical_id = uid();
            insert_identity(conn, &logical_id, &user.id, term_name, &user.id)?;
            let rec = entry_record(&uid(), &logical_id, &schedule_id, &ei, &ts, &ts);
            insert_entry_rows(conn, &rec, &ei.weeks, &user.id)?;
        }
        Ok((201, schedule_detail(conn, &schedule_id)?))
    })
}

async fn get_schedule(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> R<Response> {
    let dbh = lock(&state)?;
    visible_schedule(&dbh, &id, &user)?;
    let body = schedule_detail(&dbh, &id)?;
    Ok(reply(200, body))
}

/// 已发布课表 → 草稿副本：新 schedule id、version+1、entries 新物理行 id、
/// logical_entry_id 跨版本稳定（§4.3 不变量 1/7）。
fn copy_as_draft(conn: &Connection, published: &Value, actor: &str) -> R<String> {
    let pid = fs(published, "id");
    let new_id = uid();
    let ts = now();
    let version = fi(published, "version") + 1;
    let srec = json!({
        "id": new_id, "owner_id": published["owner_id"], "term_name": published["term_name"],
        "term_start_date": published["term_start_date"], "term_end_date": published["term_end_date"],
        "total_weeks": published["total_weeks"], "time_config_id": published["time_config_id"],
        "status": "draft", "is_current": false, "version": version,
        "published_at": Value::Null,
        "created_at": ts, "updated_at": ts, "schema_version": SCHEMA_VERSION
    });
    check_record("schedules", &srec)?;
    conn.execute(
        "INSERT INTO schedules (id, owner_id, term_name, term_start_date, term_end_date, total_weeks, time_config_id, status, is_current, version, created_at, updated_at, schema_version)
         VALUES (?1,?2,?3,?4,?5,?6,?7,'draft',0,?8,?9,?9,?10)",
        params![
            new_id, fs(published, "owner_id"), fs(published, "term_name"),
            fs(published, "term_start_date"), fs(published, "term_end_date"),
            fi(published, "total_weeks"), fo(published, "time_config_id"),
            version, ts, SCHEMA_VERSION
        ],
    )
    .map_err(sql_err)?;
    log_upsert(conn, "schedules", &srec, actor)?;

    for e in entries_json(conn, &pid)? {
        let ei = EntryInput {
            weekday: fi(&e, "weekday"),
            start_slot_no: fi(&e, "start_slot_no"),
            end_slot_no: fi(&e, "end_slot_no"),
            course_name: fs(&e, "course_name"),
            teacher: fo(&e, "teacher"),
            location: fo(&e, "location"),
            confidence: fof(&e, "confidence"),
            extras: fo(&e, "extras"),
            weeks: e["weeks"].as_array().map(|a| a.iter().filter_map(Value::as_i64).collect()).unwrap_or_default(),
        };
        let rec = entry_record(&uid(), &fs(&e, "logical_entry_id"), &new_id, &ei, &fs(&e, "created_at"), &ts);
        insert_entry_rows(conn, &rec, &ei.weeks, actor)?;
    }
    Ok(new_id)
}

async fn patch_schedule(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> R<Response> {
    require_obj(&body)?;
    write_tx(&state, &user, &headers, |conn| {
        let sch = visible_schedule(conn, &id, &user)?;
        let status = fs(&sch, "status");
        if status == "archived" {
            // 历史版本不可编辑（spec 未给出专门错误码 → 复用乐观锁冲突语义，见单元报告）
            return Err(ApiError::version_conflict());
        }
        if !is_owner(&sch, &user) {
            return Err(ApiError::permission_denied());
        }
        let mut created_draft = false;
        let mut edit_id = id.clone();
        if status == "published" {
            // §6.2：编辑已发布课表 → 基于当前版本建草稿副本；已有草稿则复用，
            // 保证"后续编辑落在草稿"。
            let existing = q_one(
                conn,
                "SELECT id FROM schedules WHERE owner_id = ?1 AND term_name = ?2 AND status = 'draft' ORDER BY version DESC LIMIT 1",
                &[&fs(&sch, "owner_id"), &fs(&sch, "term_name")],
            )?;
            match existing {
                Some(d) => edit_id = fs(&d, "id"),
                None => {
                    edit_id = copy_as_draft(conn, &sch, &user.id)?;
                    created_draft = true;
                }
            }
        }
        apply_schedule_patch(conn, &edit_id, &body, &user.id)?;
        let mut detail = schedule_detail(conn, &edit_id)?;
        detail["createdDraft"] = json!(created_draft);
        Ok((200, detail))
    })
}

/// 草稿字段更新（term 日期/周数/时间配置）。term_name 是版本分组键，不可改；
/// 条目内容经 /entries 端点编辑。
fn apply_schedule_patch(conn: &Connection, sid: &str, body: &Value, actor: &str) -> R<()> {
    let mut sch = schedule_row(conn, sid)?;
    let mut changed = false;
    for f in ["term_start_date", "term_end_date"] {
        if let Some(v) = body.get(f) {
            let s = v.as_str().filter(|s| !s.is_empty()).ok_or_else(|| {
                ApiError::validation(vec![vfield(f, "TYPE_ERROR", format!("{f} must be a non-empty string"))])
            })?;
            if f.ends_with("_date") && !valid_iso_date(s) {
                return Err(ApiError::validation(vec![vfield(
                    f,
                    "INVALID_FORMAT",
                    format!("{f} must be YYYY-MM-DD, got '{s}'"),
                )]));
            }
            sch[f] = json!(s);
            changed = true;
        }
    }
    // 作息配置可显式清空（null / 空串）= 只按节次比对。
    if let Some(v) = body.get("time_config_id") {
        if v.is_null() || v.as_str().map(|s| s.trim().is_empty()).unwrap_or(false) {
            sch["time_config_id"] = Value::Null;
            changed = true;
        } else {
            let s = v.as_str().ok_or_else(|| {
                ApiError::validation(vec![vfield(
                    "time_config_id",
                    "TYPE_ERROR",
                    "time_config_id must be a string, null, or omitted",
                )])
            })?;
            config_row(conn, s)?;
            sch["time_config_id"] = json!(s);
            changed = true;
        }
    }
    if let Some(v) = body.get("total_weeks") {
        let n = v.as_i64().filter(|n| *n >= 1).ok_or_else(|| {
            ApiError::validation(vec![vfield("total_weeks", "OUT_OF_RANGE", "total_weeks must be an integer >= 1")])
        })?;
        let out: i64 = q_count(
            conn,
            "SELECT COUNT(*) FROM schedule_entry_weeks w JOIN schedule_entries e ON e.id = w.entry_id WHERE e.schedule_id = ?1 AND w.week_no > ?2",
            &[&sid.to_string(), &n],
        )?;
        if out > 0 {
            return Err(ApiError::validation(vec![vfield(
                "total_weeks",
                "CONSTRAINT_VIOLATION",
                format!("existing entries have weeks beyond {n}; shrink entries first"),
            )]));
        }
        sch["total_weeks"] = json!(n);
        changed = true;
    }
    if let (Some(e), Some(t)) = (sch.get("term_end_date").and_then(Value::as_str), sch.get("term_start_date").and_then(Value::as_str)) {
        if e < t {
            return Err(ApiError::validation(vec![vfield(
                "term_end_date",
                "CONSTRAINT_VIOLATION",
                "term_end_date must not precede term_start_date",
            )]));
        }
    }
    if changed {
        let ts = now();
        sch["updated_at"] = json!(ts);
        check_record("schedules", &sch)?;
        conn.execute(
            "UPDATE schedules SET term_start_date=?2, term_end_date=?3, total_weeks=?4, time_config_id=?5, updated_at=?6 WHERE id=?1",
            params![
                sid, fs(&sch, "term_start_date"), fs(&sch, "term_end_date"),
                fi(&sch, "total_weeks"), fo(&sch, "time_config_id"), ts
            ],
        )
        .map_err(sql_err)?;
        log_upsert(conn, "schedules", &sch, actor)?;
    }
    Ok(())
}

async fn list_revisions(State(state): State<AppState>, user: AuthUser, Path(id): Path<String>) -> R<Response> {
    let dbh = lock(&state)?;
    let sch = visible_schedule(&dbh, &id, &user)?;
    // 同 (owner, term_name) 全部版本倒序；草稿仅所有者可见
    let (sql, items) = if is_owner(&sch, &user) {
        (
            String::from("SELECT * FROM schedules WHERE owner_id = ?1 AND term_name = ?2 ORDER BY version DESC"),
            q_rows(&dbh, "SELECT * FROM schedules WHERE owner_id = ?1 AND term_name = ?2 ORDER BY version DESC", &[&fs(&sch, "owner_id"), &fs(&sch, "term_name")])?,
        )
    } else {
        (
            String::from("SELECT * FROM schedules WHERE owner_id = ?1 AND term_name = ?2 AND status != 'draft' ORDER BY version DESC"),
            q_rows(&dbh, "SELECT * FROM schedules WHERE owner_id = ?1 AND term_name = ?2 AND status != 'draft' ORDER BY version DESC", &[&fs(&sch, "owner_id"), &fs(&sch, "term_name")])?,
        )
    };
    let _ = sql;
    Ok(reply(200, json!({ "revisions": items })))
}

// ---------------------------------------------------------------------------
// POST /schedules/{id}/publish
// ---------------------------------------------------------------------------

async fn publish_schedule(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> R<Response> {
    require_obj(&body)?;
    let expected = body["expectedBaseVersion"].as_i64().ok_or_else(|| {
        ApiError::validation(vec![vfield("expectedBaseVersion", "MISSING_FIELD", "expectedBaseVersion (integer) is required")])
    })?;
    write_tx(&state, &user, &headers, |conn| {
        let draft = visible_schedule(conn, &id, &user)?;
        if fs(&draft, "status") != "draft" {
            return Err(ApiError::version_conflict());
        }
        if !is_owner(&draft, &user) {
            return Err(ApiError::permission_denied());
        }
        let (owner, term) = (fs(&draft, "owner_id"), fs(&draft, "term_name"));
        let cur = current_published(conn, &owner, &term)?;
        let base = cur.as_ref().and_then(|v| v["version"].as_i64()).unwrap_or(0);
        if expected != base {
            // §5.4/§11.8 乐观锁：expectedBaseVersion 过期 → 409
            return Err(ApiError::version_conflict());
        }

        let new_entries = entries_typed(conn, &id)?;
        let new_ids: Vec<String> = new_entries.iter().map(|e| e.id.clone()).collect();
        let new_weeks = weeks_typed_for(conn, &new_ids)?;
        let (old_entries, old_weeks, old_slots) = match &cur {
            Some(p) => {
                let pid = fs(p, "id");
                let es = entries_typed(conn, &pid)?;
                let ids: Vec<String> = es.iter().map(|e| e.id.clone()).collect();
                let ws = weeks_typed_for(conn, &ids)?;
                let slots = slots_typed(conn, &fs(p, "time_config_id"))?;
                (es, ws, slots)
            }
            None => (vec![], vec![], vec![]),
        };
        let new_slots = slots_typed(conn, &fs(&draft, "time_config_id"))?;
        let total_weeks = fi(&draft, "total_weeks");

        // 服务器重新执行全部不变量校验（§5.4）
        for e in &new_entries {
            let ei = EntryInput {
                weekday: e.weekday,
                start_slot_no: e.start_slot_no,
                end_slot_no: e.end_slot_no,
                course_name: e.course_name.clone(),
                teacher: e.teacher.clone(),
                location: e.location.clone(),
                confidence: e.confidence,
                extras: e.extras.clone(),
                weeks: vec![],
            };
            check_entry_semantics(&ei, total_weeks, &new_slots)?;
        }

        // ---- 影响分析（§6.2 影响矩阵；留言与感想同规则）----
        let mappings: Vec<EntryMappingCandidate> = propose_entry_mappings(&old_entries, &new_entries);
        let old_logical: Vec<String> = old_entries.iter().map(|e| e.logical_entry_id.clone()).collect();

        let mut discussion_records: Vec<Reflection> = Vec::new();
        let mut message_ids: BTreeSet<String> = BTreeSet::new();
        for lid in &old_logical {
            let rows = q_rows(
                conn,
                "SELECT * FROM reflections WHERE deleted_at IS NULL AND logical_entry_id = ?1",
                &[lid],
            )?;
            for r in rows {
                discussion_records.push(typed::<Reflection>(r)?);
            }
        }
        for old_e in &old_entries {
            // schedule_messages.logical_entry_id REFERENCES schedule_entries(id)
            // （schema 语义为物理修订行）→ 解析回逻辑身份后同规则分析。
            let rows = q_rows(
                conn,
                "SELECT * FROM schedule_messages WHERE deleted_at IS NULL AND logical_entry_id = ?1",
                &[&old_e.id],
            )?;
            for r in rows {
                let m: ScheduleMessage = typed(r)?;
                if !message_ids.insert(m.id.clone()) {
                    continue;
                }
                discussion_records.push(Reflection {
                    id: m.id.clone(),
                    author_id: m.author_id,
                    logical_entry_id: old_e.logical_entry_id.clone(),
                    entry_date: m.entry_date,
                    schedule_id_at_creation: m.schedule_id,
                    source_entry_revision_id: old_e.id.clone(),
                    current_entry_revision_id: None,
                    entry_snapshot: m.target_snapshot.unwrap_or_else(|| "{}".into()),
                    link_status: m.link_status,
                    content: m.content,
                    created_at: m.created_at,
                    updated_at: now(),
                    deleted_at: None,
                    schema_version: SCHEMA_VERSION,
                });
            }
        }

        let report: ImpactAnalysisReport = analyze_discussion_impact(&ImpactAnalysisInput {
            term_start_date: fs(&draft, "term_start_date"),
            reflections: discussion_records,
            old_entries,
            old_weeks,
            new_entries,
            new_weeks,
            old_time_slots: old_slots,
            new_time_slots: new_slots,
            mappings,
        });

        // §6.2：存在歧义映射不得自动发布 → VALIDATION_ERROR 附明细
        if report.blocks_auto_publish() {
            let errs: Vec<ValidationError> = report
                .ambiguous_mappings
                .iter()
                .map(|i| {
                    vfield(
                        "ambiguousMappings",
                        "CONSTRAINT_VIOLATION",
                        format!(
                            "discussion record '{}' on logical entry {} -> {} is ambiguous; explicit re-link required before publishing",
                            i.reflection_id,
                            i.old_logical_entry_id,
                            i.new_logical_entry_id.as_deref().unwrap_or("?")
                        ),
                    )
                })
                .collect();
            return Err(ApiError::validation(errs));
        }

        // 归档旧 current → 草稿发布为新 current（先归档，避免部分唯一索引冲突）
        let ts = now();
        let mut archived_id = Value::Null;
        if let Some(p) = &cur {
            let pid = fs(p, "id");
            conn.execute(
                "UPDATE schedules SET status = 'archived', is_current = 0, updated_at = ?2 WHERE id = ?1",
                params![pid, ts],
            )
            .map_err(sql_err)?;
            let arec = schedule_row(conn, &pid)?;
            check_record("schedules", &arec)?;
            log_upsert(conn, "schedules", &arec, &user.id)?;
            archived_id = json!(pid);
        }
        conn.execute(
            "UPDATE schedules SET status = 'published', is_current = 1, published_at = ?2, updated_at = ?2 WHERE id = ?1",
            params![id, ts],
        )
        .map_err(sql_err)?;
        let prec = schedule_row(conn, &id)?;
        check_record("schedules", &prec)?;
        log_upsert(conn, "schedules", &prec, &user.id)?;

        // 影响结果落实到 link_status；detached 置空 current_entry_revision_id（矩阵行 4）
        for item in report
            .unchanged
            .iter()
            .chain(report.source_changed.iter())
            .chain(report.detached.iter())
        {
            let ls = serde_json::to_value(&item.resulting_link_status)
                .ok()
                .and_then(|v| v.as_str().map(|s| s.to_string()))
                .ok_or_else(internal)?;
            if message_ids.contains(&item.reflection_id) {
                conn.execute(
                    "UPDATE schedule_messages SET link_status = ?2 WHERE id = ?1",
                    params![item.reflection_id, ls],
                )
                .map_err(sql_err)?;
                let mrec = q_one(conn, "SELECT * FROM schedule_messages WHERE id = ?1", &[&item.reflection_id])?
                    .ok_or_else(internal)?;
                log_upsert(conn, "schedule_messages", &mrec, &user.id)?;
            } else {
                conn.execute(
                    "UPDATE reflections SET link_status = ?2, current_entry_revision_id = ?3, updated_at = ?4 WHERE id = ?1",
                    params![item.reflection_id, ls, item.resulting_current_revision_id, ts],
                )
                .map_err(sql_err)?;
                let rrec = q_one(conn, "SELECT * FROM reflections WHERE id = ?1", &[&item.reflection_id])?
                    .ok_or_else(internal)?;
                log_upsert(conn, "reflections", &rrec, &user.id)?;
            }
        }

        let impact = json!({
            "unchanged": report.unchanged,
            "sourceChanged": report.source_changed,
            "detached": report.detached,
            "ambiguousMappings": report.ambiguous_mappings,
        });
        let mut detail = schedule_detail(conn, &id)?;
        detail["impact"] = impact;
        detail["archivedScheduleId"] = archived_id;
        Ok((200, detail))
    })
}

// ---------------------------------------------------------------------------
// 草稿内课程条目
// ---------------------------------------------------------------------------

/// 草稿可编辑检查：可见 + draft + 所有者。返回 (schedule 行, 配置节次)。
fn editable_draft(conn: &Connection, sid: &str, user: &AuthUser) -> R<(Value, Vec<TimeSlot>)> {
    let sch = visible_schedule(conn, sid, user)?;
    if fs(&sch, "status") != "draft" {
        return Err(ApiError::version_conflict());
    }
    if !is_owner(&sch, user) {
        return Err(ApiError::permission_denied());
    }
    let slots = slots_typed(conn, &fs(&sch, "time_config_id"))?;
    Ok((sch, slots))
}

fn entry_with_weeks(conn: &Connection, entry_id: &str) -> R<Value> {
    let mut rec = q_one(conn, "SELECT * FROM schedule_entries WHERE id = ?1", &[&entry_id.to_string()])?
        .ok_or_else(ApiError::not_found)?;
    rec["weeks"] = json!(weeks_i64(conn, entry_id)?);
    Ok(rec)
}

async fn create_entry(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> R<Response> {
    require_obj(&body)?;
    write_tx(&state, &user, &headers, |conn| {
        let (sch, slots) = editable_draft(conn, &id, &user)?;
        let ei = parse_entry_input(&body, true)?;
        check_entry_semantics(&ei, fi(&sch, "total_weeks"), &slots)?;
        let ts = now();
        let logical_id = uid(); // 新增课程生成新逻辑身份（§6.2）
        insert_identity(conn, &logical_id, &user.id, &fs(&sch, "term_name"), &user.id)?;
        let rec = entry_record(&uid(), &logical_id, &id, &ei, &ts, &ts);
        insert_entry_rows(conn, &rec, &ei.weeks, &user.id)?;
        Ok((201, json!({
            "entry": entry_with_weeks(conn, &fs(&rec, "id"))?,
            "logicalEntryId": logical_id
        })))
    })
}

async fn update_entry(
    State(state): State<AppState>,
    user: AuthUser,
    Path((sid, logical_id)): Path<(String, String)>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> R<Response> {
    require_obj(&body)?;
    write_tx(&state, &user, &headers, |conn| {
        let (sch, slots) = editable_draft(conn, &sid, &user)?;
        let old = q_one(
            conn,
            "SELECT * FROM schedule_entries WHERE schedule_id = ?1 AND logical_entry_id = ?2",
            &[&sid, &logical_id],
        )?
        .ok_or_else(ApiError::not_found)?;
        let entry_id = fs(&old, "id");
        let weeks = match body.get("weeks") {
            Some(v) => parse_weeks(v)?,
            None => weeks_i64(conn, &entry_id)?,
        };
        let ei = EntryInput {
            weekday: body.get("weekday").and_then(Value::as_i64).unwrap_or(fi(&old, "weekday")),
            start_slot_no: body.get("start_slot_no").and_then(Value::as_i64).unwrap_or(fi(&old, "start_slot_no")),
            end_slot_no: body.get("end_slot_no").and_then(Value::as_i64).unwrap_or(fi(&old, "end_slot_no")),
            course_name: match body.get("course_name") {
                Some(v) => v.as_str().filter(|s| !s.is_empty()).map(|s| s.to_string()).ok_or_else(|| {
                    ApiError::validation(vec![vfield("course_name", "TYPE_ERROR", "course_name must be a non-empty string")])
                })?,
                None => fs(&old, "course_name"),
            },
            teacher: match body.get("teacher") {
                Some(v) => v.as_str().map(|s| s.to_string()),
                None => fo(&old, "teacher"),
            },
            location: match body.get("location") {
                Some(v) => v.as_str().map(|s| s.to_string()),
                None => fo(&old, "location"),
            },
            confidence: match body.get("confidence") {
                Some(v) => v.as_f64(),
                None => fof(&old, "confidence"),
            },
            extras: match body.get("extras") {
                Some(Value::String(s)) if s.len() <= 8192 => Some(s.clone()),
                Some(Value::Null) => None,
                Some(Value::String(_)) => {
                    return Err(ApiError::validation(vec![vfield(
                        "extras",
                        "OUT_OF_RANGE",
                        "extras must be at most 8192 bytes",
                    )]))
                }
                Some(_) => {
                    return Err(ApiError::validation(vec![vfield(
                        "extras",
                        "TYPE_ERROR",
                        "extras must be a JSON string or null",
                    )]))
                }
                None => fo(&old, "extras"),
            },
            weeks,
        };
        check_entry_semantics(&ei, fi(&sch, "total_weeks"), &slots)?;
        let ts = now();
        let rec = entry_record(&entry_id, &logical_id, &sid, &ei, &fs(&old, "created_at"), &ts);
        check_record("schedule_entries", &rec)?;
        conn.execute(
            "UPDATE schedule_entries SET weekday=?2, start_slot_no=?3, end_slot_no=?4, course_name=?5, teacher=?6, location=?7, confidence=?8, extras=?9, updated_at=?10 WHERE id=?1",
            params![entry_id, ei.weekday, ei.start_slot_no, ei.end_slot_no, ei.course_name, ei.teacher, ei.location, ei.confidence, &ei.extras, ts],
        )
        .map_err(sql_err)?;
        log_upsert(conn, "schedule_entries", &rec, &user.id)?;

        // 教学周集合最小差异替换（草稿只同步所有者，§5.5）
        let old_weeks: BTreeSet<i64> = weeks_i64(conn, &entry_id)?.into_iter().collect();
        let new_weeks: BTreeSet<i64> = ei.weeks.iter().copied().collect();
        for w in &old_weeks - &new_weeks {
            conn.execute(
                "DELETE FROM schedule_entry_weeks WHERE entry_id = ?1 AND week_no = ?2",
                params![entry_id, w],
            )
            .map_err(sql_err)?;
            log_delete(conn, "schedule_entry_weeks", &entry_id, &json!({ "entry_id": entry_id, "week_no": w }), &user.id)?;
        }
        for w in &new_weeks - &old_weeks {
            let wrec = json!({ "entry_id": entry_id, "week_no": w, "schema_version": SCHEMA_VERSION });
            check_record("schedule_entry_weeks", &wrec)?;
            conn.execute(
                "INSERT INTO schedule_entry_weeks (entry_id, week_no, schema_version) VALUES (?1,?2,?3)",
                params![entry_id, w, SCHEMA_VERSION],
            )
            .map_err(sql_err)?;
            log_upsert(conn, "schedule_entry_weeks", &wrec, &user.id)?;
        }
        Ok((200, json!({ "entry": entry_with_weeks(conn, &entry_id)? })))
    })
}

async fn delete_entry(
    State(state): State<AppState>,
    user: AuthUser,
    Path((sid, logical_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> R<Response> {
    write_tx(&state, &user, &headers, |conn| {
        editable_draft(conn, &sid, &user)?;
        let old = q_one(
            conn,
            "SELECT * FROM schedule_entries WHERE schedule_id = ?1 AND logical_entry_id = ?2",
            &[&sid, &logical_id],
        )?
        .ok_or_else(ApiError::not_found)?;
        let entry_id = fs(&old, "id");
        let weeks = weeks_i64(conn, &entry_id)?;
        // 从草稿移除物理行；逻辑身份与历史修订保留，不物理删除（§6.2）
        conn.execute("DELETE FROM schedule_entry_weeks WHERE entry_id = ?1", params![entry_id])
            .map_err(sql_err)?;
        for w in &weeks {
            log_delete(conn, "schedule_entry_weeks", &entry_id, &json!({ "entry_id": entry_id, "week_no": w }), &user.id)?;
        }
        conn.execute("DELETE FROM schedule_entries WHERE id = ?1", params![entry_id])
            .map_err(sql_err)?;
        log_delete(conn, "schedule_entries", &entry_id, &json!({ "id": entry_id }), &user.id)?;
        Ok((200, json!({ "deleted": true, "logicalEntryId": logical_id, "scheduleId": sid })))
    })
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/time-configs", get(list_configs).post(create_config))
        .route("/time-configs/{id}", get(get_config).put(update_config))
        .route("/schedules", get(list_schedules).post(create_schedule))
        .route("/schedules/{id}", get(get_schedule).patch(patch_schedule))
        .route("/schedules/{id}/publish", post(publish_schedule))
        .route("/schedules/{id}/revisions", get(list_revisions))
        .route("/schedules/{id}/entries", post(create_entry))
        .route("/schedules/{id}/entries/{logicalEntryId}", patch(update_entry).delete(delete_entry))
}
