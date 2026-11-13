//! SPEC-3.0 §4.5 / §7.5 —— 治理写路径（ADR-8）。
//!
//! 写路径模式（§5.4）：单事务内 core 校验 → 写入 → append_change_log；
//! Idempotency-Key 去重（ADR-MAIN-10，服务器本地表）。
//! 计票 / 门槛 / 状态迁移一律调 [`sched_core::governance`] 纯函数，
//! 本模块不重写任何判定逻辑。
//!
//! 端点（不得超编：无 GET /proposals/{id}，详情并入列表）：
//! - `POST /proposals`：创建提案，快照当时全体 active 用户，冻结 threshold；
//! - `GET /proposals`：记名全公开列表（提案 + 选民 + 票 + 流水 + 计票 + 状态）；
//! - `POST /proposals/{id}/votes`：记名投票、可改票、重算状态；无自动部署；
//! - `POST /proposals/{id}/withdraw`：仅提案人、仅 voting 期。

use crate::auth::AuthUser;
use crate::db;
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use rusqlite::{params, Connection};
use sched_core::governance::{
    can_transition_proposal, compute_threshold, tally_votes, validate_vote,
};
use sched_core::types::{
    Ballot, ProposalElectorate, ProposalStatus, UpdateProposal, Vote, VoteEvent, SCHEMA_VERSION,
};
use sched_core::validate::ValidationError;
use serde::Serialize;
use serde_json::{json, Value};

const SV: i64 = SCHEMA_VERSION;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/proposals", get(list_proposals).post(create_proposal))
        .route("/proposals/{id}/votes", post(cast_vote))
        .route("/proposals/{id}/withdraw", post(withdraw_proposal))
}

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

fn internal() -> ApiError {
    ApiError::internal()
}

fn ie<T>(r: Result<T, rusqlite::Error>) -> Result<T, ApiError> {
    r.map_err(|_| ApiError::internal())
}

fn je<T: Serialize>(v: &T) -> Result<Value, ApiError> {
    serde_json::to_value(v).map_err(|_| ApiError::internal())
}

/// 枚举 → CHECK 列文本（serde 输出即 SQL CHECK 允许值）。
fn enum_str<T: Serialize>(v: &T) -> String {
    match je(v) {
        Ok(Value::String(s)) => s,
        _ => String::new(),
    }
}

fn from_rows<T: serde::de::DeserializeOwned>(rows: Vec<Value>) -> Result<Vec<T>, ApiError> {
    rows.into_iter()
        .map(|r| serde_json::from_value(r).map_err(|_| ApiError::internal()))
        .collect()
}

fn field_err(field: &str, code: &str, message: &str) -> ValidationError {
    ValidationError {
        field: field.to_string(),
        code: code.to_string(),
        message: message.to_string(),
    }
}

fn lock_db(state: &AppState) -> Result<std::sync::MutexGuard<'_, Connection>, ApiError> {
    state.db.lock().map_err(|_| internal())
}

// ---------------------------------------------------------------------------
// 幂等去重（§5.4 / ADR-MAIN-10）
// ---------------------------------------------------------------------------

fn idem_key(headers: &HeaderMap) -> Option<String> {
    headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
}

fn idem_replay(
    conn: &Connection,
    key: &Option<String>,
    user_id: &str,
) -> Result<Option<(StatusCode, Value)>, ApiError> {
    let Some(k) = key else { return Ok(None) };
    let stored = ie(db::idempotency_lookup(conn, user_id, k))?;
    let Some(s) = stored else { return Ok(None) };
    let v: Value = serde_json::from_str(&s).map_err(|_| internal())?;
    let status = v
        .get("status")
        .and_then(|s| s.as_u64())
        .and_then(|n| StatusCode::from_u16(n as u16).ok())
        .unwrap_or(StatusCode::OK);
    Ok(Some((status, v.get("body").cloned().unwrap_or(Value::Null))))
}

fn idem_store(
    conn: &Connection,
    key: &Option<String>,
    user_id: &str,
    status: StatusCode,
    body: &Value,
) -> Result<(), ApiError> {
    if let Some(k) = key {
        let rec = json!({ "status": status.as_u16(), "body": body });
        ie(db::idempotency_store(conn, user_id, k, &rec.to_string()))?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 行加载（DB → core 类型；字段名与列名逐一对应）
// ---------------------------------------------------------------------------

const PROPOSAL_COLS: &str = "id, title, reason, package_name, package_sha256, proposer_id, \
    electorate_size, threshold, status, created_at, decided_at, schema_version";

fn load_proposal(conn: &Connection, id: &str) -> Result<UpdateProposal, ApiError> {
    let row = ie(db::row_to_json_opt(
        conn,
        &format!("SELECT {PROPOSAL_COLS} FROM update_proposals WHERE id = ?1"),
        params![id],
    ))?
    .ok_or_else(ApiError::not_found)?;
    serde_json::from_value(row).map_err(|_| internal())
}

fn load_electorate(conn: &Connection, id: &str) -> Result<Vec<ProposalElectorate>, ApiError> {
    let rows = ie(db::rows_to_json(
        conn,
        "SELECT proposal_id, user_id, schema_version FROM proposal_electorate WHERE proposal_id = ?1 ORDER BY user_id",
        params![id],
    ))?;
    from_rows(rows)
}

fn load_votes(conn: &Connection, id: &str) -> Result<Vec<Vote>, ApiError> {
    let rows = ie(db::rows_to_json(
        conn,
        "SELECT proposal_id, user_id, ballot, updated_at, schema_version FROM votes WHERE proposal_id = ?1 ORDER BY updated_at",
        params![id],
    ))?;
    from_rows(rows)
}

// ---------------------------------------------------------------------------
// POST /proposals —— 创建提案 + 选民快照 + 门槛冻结
// ---------------------------------------------------------------------------

fn parse_create(body: &Value) -> Result<(String, String, String, String), ApiError> {
    let mut errors: Vec<ValidationError> = Vec::new();
    let mut take = |field: &str, max: usize| -> Option<String> {
        match body.get(field) {
            None => {
                errors.push(field_err(field, "MISSING_FIELD", &format!("'{field}' is required")));
                None
            }
            Some(Value::String(s)) if s.trim().is_empty() => {
                errors.push(field_err(
                    field,
                    "OUT_OF_RANGE",
                    &format!("'{field}' must not be empty"),
                ));
                None
            }
            Some(Value::String(s)) if s.chars().count() > max => {
                errors.push(field_err(
                    field,
                    "OUT_OF_RANGE",
                    &format!("'{field}' must be at most {max} characters"),
                ));
                None
            }
            Some(Value::String(s)) => Some(s.clone()),
            Some(_) => {
                errors.push(field_err(field, "TYPE_ERROR", &format!("'{field}' must be a string")));
                None
            }
        }
    };
    let title = take("title", 200);
    let reason = take("reason", 4000);
    let package_name = take("package_name", 300);
    let mut package_sha256 = take("package_sha256", 64);

    if let Some(s) = &package_sha256 {
        let ok = s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit());
        if !ok {
            errors.push(field_err(
                "package_sha256",
                "INVALID_FORMAT",
                "package_sha256 must be a 64-char hex SHA-256 digest",
            ));
            package_sha256 = None;
        }
    }

    if !errors.is_empty() {
        return Err(ApiError::validation(errors));
    }
    Ok((
        title.unwrap(),
        reason.unwrap(),
        package_name.unwrap(),
        package_sha256.unwrap(),
    ))
}

async fn create_proposal(
    State(state): State<AppState>,
    user: AuthUser,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let mut db = lock_db(&state)?;
    let key = idem_key(&headers);
    if let Some((status, stored)) = idem_replay(&db, &key, &user.id)? {
        return Ok((status, Json(stored)));
    }
    let (title, reason, package_name, package_sha256) = parse_create(&body)?;

    let tx = ie(db.transaction())?;

    // ADR-8：选民 = 提案创建时快照的全体 active 用户，此后不可增删。
    let ids: Vec<String> = ie(tx
        .prepare("SELECT id FROM users WHERE status = 'active' ORDER BY created_at")
        .and_then(|mut stmt| {
            stmt.query_map([], |r| r.get::<_, String>(0))
                .and_then(|rows| rows.collect::<Result<Vec<_>, _>>())
        }))?;
    if ids.is_empty() || !ids.iter().any(|u| u == &user.id) {
        return Err(ApiError::validation(vec![field_err(
            "proposer_id",
            "CONSTRAINT_VIOLATION",
            "proposer is not among the active electorate",
        )]));
    }

    let electorate_size = ids.len() as i64;
    // 门槛创建时冻结（§4.2），此后绝不重算。
    let threshold = compute_threshold(electorate_size);

    let id = uuid::Uuid::new_v4().to_string();
    let now = db::now_utc();
    let proposal = UpdateProposal {
        id: id.clone(),
        title,
        reason,
        package_name,
        package_sha256,
        proposer_id: user.id.clone(),
        electorate_size,
        threshold,
        status: ProposalStatus::Voting,
        created_at: now.clone(),
        decided_at: None,
        schema_version: SV,
    };

    ie(tx.execute(
        "INSERT INTO update_proposals (id, title, reason, package_name, package_sha256, proposer_id, electorate_size, threshold, status, created_at, decided_at, schema_version)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL, ?11)",
        params![
            proposal.id,
            proposal.title,
            proposal.reason,
            proposal.package_name,
            proposal.package_sha256,
            proposal.proposer_id,
            proposal.electorate_size,
            proposal.threshold,
            enum_str(&proposal.status),
            proposal.created_at,
            SV
        ],
    ))?;

    let proposal_payload = je(&proposal)?;
    for uid in &ids {
        let e = ProposalElectorate {
            proposal_id: id.clone(),
            user_id: uid.clone(),
            schema_version: SV,
        };
        ie(tx.execute(
            "INSERT INTO proposal_electorate (proposal_id, user_id, schema_version) VALUES (?1, ?2, ?3)",
            params![e.proposal_id, e.user_id, SV],
        ))?;
        ie(db::append_change_log(
            &tx,
            "proposal_electorate",
            &format!("{id}:{uid}"),
            "upsert",
            &je(&e)?,
            Some(&user.id),
        ))?;
    }
    ie(db::append_change_log(
        &tx,
        "update_proposals",
        &id,
        "upsert",
        &proposal_payload,
        Some(&user.id),
    ))?;

    idem_store(&tx, &key, &user.id, StatusCode::CREATED, &proposal_payload)?;
    ie(tx.commit())?;
    Ok((StatusCode::CREATED, Json(proposal_payload)))
}

// ---------------------------------------------------------------------------
// GET /proposals —— 记名全公开列表（详情并入列表，无单提案端点）
// ---------------------------------------------------------------------------

async fn list_proposals(
    State(state): State<AppState>,
    _user: AuthUser,
) -> Result<Json<Value>, ApiError> {
    let db = lock_db(&state)?;
    let rows = ie(db::rows_to_json(
        &db,
        &format!("SELECT {PROPOSAL_COLS} FROM update_proposals ORDER BY created_at"),
        &[],
    ))?;
    let proposals: Vec<UpdateProposal> = from_rows(rows)?;

    let mut out = Vec::with_capacity(proposals.len());
    for p in proposals {
        let electorate: Vec<String> = ie(db::rows_to_json(
            &db,
            "SELECT user_id FROM proposal_electorate WHERE proposal_id = ?1 ORDER BY user_id",
            params![p.id],
        ))?
        .into_iter()
        .filter_map(|r| r.get("user_id").and_then(|v| v.as_str().map(str::to_string)))
        .collect();

        let votes: Vec<Vote> = load_votes(&db, &p.id)?;
        let vote_events: Vec<Value> = ie(db::rows_to_json(
            &db,
            "SELECT id, proposal_id, user_id, previous_ballot, new_ballot, created_at, schema_version FROM vote_events WHERE proposal_id = ?1 ORDER BY created_at, id",
            params![p.id],
        ))?;

        // 与 core tally 同规则计数（快照内、abstain 不计），仅用于展示；
        // 状态判定永远取存储值（终态如 withdrawn 不由计票产生）。
        let mut approve_count = 0i64;
        let mut reject_count = 0i64;
        for v in &votes {
            if !electorate.iter().any(|u| *u == v.user_id) {
                continue;
            }
            match v.ballot {
                Ballot::Approve => approve_count += 1,
                Ballot::Reject => reject_count += 1,
                Ballot::Abstain => {}
            }
        }

        let mut obj = je(&p)?;
        let map = obj.as_object_mut().ok_or_else(internal)?;
        map.insert("electorate".into(), json!(electorate));
        map.insert("votes".into(), je(&votes)?);
        map.insert("vote_events".into(), Value::Array(vote_events));
        map.insert("approve_count".into(), json!(approve_count));
        map.insert("reject_count".into(), json!(reject_count));
        out.push(obj);
    }
    Ok(Json(json!(out)))
}

// ---------------------------------------------------------------------------
// POST /proposals/{id}/votes —— 记名投票、可改票、纯函数重算
// ---------------------------------------------------------------------------

async fn cast_vote(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let mut db = lock_db(&state)?;
    let key = idem_key(&headers);
    if let Some((_, stored)) = idem_replay(&db, &key, &user.id)? {
        return Ok(Json(stored));
    }

    let ballot: Ballot = body
        .get("ballot")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .ok_or_else(|| {
            ApiError::validation(vec![field_err(
                "ballot",
                "INVALID_ENUM",
                "ballot must be one of approve/reject/abstain",
            )])
        })?;

    let tx = ie(db.transaction())?;
    let proposal = load_proposal(&tx, &id)?;
    let electorate = load_electorate(&tx, &id)?;
    let mut votes = load_votes(&tx, &id)?;

    // core 校验：必须 voting 期 + 选民快照内。
    validate_vote(&proposal, &electorate, &user.id).map_err(ApiError::validation)?;

    let previous_ballot = votes
        .iter()
        .find(|v| v.user_id == user.id)
        .map(|v| v.ballot.clone());
    let now = db::now_utc();

    // upsert 当前票（voting 期间可改票，§4.2）。
    let ballot_s = enum_str(&ballot);
    ie(tx.execute(
        "INSERT INTO votes (proposal_id, user_id, ballot, updated_at, schema_version)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(proposal_id, user_id) DO UPDATE SET ballot = excluded.ballot, updated_at = excluded.updated_at",
        params![id, user.id, ballot_s, now, SV],
    ))?;

    // 流水只追加：首票 previous_ballot = NULL。
    let event = VoteEvent {
        id: uuid::Uuid::new_v4().to_string(),
        proposal_id: id.clone(),
        user_id: user.id.clone(),
        previous_ballot: previous_ballot.clone(),
        new_ballot: ballot.clone(),
        created_at: now.clone(),
        schema_version: SV,
    };
    let prev_s = event.previous_ballot.as_ref().map(|b| enum_str(b));
    ie(tx.execute(
        "INSERT INTO vote_events (id, proposal_id, user_id, previous_ballot, new_ballot, created_at, schema_version)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![event.id, event.proposal_id, event.user_id, prev_s, enum_str(&event.new_ballot), event.created_at, SV],
    ))?;

    // 更新内存视图后调 core tally_votes 重算（不在路由重写判定）。
    match votes.iter_mut().find(|v| v.user_id == user.id) {
        Some(v) => {
            v.ballot = ballot.clone();
            v.updated_at = now.clone();
        }
        None => votes.push(Vote {
            proposal_id: id.clone(),
            user_id: user.id.clone(),
            ballot: ballot.clone(),
            updated_at: now.clone(),
            schema_version: SV,
        }),
    }
    let mut current = proposal.clone();
    let target = tally_votes(&proposal, &electorate, &votes);
    if target != current.status {
        let is_proposer = current.proposer_id == user.id;
        if can_transition_proposal(current.status.clone(), target.clone(), is_proposer) {
            current.status = target.clone();
            current.decided_at = Some(now.clone());
            ie(tx.execute(
                "UPDATE update_proposals SET status = ?1, decided_at = ?2 WHERE id = ?3",
                params![enum_str(&target), current.decided_at, id],
            ))?;
            ie(db::append_change_log(
                &tx,
                "update_proposals",
                &id,
                "upsert",
                &je(&current)?,
                Some(&user.id),
            ))?;
        }
    }

    let vote_row = Vote {
        proposal_id: id.clone(),
        user_id: user.id.clone(),
        ballot: ballot.clone(),
        updated_at: now.clone(),
        schema_version: SV,
    };
    ie(db::append_change_log(
        &tx,
        "votes",
        &format!("{id}:{}", user.id),
        "upsert",
        &je(&vote_row)?,
        Some(&user.id),
    ))?;
    ie(db::append_change_log(
        &tx,
        "vote_events",
        &event.id,
        "upsert",
        &je(&event)?,
        Some(&user.id),
    ))?;

    // 投票不产生任何自动效果（ADR-8）：此处绝不出现部署/发布钩子。
    let approve_count = votes
        .iter()
        .filter(|v| electorate.iter().any(|e| e.user_id == v.user_id) && v.ballot == Ballot::Approve)
        .count() as i64;
    let reject_count = votes
        .iter()
        .filter(|v| electorate.iter().any(|e| e.user_id == v.user_id) && v.ballot == Ballot::Reject)
        .count() as i64;

    let resp = json!({
        "proposal_id": id,
        "ballot": je(&ballot)?,
        "status": je(&current.status)?,
        "decided_at": current.decided_at,
        "approve_count": approve_count,
        "reject_count": reject_count,
        "threshold": current.threshold,
        "electorate_size": current.electorate_size,
    });
    idem_store(&tx, &key, &user.id, StatusCode::OK, &resp)?;
    ie(tx.commit())?;
    Ok(Json(resp))
}

// ---------------------------------------------------------------------------
// POST /proposals/{id}/withdraw —— 仅提案人、仅 voting 期
// ---------------------------------------------------------------------------

async fn withdraw_proposal(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let mut db = lock_db(&state)?;
    let key = idem_key(&headers);
    if let Some((_, stored)) = idem_replay(&db, &key, &user.id)? {
        return Ok(Json(stored));
    }

    let tx = ie(db.transaction())?;
    let mut proposal = load_proposal(&tx, &id)?;

    let is_proposer = proposal.proposer_id == user.id;
    if !is_proposer {
        return Err(ApiError::permission_denied());
    }
    if !can_transition_proposal(proposal.status.clone(), ProposalStatus::Withdrawn, true) {
        return Err(ApiError::validation(vec![field_err(
            "status",
            "CONSTRAINT_VIOLATION",
            "only proposals in the voting window can be withdrawn",
        )]));
    }

    proposal.status = ProposalStatus::Withdrawn;
    proposal.decided_at = Some(db::now_utc());
    ie(tx.execute(
        "UPDATE update_proposals SET status = ?1, decided_at = ?2 WHERE id = ?3",
        params![enum_str(&proposal.status), proposal.decided_at, id],
    ))?;
    let payload = je(&proposal)?;
    ie(db::append_change_log(
        &tx,
        "update_proposals",
        &id,
        "upsert",
        &payload,
        Some(&user.id),
    ))?;

    idem_store(&tx, &key, &user.id, StatusCode::OK, &payload)?;
    ie(tx.commit())?;
    Ok(Json(payload))
}
