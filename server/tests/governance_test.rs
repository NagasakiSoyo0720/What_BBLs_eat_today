//! SPEC-3.0 §11.11 治理部分 —— 治理写路径端到端测试（unit D）。
//!
//! 覆盖：提案创建与选民快照、threshold 冻结（6 人 = 4）、记名投票、
//! 2/3 达到即过、反对数学否决、abstain 不计、改票重算与流水留痕、
//! 快照后新建用户无投票权、终态拒绝再投票、提案人撤回（他人被拒）、
//! change_log 只追加、列表记名全公开、幂等重放、投票无自动效果、
//! 本地重跑 tally_votes 验证。

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use common::*;
use http_body_util::BodyExt;
use rusqlite::params;
use sched_core::governance::{compute_threshold, tally_votes};
use sched_core::types::{
    Ballot, ProposalElectorate, ProposalStatus, UpdateProposal, Vote,
};
use sched_server::state::AppState;
use serde_json::{json, Value};
use tower::ServiceExt;

const SHA64: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

struct Env {
    app: Router,
    state: AppState,
    users: Vec<String>,  // 6 个 active 用户：admin + 5 种子
    tokens: Vec<String>, // 对应会话 token
}

fn env6() -> Env {
    let (app, state) = test_app();
    let mut users = vec![admin_id(&state)];
    let mut tokens = vec![admin_token(&state)];
    for i in 0..5 {
        let u = seed_user(&state, &format!("stu{i}"), "user");
        let t = seed_session(&state, &u);
        users.push(u);
        tokens.push(t);
    }
    assert_eq!(users.len(), 6);
    Env { app, state, users, tokens }
}

async fn raw(
    app: &Router,
    method: &str,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
    idem: Option<&str>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        builder = builder.header("cookie", format!("session={t}"));
    }
    if let Some(k) = idem {
        builder = builder.header("idempotency-key", k);
    }
    let req = match body {
        Some(b) => builder
            .header("content-type", "application/json")
            .body(Body::from(b.to_string()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    };
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let value = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    };
    (status, value)
}

fn create_body() -> Value {
    json!({
        "title": "内核更新 1.0.1",
        "reason": "修复同步协议字节序问题",
        "package_name": "sched-client-1.0.1.pkg",
        "package_sha256": SHA64
    })
}

impl Env {
    async fn create(&self, who: usize, idem: Option<&str>) -> (StatusCode, Value) {
        raw(
            &self.app,
            "POST",
            "/api/v1/proposals",
            Some(&self.tokens[who]),
            Some(create_body()),
            idem,
        )
        .await
    }
    async fn vote(&self, who: usize, id: &str, ballot: &str, idem: Option<&str>) -> (StatusCode, Value) {
        raw(
            &self.app,
            "POST",
            &format!("/api/v1/proposals/{id}/votes"),
            Some(&self.tokens[who]),
            Some(json!({ "ballot": ballot })),
            idem,
        )
        .await
    }
    async fn withdraw(&self, who: usize, id: &str) -> (StatusCode, Value) {
        raw(
            &self.app,
            "POST",
            &format!("/api/v1/proposals/{id}/withdraw"),
            Some(&self.tokens[who]),
            None,
            None,
        )
        .await
    }
    async fn list(&self, who: usize) -> (StatusCode, Vec<Value>) {
        let (s, v) = call(&self.app, "GET", "/api/v1/proposals", Some(&self.tokens[who]), None).await;
        (s, v.as_array().cloned().unwrap_or_default())
    }
    /// 创建提案并返回 id（断言 201）。
    async fn create_id(&self, who: usize) -> String {
        let (s, b) = self.create(who, None).await;
        assert_eq!(s, StatusCode::CREATED, "create failed: {b}");
        b["id"].as_str().unwrap().to_string()
    }
    fn log_count(&self, entity: &str) -> i64 {
        let db = self.state.db.lock().unwrap();
        db.query_row(
            "SELECT COUNT(*) FROM change_log WHERE entity = ?1",
            params![entity],
            |r| r.get(0),
        )
        .unwrap()
    }
}

/// 从 GET /proposals 的公开数据本地重跑 core tally_votes（§4.2 验证路径）。
fn retally(item: &Value) -> ProposalStatus {
    let proposal: UpdateProposal = serde_json::from_value(item.clone()).unwrap();
    let electorate: Vec<ProposalElectorate> = item["electorate"]
        .as_array()
        .unwrap()
        .iter()
        .map(|u| ProposalElectorate {
            proposal_id: proposal.id.clone(),
            user_id: u.as_str().unwrap().to_string(),
            schema_version: 1,
        })
        .collect();
    let votes: Vec<Vote> = item["votes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| Vote {
            proposal_id: proposal.id.clone(),
            user_id: v["user_id"].as_str().unwrap().to_string(),
            ballot: serde_json::from_value::<Ballot>(v["ballot"].clone()).unwrap(),
            updated_at: v["updated_at"].as_str().unwrap().to_string(),
            schema_version: 1,
        })
        .collect();
    tally_votes(&proposal, &electorate, &votes)
}

// ---------------------------------------------------------------------------

#[tokio::test]
async fn create_snapshots_electorate_and_freezes_threshold() {
    let env = env6();
    let (s, b) = env.create(0, None).await;
    assert_eq!(s, StatusCode::CREATED);
    assert_eq!(b["status"], json!("voting"));
    assert_eq!(b["electorate_size"], json!(6));
    assert_eq!(b["threshold"], json!(compute_threshold(6))); // 6 人 = 4 票
    assert_eq!(b["threshold"], json!(4));
    assert!(b["decided_at"].is_null());
    assert_eq!(b["package_sha256"], json!(SHA64));

    let (_, items) = env.list(1).await;
    assert_eq!(items.len(), 1);
    let mut elect: Vec<String> = items[0]["electorate"]
        .as_array()
        .unwrap()
        .iter()
        .map(|u| u.as_str().unwrap().to_string())
        .collect();
    let mut want = env.users.clone();
    elect.sort();
    want.sort();
    assert_eq!(elect, want, "快照必须恰为全体 active 用户");

    // change_log：提案 1 条 + 选民 6 条
    assert_eq!(env.log_count("update_proposals"), 1);
    assert_eq!(env.log_count("proposal_electorate"), 6);
}

#[tokio::test]
async fn four_approves_immediately_approved_and_local_retally_matches() {
    let env = env6();
    let id = env.create_id(0).await;
    for i in 0..3 {
        let (s, b) = env.vote(i, &id, "approve", None).await;
        assert_eq!(s, StatusCode::OK, "{b}");
        assert_eq!(b["status"], json!("voting"), "3 票未达线 {b}");
    }
    let (s, b) = env.vote(3, &id, "approve", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(b["status"], json!("approved"), "达到 4 票立即通过");
    assert!(!b["decided_at"].is_null());

    let (_, items) = env.list(5).await;
    assert_eq!(items[0]["status"], json!("approved"));
    assert_eq!(items[0]["approve_count"], json!(4));
    assert_eq!(items[0]["reject_count"], json!(0));
    assert!(!items[0]["decided_at"].is_null());
    assert_eq!(retally(&items[0]), ProposalStatus::Approved, "本地重算必须一致");

    // 状态变化产生第二条 update_proposals 日志（只追加）
    assert_eq!(env.log_count("update_proposals"), 2);
    assert_eq!(env.log_count("vote_events"), 4);
}

#[tokio::test]
async fn three_rejects_mathematical_veto() {
    let env = env6();
    let id = env.create_id(0).await;
    for i in 0..2 {
        let (_, b) = env.vote(i + 1, &id, "reject", None).await;
        assert_eq!(b["status"], json!("voting"), "2 票未达否决线 {b}");
    }
    let (_, b) = env.vote(3, &id, "reject", None).await;
    // reject_count 3 > electorate_size − threshold = 6 − 4 = 2 → rejected
    assert_eq!(b["status"], json!("rejected"), "3 反对必须数学否决");

    let (_, items) = env.list(0).await;
    assert_eq!(items[0]["status"], json!("rejected"));
    assert_eq!(retally(&items[0]), ProposalStatus::Rejected);
}

#[tokio::test]
async fn abstain_not_counted() {
    let env = env6();
    let id = env.create_id(0).await;
    env.vote(0, &id, "approve", None).await;
    env.vote(1, &id, "approve", None).await;
    env.vote(2, &id, "abstain", None).await;
    env.vote(3, &id, "abstain", None).await;
    let (_, b) = env.vote(4, &id, "reject", None).await;
    assert_eq!(b["status"], json!("voting"));
    assert_eq!(b["approve_count"], json!(2));
    assert_eq!(b["reject_count"], json!(1));

    let (_, items) = env.list(5).await;
    assert_eq!(items[0]["approve_count"], json!(2));
    assert_eq!(items[0]["reject_count"], json!(1));
    assert_eq!(retally(&items[0]), ProposalStatus::Voting);
}

#[tokio::test]
async fn user_created_after_snapshot_has_no_vote() {
    let env = env6();
    let id = env.create_id(0).await;

    // 快照后新建第 7 个 active 用户
    let late = seed_user(&env.state, "latecomer", "user");
    let late_tok = seed_session(&env.state, &late);
    let (s, b) = raw(
        &env.app,
        "POST",
        &format!("/api/v1/proposals/{id}/votes"),
        Some(&late_tok),
        Some(json!({ "ballot": "approve" })),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "快照外用户必须无投票权: {b}");
    assert_eq!(b["code"], json!("VALIDATION_ERROR"));

    let (_, items) = env.list(0).await;
    assert_eq!(items[0]["electorate_size"], json!(6));
    assert_eq!(items[0]["electorate"].as_array().unwrap().len(), 6);
    assert!(!items[0]["electorate"]
        .as_array()
        .unwrap()
        .iter()
        .any(|u| *u == json!(late)));
}

#[tokio::test]
async fn votes_rejected_after_final_status() {
    let env = env6();
    let id = env.create_id(0).await;
    for i in 0..4 {
        env.vote(i, &id, "approve", None).await;
    }
    assert_eq!(env.log_count("vote_events"), 4);

    // approved 是终态：快照内第 5 名选民再投必须被拒
    let (s, b) = env.vote(4, &id, "approve", None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "终态再投票必须被拒: {b}");
    assert_eq!(b["code"], json!("VALIDATION_ERROR"));

    // 流水只追加且未被污染：仍只有 4 条
    let (_, items) = env.list(0).await;
    assert_eq!(items[0]["vote_events"].as_array().unwrap().len(), 4);
    assert_eq!(env.log_count("vote_events"), 4);
    assert_eq!(items[0]["status"], json!("approved"), "被拒的投票不得改变状态");
}

#[tokio::test]
async fn changed_ballot_recounts_and_leaves_append_only_trail() {
    let env = env6();
    let id = env.create_id(0).await;
    for i in 1..4 {
        env.vote(i, &id, "approve", None).await; // 3 赞成，voting
    }
    env.vote(4, &id, "reject", None).await; // 3 赞成 1 反对：voting
    let (_, items) = env.list(0).await;
    assert_eq!(items[0]["status"], json!("voting"));

    // 改票 reject→approve：4 赞成 → 立即 approved（计票以 votes 当前态为准）
    let (s, b) = env.vote(4, &id, "approve", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(b["status"], json!("approved"), "改票必须重算: {b}");

    let (_, items) = env.list(0).await;
    // votes 表每人一行（当前态）
    let voter_votes: Vec<&Value> = items[0]["votes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|v| v["user_id"] == json!(env.users[4]))
        .collect();
    assert_eq!(voter_votes.len(), 1);
    assert_eq!(voter_votes[0]["ballot"], json!("approve"));

    // vote_events 只追加留痕：该选民两条流水，previous_ballot 首 NULL 次 reject
    let events: Vec<&Value> = items[0]["vote_events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["user_id"] == json!(env.users[4]))
        .collect();
    assert_eq!(events.len(), 2);
    assert!(events[0]["previous_ballot"].is_null(), "首票 previous 必须为 NULL");
    assert_eq!(events[0]["new_ballot"], json!("reject"));
    assert_eq!(events[1]["previous_ballot"], json!("reject"));
    assert_eq!(events[1]["new_ballot"], json!("approve"));
    assert_eq!(env.log_count("vote_events"), 5, "改票不删除旧流水");
    assert_eq!(retally(&items[0]), ProposalStatus::Approved);

    // 注：approved 回 voting 在 API 层不可达——validate_vote 关闭终态投票，
    // 该性质属 core tally_votes 纯函数测试范畴（阶段一已覆盖）。
}

#[tokio::test]
async fn withdraw_only_by_proposer_and_only_while_voting() {
    let env = env6();
    let id = env.create_id(0).await; // 提案人 = users[0]

    // 他人撤回 → PERMISSION_DENIED
    let (s, b) = env.withdraw(2, &id).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{b}");
    assert_eq!(b["code"], json!("PERMISSION_DENIED"));
    let (_, items) = env.list(0).await;
    assert_eq!(items[0]["status"], json!("voting"), "被拒撤回不得改状态");

    // 提案人撤回 → withdrawn + decided_at
    let (s, b) = env.withdraw(0, &id).await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(b["status"], json!("withdrawn"));
    assert!(!b["decided_at"].is_null());

    // 终态再撤回被拒
    let (s, _) = env.withdraw(0, &id).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // 终态投票同样关闭
    let (s, _) = env.vote(1, &id, "approve", None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    assert_eq!(env.log_count("update_proposals"), 2); // 创建 + 撤回
    let (_, items) = env.list(0).await;
    assert_eq!(items[0]["status"], json!("withdrawn"));
    assert_eq!(retally(&items[0]), ProposalStatus::Voting, "撤回非计票结果，存储态为准");
}

#[tokio::test]
async fn approved_cannot_be_withdrawn_by_proposer() {
    let env = env6();
    let id = env.create_id(0).await;
    for i in 0..4 {
        env.vote(i, &id, "approve", None).await;
    }
    let (s, b) = env.withdraw(0, &id).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "终态不可迁移: {b}");
    let (_, items) = env.list(0).await;
    assert_eq!(items[0]["status"], json!("approved"));
}

#[tokio::test]
async fn list_is_fully_public_and_named() {
    let env = env6();
    let id = env.create_id(0).await;
    env.vote(1, &id, "approve", None).await;
    env.vote(2, &id, "reject", None).await;

    // 任何登录用户（含未投票者 5）看到全部记名细节
    let (s, items) = env.list(5).await;
    assert_eq!(s, StatusCode::OK);
    let p = &items[0];
    assert_eq!(p["id"], json!(id));
    assert_eq!(p["votes"].as_array().unwrap().len(), 2);
    for v in p["votes"].as_array().unwrap() {
        assert!(v["user_id"].as_str().unwrap().starts_with("")); // 记名：user_id 直接可见
        assert!(v["ballot"].as_str().is_some());
        assert!(v["updated_at"].as_str().is_some());
    }
    let voter_ids: Vec<&str> = p["votes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["user_id"].as_str().unwrap())
        .collect();
    assert!(voter_ids.contains(&env.users[1].as_str()));
    assert!(voter_ids.contains(&env.users[2].as_str()));
    // vote_events 全量公开
    assert_eq!(p["vote_events"].as_array().unwrap().len(), 2);
    // 计票与门槛公开
    assert_eq!(p["threshold"], json!(4));
    assert_eq!(p["approve_count"], json!(1));
    assert_eq!(p["reject_count"], json!(1));
}

#[tokio::test]
async fn idempotency_replay_no_duplicate_effects() {
    let env = env6();
    let key = "demo-key-001";
    let (s1, b1) = env.create(0, Some(key)).await;
    let (s2, b2) = env.create(0, Some(key)).await;
    assert_eq!(s1, StatusCode::CREATED);
    assert_eq!(s2, StatusCode::CREATED, "重放必须返回缓存状态");
    assert_eq!(b1, b2, "重放必须返回同一响应");
    assert_eq!(env.log_count("update_proposals"), 1, "重放不得重复写 change_log");

    let id = b1["id"].as_str().unwrap().to_string();
    let vkey = "vote-key-42";
    let (_, vb1) = env.vote(1, &id, "approve", Some(vkey)).await;
    let (_, vb2) = env.vote(1, &id, "approve", Some(vkey)).await;
    assert_eq!(vb1, vb2);
    assert_eq!(env.log_count("vote_events"), 1, "改票幂等重放不得追加流水");
    let (_, items) = env.list(0).await;
    assert_eq!(items[0]["approve_count"], json!(1));

    // 不同 key → 新提案
    let (s3, b3) = env.create(0, Some("other-key")).await;
    assert_eq!(s3, StatusCode::CREATED);
    assert_ne!(b3["id"], b1["id"]);
}

#[tokio::test]
async fn voting_produces_no_automatic_effects() {
    let env = env6();
    // 基线：排除引导管理员等启动期记录，只检查投票产生的副作用
    let baseline: i64 = {
        let db = env.state.db.lock().unwrap();
        db.query_row("SELECT COALESCE(MAX(seq), 0) FROM change_log", [], |r| r.get(0)).unwrap()
    };
    let id = env.create_id(0).await;
    for i in 0..4 {
        env.vote(i, &id, "approve", None).await;
    }
    // approved 之后 change_log 只允许出现治理实体（无部署/发布类副作用记录）
    let db = env.state.db.lock().unwrap();
    let mut stmt = db.prepare("SELECT DISTINCT entity FROM change_log WHERE seq > ?1").unwrap();
    let entities: Vec<String> = stmt
        .query_map([baseline], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    for e in &entities {
        assert!(
            matches!(e.as_str(), "update_proposals" | "proposal_electorate" | "votes" | "vote_events"),
            "投票/通过不得触发其他实体写入: {e}"
        );
    }
    // 提案通过不写 schedules 等表
    let scheds: i64 = db
        .query_row("SELECT COUNT(*) FROM schedules", [], |r| r.get(0))
        .unwrap();
    assert_eq!(scheds, 0);
    let _ = id;
}

#[tokio::test]
async fn auth_and_input_validation() {
    let env = env6();

    // 未登录
    let (s, b) = call(&env.app, "GET", "/api/v1/proposals", None, None).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    assert_eq!(b["code"], json!("AUTH_REQUIRED"));
    let (s, _) = raw(&env.app, "POST", "/api/v1/proposals", None, Some(create_body()), None).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    // 缺字段
    let (s, b) = raw(
        &env.app,
        "POST",
        "/api/v1/proposals",
        Some(&env.tokens[0]),
        Some(json!({ "title": "x", "reason": "y", "package_name": "z" })),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(b["code"], json!("VALIDATION_ERROR"));
    assert!(b["fields"]
        .as_array()
        .unwrap()
        .iter()
        .any(|f| f["field"] == json!("package_sha256")));

    // sha256 格式错误
    let (s, b) = raw(
        &env.app,
        "POST",
        "/api/v1/proposals",
        Some(&env.tokens[0]),
        Some(json!({
            "title": "x", "reason": "y", "package_name": "z", "package_sha256": "not-hex"
        })),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(b["code"], json!("VALIDATION_ERROR"));

    // 非法 ballot
    let id = env.create_id(0).await;
    let (s, b) = env.vote(1, &id, "maybe", None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(b["code"], json!("VALIDATION_ERROR"));

    // 不存在的提案
    let (s, _) = env.vote(1, "no-such-uuid", "approve", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}
