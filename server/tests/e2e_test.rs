mod common;

use axum::body::Body;
use axum::http::Request;
use axum::Router;
use common::*;
use http_body_util::BodyExt;
use sched_server::state::AppState;
use serde_json::{json, Value};
use tower::ServiceExt;

fn q(state: &AppState, sql: &str, ps: &[&dyn rusqlite::ToSql]) -> Vec<Value> {
    let db = state.db.lock().unwrap();
    sched_server::db::rows_to_json(&db, sql, ps).unwrap()
}

async fn login_token(app: &Router, username: &str) -> String {
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "username": username, "password": TEST_PASSWORD }).to_string(),
        ))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), 200, "login failed for {username}");
    let cookie = resp.headers().get("set-cookie").unwrap().to_str().unwrap();
    cookie.split(';').next().unwrap().trim_start_matches("session=").to_string()
}

fn assert_no_password_hash(changes: &[Value]) {
    for c in changes {
        assert!(
            c["payload"].get("password_hash").is_none(),
            "password_hash leaked in sync: {c}"
        );
    }
}

#[tokio::test]
async fn e2e_publish_sync_discuss_govern_conflict() {
    let (app, state) = test_app();
    let admin = admin_token(&state);

    // 管理员建号（单元A）
    let (s, _) = call(&app, "POST", "/api/v1/admin/users", Some(&admin),
        Some(json!({ "username": "陈同学", "display_name": "陈同学" }))).await;
    assert!(s.is_success(), "create alice: {s}");
    let (s, _) = call(&app, "POST", "/api/v1/admin/users", Some(&admin),
        Some(json!({ "username": "李同学", "display_name": "李同学" }))).await;
    assert!(s.is_success(), "create bob: {s}");

    // 真实登录（单元A）
    let ta = login_token(&app, "陈同学").await;
    let tb = login_token(&app, "李同学").await;

    // 时间配置 + 草稿课表（单元B）
    let (s, body) = call(&app, "POST", "/api/v1/time-configs", Some(&ta), Some(json!({
        "name": "默认作息",
        "slots": [
            { "weekday": 1, "slot_no": 1, "label": "第1节", "start_time": "08:00", "end_time": "08:45" },
            { "weekday": 1, "slot_no": 2, "label": "第2节", "start_time": "08:55", "end_time": "09:40" }
        ]
    }))).await;
    assert!(s.is_success(), "config: {s} {body}");
    let config_id = q(&state, "SELECT id FROM time_configs WHERE name = '默认作息'", &[])[0]["id"]
        .as_str().unwrap().to_string();

    let weeks: Vec<i64> = (1..=16).collect();
    let (s, body) = call(&app, "POST", "/api/v1/schedules", Some(&ta), Some(json!({
        "term_name": "2026春季", "term_start_date": "2026-03-02", "term_end_date": "2026-06-21",
        "total_weeks": 16, "time_config_id": config_id,
        "entries": [ { "weekday": 1, "start_slot_no": 1, "end_slot_no": 2,
            "course_name": "高等数学", "teacher": "张明理", "location": "教一-305", "weeks": weeks } ]
    }))).await;
    assert!(s.is_success(), "draft: {s} {body}");
    let draft_id = q(&state, "SELECT id FROM schedules WHERE status = 'draft'", &[])[0]["id"]
        .as_str().unwrap().to_string();
    let logical_id = q(&state, "SELECT logical_entry_id FROM schedule_entries", &[])[0]
        ["logical_entry_id"].as_str().unwrap().to_string();

    // 草稿隔离（单元E）：bob 默认同步看不到 alice 的草稿
    let (s, body) = call(&app, "GET", "/api/v1/sync?since=0", Some(&tb), None).await;
    assert_eq!(s, 200);
    let changes = body["changes"].as_array().cloned().unwrap_or_default();
    assert_no_password_hash(&changes);
    assert!(
        changes.iter().filter(|c| c["entity"] == "schedules")
            .all(|c| c["payload"]["status"] != "draft"),
        "draft leaked to bob"
    );
    let cursor0 = body["cursor"].as_i64().unwrap();

    // 发布（单元B）：首发布 expectedBaseVersion=0
    let (s, body) = call(&app, "POST", &format!("/api/v1/schedules/{draft_id}/publish"),
        Some(&ta), Some(json!({ "expectedBaseVersion": 0 }))).await;
    assert!(s.is_success(), "publish: {s} {body}");

    // bob 全量同步见到公开课表（单元E+B）
    let (s, body) = call(&app, "GET", "/api/v1/sync?since=0", Some(&tb), None).await;
    assert_eq!(s, 200);
    let changes = body["changes"].as_array().unwrap();
    assert_no_password_hash(changes);
    assert!(changes.iter().any(|c| c["entity"] == "schedules" && c["payload"]["status"] == "published"));
    assert!(changes.iter().any(|c| c["entity"] == "schedule_entries"));
    assert!(changes.iter().any(|c| c["entity"] == "schedule_entry_weeks"));
    let cursor1 = body["cursor"].as_i64().unwrap();
    assert!(cursor1 > cursor0);

    // 感想（单元C）：所有者 alice 写，bob 禁止
    let refl_uri = format!("/api/v1/schedules/{draft_id}/entries/{logical_id}/reflection?date=2026-03-02");
    let (s, _) = call(&app, "PUT", &refl_uri, Some(&ta),
        Some(json!({ "content": "今天的高数课讲得真好，例题很清晰。" }))).await;
    assert!(s.is_success(), "reflection put: {s}");
    let (s, _) = call(&app, "PUT", &refl_uri, Some(&tb),
        Some(json!({ "content": "我也想写感想" }))).await;
    assert_eq!(s, 403);

    // 留言（单元C）：bob 根留言，alice 禁止根留言但可回复
    let msg_uri = format!("/api/v1/schedules/{draft_id}/entries/{logical_id}/messages?date=2026-03-02");
    let (s, _) = call(&app, "POST", &msg_uri, Some(&tb),
        Some(json!({ "target_type": "entry", "content": "同意，张老师的课确实好。" }))).await;
    assert!(s.is_success(), "root message: {s}");
    let (s, _) = call(&app, "POST", &msg_uri, Some(&ta),
        Some(json!({ "target_type": "entry", "content": "我是所有者不能根留言" }))).await;
    assert_eq!(s, 403);
    let root_msg_id = q(&state, "SELECT id FROM schedule_messages WHERE target_type = 'entry'", &[])[0]
        ["id"].as_str().unwrap().to_string();
    let (s, _) = call(&app, "POST", &format!("/api/v1/messages/{root_msg_id}/replies"),
        Some(&ta), Some(json!({ "content": "谢谢认可！" }))).await;
    assert!(s.is_success(), "owner reply: {s}");

    // 治理（单元D）：3 选民 threshold=2，两赞成即通过
    let (s, body) = call(&app, "POST", "/api/v1/proposals", Some(&ta), Some(json!({
        "title": "内核 3.1.0 更新", "reason": "修复同步边界问题",
        "package_name": "kernel-3.1.0.system.schedpkg", "package_sha256": "a".repeat(64)
    }))).await;
    assert!(s.is_success(), "proposal: {s} {body}");
    let proposal_id = q(&state, "SELECT id FROM update_proposals", &[])[0]["id"]
        .as_str().unwrap().to_string();
    let threshold = q(&state, "SELECT threshold FROM update_proposals", &[])[0]["threshold"]
        .as_i64().unwrap();
    assert_eq!(threshold, 2);
    let (s, _) = call(&app, "POST", &format!("/api/v1/proposals/{proposal_id}/votes"),
        Some(&tb), Some(json!({ "ballot": "approve" }))).await;
    assert!(s.is_success());
    let (s, _) = call(&app, "POST", &format!("/api/v1/proposals/{proposal_id}/votes"),
        Some(&ta), Some(json!({ "ballot": "approve" }))).await;
    assert!(s.is_success());
    let status = q(&state, "SELECT status FROM update_proposals", &[])[0]["status"]
        .as_str().unwrap().to_string();
    assert_eq!(status, "approved");

    // bob 增量同步见到讨论与治理全量记录（单元E+C+D）
    let (s, body) = call(&app, "GET", &format!("/api/v1/sync?since={cursor1}"), Some(&tb), None).await;
    assert_eq!(s, 200);
    let changes = body["changes"].as_array().unwrap();
    assert_no_password_hash(changes);
    for entity in ["reflections", "schedule_messages", "update_proposals", "votes", "vote_events"] {
        assert!(changes.iter().any(|c| c["entity"] == entity), "missing {entity} in incremental sync");
    }

    // 乐观锁 409（单元B）：编辑已发布→草稿 v2，过期基线被拒
    let (s, _) = call(&app, "PATCH", &format!("/api/v1/schedules/{draft_id}"),
        Some(&ta), Some(json!({}))).await;
    assert!(s.is_success(), "patch published: {s}");
    let draft2 = q(&state, "SELECT id FROM schedules WHERE status = 'draft' AND version = 2", &[])[0]
        ["id"].as_str().unwrap().to_string();
    let (s, body) = call(&app, "POST", &format!("/api/v1/schedules/{draft2}/publish"),
        Some(&ta), Some(json!({ "expectedBaseVersion": 0 }))).await;
    assert_eq!(s, 409, "stale base must 409: {body}");
    assert_eq!(body["code"], json!("SCHEDULE_VERSION_CONFLICT"));
    let (s, _) = call(&app, "POST", &format!("/api/v1/schedules/{draft2}/publish"),
        Some(&ta), Some(json!({ "expectedBaseVersion": 1 }))).await;
    assert!(s.is_success(), "replay publish: {s}");

    // stats 口径（单元E）：客户端镜像口径 = 非草稿（published+archived 历史版本均同步）
    let (s, body) = call(&app, "GET", "/api/v1/sync/stats", Some(&tb), None).await;
    assert_eq!(s, 200);
    assert_eq!(body["schedules"], json!(2), "published + archived counted: {body}");

    // dev-guide 免认证（基座）
    let (s, body) = call(&app, "GET", "/api/dev-guide", None, None).await;
    assert_eq!(s, 200);
    assert_eq!(body["devGuideVersion"], json!("DEV-GUIDE-3.0"));
}

#[tokio::test]
async fn e2e_idempotent_create_and_draft_visibility() {
    let (app, state) = test_app();
    let admin = admin_token(&state);
    let (s, _) = call(&app, "POST", "/api/v1/admin/users", Some(&admin),
        Some(json!({ "username": "王同学", "display_name": "王同学" }))).await;
    assert!(s.is_success());
    let tw = login_token(&app, "王同学").await;

    let (s, body) = call(&app, "POST", "/api/v1/time-configs", Some(&tw), Some(json!({
        "name": "作息A",
        "slots": [ { "weekday": 1, "slot_no": 1, "label": "第1节", "start_time": "08:00", "end_time": "08:45" } ]
    }))).await;
    assert!(s.is_success(), "{body}");
    let config_id = q(&state, "SELECT id FROM time_configs", &[])[0]["id"].as_str().unwrap().to_string();

    // 幂等键重放（单元B）：同 key 两次建草稿只落一条
    let key = "11111111-2222-4333-8444-555555555555";
    let draft_body = json!({
        "term_name": "2026秋季", "term_start_date": "2026-09-07", "term_end_date": "2027-01-10",
        "total_weeks": 18, "time_config_id": config_id, "entries": []
    });
    let post_with_key = |body: Value| {
        let app = app.clone();
        let tw = tw.clone();
        async move {
        let req = Request::builder()
            .method("POST")
            .uri("/api/v1/schedules")
            .header("content-type", "application/json")
            .header("cookie", format!("session={tw}"))
            .header("idempotency-key", key)
            .body(Body::from(body.to_string()))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null))
        }
    };
    let (s1, b1) = post_with_key(draft_body.clone()).await;
    let (s2, b2) = post_with_key(draft_body).await;
    assert!(s1.is_success(), "{b1}");
    assert!(s2.is_success(), "{b2}");
    assert_eq!(q(&state, "SELECT COUNT(*) AS n FROM schedules", &[])[0]["n"], json!(1));

    // 本人 includeDrafts=1 可见草稿（单元E）
    let (s, body) = call(&app, "GET", "/api/v1/sync?since=0&includeDrafts=1", Some(&tw), None).await;
    assert_eq!(s, 200);
    let changes = body["changes"].as_array().unwrap();
    assert!(changes.iter().any(|c| c["entity"] == "schedules" && c["payload"]["status"] == "draft"));
}