//! SPEC-3.0 §5.2 / §5.3 / §5.6 / §5.7 + ADR-6 —— 同步引擎（unit B）验收测试。
//!
//! 覆盖验收标准：
//! - poll 应用整批 + 游标前进 + `sync_state` 元数据（§5.3）；
//! - 空批极小响应（无 `changes` 键）按 0 条正常处理（§5.3）；
//! - `hasMore` 循环：单轮 500 上限、`full_resync` 跨页拉全（§5.3）；
//! - 游标持久化（文件库重开恢复）（§5.3 / §5.7）；
//! - 失败（畸形批次 / 5xx / 断网 / 指纹不符）游标一律不动（§5.3 / §11.5）；
//! - `full_resync` 修复被篡改与缺失的本地数据（§5.6）；
//! - `reconcile` 两口径：同口径实体严格相等、课表族本地 ≥ 远程（ADR-MAIN-28）；
//! - 断网：`Err` + `Disconnected`，镜像仍可读（§5.7 / §11.3 断网可读缓存）；
//! - 握手 schema 区间外：`SchemaMismatch` 且禁止读写（§5.2）；
//! - `polling_interval` = 30s / 120s（§5.3）。
//!
//! 数据用真实服务器端点写入（`/time-configs`、`/schedules`、`/proposals` 等），
//! 因此服务器公共口径 `/sync/stats` 与 change_log 天然一致，可用来验证对账；
//! 真实服务器造不出的响应（schema 区间外、畸形批次、5xx）走本文件内置的最小 TLS 桩。
//!
//! 注：`ureq` 与 `SyncEngine` 都是阻塞调用，故 tokio 必须 multi_thread 运行时。

mod common;

use common::*;

use sched_client::http::PinnedClient;
use sched_client::mirror::Mirror;
use sched_client::sync_engine::{
    polling_interval, reconcile_stats, schema_supported, ConnectionStatus, SyncEngine,
    SCHEDULE_FAMILY, SYNC_WHITELIST,
};
use sched_core::types::SCHEMA_VERSION;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

// ---------------------------------------------------------------------------
// 通用助手（本任务边界内自足，不进 common/mod.rs）
// ---------------------------------------------------------------------------

/// 学期锚点：2026-03-02 是周一，weekday 1 的课在当天上课（周 1）。
const TERM_START: &str = "2026-03-02";
const TERM_END: &str = "2026-03-30";
const LESSON_DATE: &str = "2026-03-02";

/// 当前登录用户的 id（直接落库的测试夹具需要真实 user id 作外键）。
fn user_id(client: &PinnedClient, token: &str) -> String {
    let resp = client.get("/api/v1/users/me", Some(token)).unwrap();
    assert_eq!(resp.status, 200, "{:?}", resp.body);
    resp.body["id"].as_str().unwrap().to_string()
}

/// 登录并取回会话令牌（`PinnedClient` 以 `session={token}` 发 Cookie）。
fn login(client: &PinnedClient, username: &str) -> String {
    let resp = client
        .post(
            "/api/v1/auth/login",
            None,
            &json!({ "username": username, "password": TEST_PASSWORD }),
            None,
        )
        .unwrap();
    assert_eq!(resp.status, 200, "login {username}: {:?}", resp.body);
    resp.set_cookie
        .expect("session cookie")
        .split(';')
        .next()
        .unwrap()
        .trim_start_matches("session=")
        .to_string()
}

/// `users` 表行回填 change_log：`init_admin` 建的 admin 早于任何写路径，
/// 不在日志里；不补一条的话服务器口径（`/sync/stats` 的 users）永远比镜像多 1，
/// 对账测试就无法验证"同口径相等"了。等价于真实部署里补录历史基线。
fn backfill_users_change_log(server: &TestServer) {
    let rows = {
        let db = server.state.db.lock().unwrap();
        sched_server::db::rows_to_json(
            &db,
            "SELECT id, username, display_name, role, status, avatar_text, created_at, schema_version \
             FROM users WHERE id NOT IN (SELECT entity_id FROM change_log WHERE entity = 'users')",
            &[] as &[&dyn rusqlite::ToSql],
        )
        .unwrap()
    };
    let db = server.state.db.lock().unwrap();
    for row in rows {
        let id = row["id"].as_str().unwrap().to_string();
        sched_server::db::append_change_log(&db, "users", &id, "upsert", &row, None).unwrap();
    }
}

fn max_seq(server: &TestServer) -> i64 {
    let db = server.state.db.lock().unwrap();
    db.query_row("SELECT COALESCE(MAX(seq), 0) FROM change_log", [], |r| r.get(0))
        .unwrap()
}

fn count_change_log(server: &TestServer) -> i64 {
    let db = server.state.db.lock().unwrap();
    db.query_row("SELECT COUNT(*) FROM change_log", [], |r| r.get(0))
        .unwrap()
}

/// 建一个含 weekday 1 两节的时间配置，返回 config id。
fn create_time_config(client: &PinnedClient, token: &str, name: &str) -> String {
    let body = json!({
        "name": name,
        "slots": [
            {"weekday": 1, "slot_no": 1, "label": "第1节", "start_time": "08:00", "end_time": "08:45"},
            {"weekday": 1, "slot_no": 2, "label": "第2节", "start_time": "08:50", "end_time": "09:35"}
        ]
    });
    let resp = client
        .post("/api/v1/time-configs", Some(token), &body, None)
        .unwrap();
    assert_eq!(resp.status, 201, "{:?}", resp.body);
    resp.body["config"]["id"].as_str().unwrap().to_string()
}

/// 建草稿课表：`entries` 个条目，每个覆盖周 1..=weeks。返回 {schedule, entries}。
fn create_draft(client: &PinnedClient, token: &str, config_id: &str, term: &str, weeks: i64, entries: usize) -> Value {
    let entry_weeks: Vec<i64> = (1..=weeks).collect();
    let entries_arr: Vec<Value> = (0..entries)
        .map(|i| {
            json!({
                "weekday": 1,
                "start_slot_no": 1,
                "end_slot_no": 2,
                "course_name": format!("高等数学{}", i + 1),
                "teacher": "张老师",
                "location": format!("一教10{}", i + 1),
                "weeks": entry_weeks,
            })
        })
        .collect();
    let body = json!({
        "term_name": term,
        "term_start_date": TERM_START,
        "term_end_date": TERM_END,
        "total_weeks": weeks,
        "time_config_id": config_id,
        "entries": entries_arr,
    });
    let resp = client.post("/api/v1/schedules", Some(token), &body, None).unwrap();
    assert_eq!(resp.status, 201, "{:?}", resp.body);
    resp.body
}

fn publish(client: &PinnedClient, token: &str, schedule_id: &str, expected_base_version: i64) -> Value {
    let resp = client
        .post(
            &format!("/api/v1/schedules/{schedule_id}/publish"),
            Some(token),
            &json!({ "expectedBaseVersion": expected_base_version }),
            None,
        )
        .unwrap();
    assert_eq!(resp.status, 200, "{:?}", resp.body);
    resp.body
}

/// 落一条感想（服务器同事务写表 + change_log）。
///
/// 说明：感想的写端点是 `PUT .../reflection`，而 [`PinnedClient`] 目前只暴露
/// `get`/`post`（写在线属子C），故此处不经 HTTP 而是直接按 §5.4 模式落库并记日志——
/// 与真实写路径产生的行/日志完全同形（payload 取 `SELECT *` 原文），
/// 因此 `/sync`、`/sync/stats` 与对账口径仍然真实。已回传主 Agent。
fn seed_reflection(
    server: &TestServer,
    author_id: &str,
    logical: &str,
    schedule_id: &str,
    entry_id: &str,
    content: &str,
) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = sched_server::db::now_utc();
    let snapshot = json!({ "id": entry_id, "logical_entry_id": logical }).to_string();
    let db = server.state.db.lock().unwrap();
    db.execute(
        "INSERT INTO reflections (id, author_id, logical_entry_id, entry_date, schedule_id_at_creation,
            source_entry_revision_id, current_entry_revision_id, entry_snapshot, link_status,
            content, created_at, updated_at, deleted_at, schema_version)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'active',?9,?10,?10,NULL,1)",
        rusqlite::params![id, author_id, logical, LESSON_DATE, schedule_id, entry_id, entry_id, snapshot, content, now],
    )
    .unwrap();
    let row = sched_server::db::rows_to_json(
        &db,
        "SELECT * FROM reflections WHERE id = ?1",
        rusqlite::params![&id],
    )
    .unwrap()
    .remove(0);
    sched_server::db::append_change_log(&db, "reflections", &id, "upsert", &row, Some(author_id)).unwrap();
    drop(db);
    id
}

/// 落一条根留言（同上：留言写端点带 date 查询参数与权限矩阵，此处按 §5.4 直接落库）。
fn seed_message(
    server: &TestServer,
    author_id: &str,
    schedule_id: &str,
    logical: &str,
    content: &str,
) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = sched_server::db::now_utc();
    let db = server.state.db.lock().unwrap();
    db.execute(
        "INSERT INTO schedule_messages (id, schedule_id, logical_entry_id, entry_date, author_id,
            target_type, target_reflection_id, parent_message_id, root_message_id, depth,
            target_snapshot, link_status, content, created_at, deleted_at, deleted_by, schema_version)
         VALUES (?1,?2,?3,?4,?5,'entry',NULL,NULL,NULL,0,NULL,'active',?6,?7,NULL,NULL,1)",
        rusqlite::params![id, schedule_id, logical, LESSON_DATE, author_id, content, now],
    )
    .unwrap();
    let row = sched_server::db::rows_to_json(
        &db,
        "SELECT * FROM schedule_messages WHERE id = ?1",
        rusqlite::params![&id],
    )
    .unwrap()
    .remove(0);
    sched_server::db::append_change_log(&db, "schedule_messages", &id, "upsert", &row, Some(author_id)).unwrap();
    drop(db);
    id
}

/// 创建提案（§7.5：全体 active 用户为选民快照）。返回 proposal id。
fn create_proposal(client: &PinnedClient, token: &str, title: &str) -> String {
    let resp = client
        .post(
            "/api/v1/proposals",
            Some(token),
            &json!({
                "title": title,
                "reason": "更新内核包",
                "package_name": "sched-plugin-demo.zip",
                "package_sha256": "ab".repeat(32),
            }),
            None,
        )
        .unwrap();
    assert_eq!(resp.status, 201, "{:?}", resp.body);
    resp.body["id"].as_str().unwrap().to_string()
}

fn cast_vote(client: &PinnedClient, token: &str, proposal_id: &str, ballot: &str) {
    let resp = client
        .post(
            &format!("/api/v1/proposals/{proposal_id}/votes"),
            Some(token),
            &json!({ "ballot": ballot }),
            None,
        )
        .unwrap();
    assert_eq!(resp.status, 200, "{:?}", resp.body);
}

/// 手工构造一条 `/sync` 形状的变更（篡改/污染镜像用）。
fn fake_change(seq: i64, entity: &str, entity_id: &str, op: &str, payload: Value) -> Value {
    json!({
        "seq": seq,
        "entity": entity,
        "entityId": entity_id,
        "op": op,
        "payload": payload,
        "createdAt": "2026-03-01T00:00:00Z",
    })
}

/// §5.6 断网 / §11.5 错误指纹用的死地址（绑一次立即释放，端口必然无人监听）。
fn dead_url() -> String {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = l.local_addr().unwrap();
    drop(l);
    format!("https://127.0.0.1:{}", addr.port())
}

// ---------------------------------------------------------------------------
// 最小 TLS 桩服务器（真实服务器造不出的响应）
// ---------------------------------------------------------------------------

struct StubTls {
    base_url: String,
    fingerprint: String,
    _stop: Arc<AtomicBool>,
}

impl Drop for StubTls {
    fn drop(&mut self) {
        self._stop.store(true, Ordering::SeqCst);
    }
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        401 => "Unauthorized",
        500 => "Internal Server Error",
        404 => "Not Found",
        _ => "Status",
    }
}

/// 起一个 rcgen 自签证书 + 手写 HTTP 响应的桩：按请求路径前缀返回固定状态码与 JSON。
/// 只服务 GET，一条连接一个请求（响应带 `Connection: close`）。
fn spawn_stub(routes: Vec<(&'static str, u16, &'static str)>) -> StubTls {
    let mut params = rcgen::CertificateParams::new(vec!["localhost".to_string()]).unwrap();
    params
        .distinguished_name
        .push(rcgen::DnType::CommonName, "sched-stub");
    let kp = rcgen::KeyPair::generate().unwrap();
    let cert = params.self_signed(&kp).unwrap();
    let mut h = Sha256::new();
    h.update(cert.der().as_ref());
    let fingerprint = hex::encode(h.finalize());

    let provider = rustls::crypto::ring::default_provider();
    let cfg = Arc::new(
        rustls::ServerConfig::builder_with_provider(Arc::new(provider))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(
                vec![rustls::pki_types::CertificateDer::from(cert.der().to_vec())],
                rustls::pki_types::PrivateKeyDer::Pkcs8(kp.serialize_der().into()),
            )
            .unwrap(),
    );

    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let stop_bg = stop.clone();
    std::thread::spawn(move || {
        while !stop_bg.load(Ordering::SeqCst) {
            let sock = match listener.accept() {
                Ok((s, _)) => s,
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(std::time::Duration::from_millis(5));
                    continue;
                }
                Err(_) => break,
            };
            let _ = sock.set_nonblocking(false);
            let Ok(conn) = rustls::ServerConnection::new(cfg.clone()) else {
                continue;
            };
            let mut stream = rustls::StreamOwned::new(conn, sock);
            let mut buf: Vec<u8> = Vec::new();
            let mut chunk = [0u8; 2048];
            while buf.len() < 65536 && !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                match stream.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => buf.extend_from_slice(&chunk[..n]),
                }
            }
            let head = String::from_utf8_lossy(&buf).to_string();
            let path = head.split_whitespace().nth(1).unwrap_or("/").to_string();
            let (status, body) = routes
                .iter()
                .find(|(p, _, _)| path.starts_with(p))
                .map(|(_, st, b)| (*st, *b))
                .unwrap_or((404, "{\"error\":\"not found\"}"));
            let resp = format!(
                "HTTP/1.1 {status} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                reason(status),
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        }
    });

    StubTls {
        base_url: format!("https://127.0.0.1:{}", addr.port()),
        fingerprint,
        _stop: stop,
    }
}

/// 兼容当前 core 的 hello（区间 [1,1]）。
const HELLO_OK: &str = r#"{"serverVersion":"3.0.0","schemaMin":1,"schemaMax":1,"devGuideVersion":"DEV-GUIDE-3.0","pluginGuideVersion":"PLUGIN-GUIDE-3.0","serverTime":"2026-03-05T10:00:00Z"}"#;

// ---------------------------------------------------------------------------
// 纯函数：§5.3 节奏 / §5.2 区间 / ADR-MAIN-28 两口径
// ---------------------------------------------------------------------------

#[test]
fn polling_interval_is_30s_when_active_and_120s_when_idle() {
    // §5.3：界面活跃每 30 秒，闲置每 120 秒。
    assert_eq!(polling_interval(true), std::time::Duration::from_secs(30));
    assert_eq!(polling_interval(false), std::time::Duration::from_secs(120));
}

#[test]
fn schema_supported_checks_core_version_against_server_range() {
    // §5.2 用 core 常量作判定，不在壳层复制版本号。
    assert!(schema_supported(SCHEMA_VERSION, SCHEMA_VERSION));
    assert!(schema_supported(1, 9));
    assert!(!schema_supported(SCHEMA_VERSION + 1, SCHEMA_VERSION + 3), "服务器过新");
    assert!(!schema_supported(0, SCHEMA_VERSION - 1), "服务器过旧");
    assert!(!schema_supported(9, 1), "空区间");
}

#[test]
fn reconcile_stats_implements_two_calibers() {
    let local = json!({
        "users": 2, "time_configs": 1, "time_slots": 2,
        "schedules": 3, "schedule_entries": 5, "schedule_entry_weeks": 9, "schedule_entry_identities": 5,
        "reflections": 1, "schedule_messages": 1, "update_proposals": 1,
        "proposal_electorate": 2, "votes": 1, "vote_events": 1
    });
    // 服务器口径：课表族只计非草稿（少 1 套），感想少 1 条（本地缺数据）。
    let remote = json!({
        "users": 2, "time_configs": 1, "time_slots": 2,
        "schedules": 2, "schedule_entries": 4, "schedule_entry_weeks": 7, "schedule_entry_identities": 4,
        "reflections": 2, "schedule_messages": 1, "update_proposals": 1,
        "proposal_electorate": 2, "votes": 1, "vote_events": 1
    });
    let out = reconcile_stats(&local, &remote);
    let obj = out.as_object().unwrap();
    assert_eq!(obj.len(), SYNC_WHITELIST.len());
    for e in SYNC_WHITELIST {
        let item = &out[*e];
        let keys: Vec<&String> = item.as_object().unwrap().keys().collect();
        assert_eq!(keys.len(), 3, "{e}: 应为 {{local,remote,ok}}，得到 {item}");
        for k in ["local", "remote", "ok"] {
            assert!(item.get(k).is_some(), "{e} 缺字段 {k}");
        }
    }
    // 同口径实体：严格相等
    assert_eq!(out["users"], json!({"local": 2, "remote": 2, "ok": true}));
    assert_eq!(out["proposal_electorate"]["ok"], json!(true));
    assert_eq!(out["reflections"]["ok"], json!(false), "同口径实体 local<remote = 缺数据");
    assert_eq!(out["reflections"]["local"], json!(1));
    // 课表族：local >= remote 即 ok（本人草稿使本地偏多）
    for e in SCHEDULE_FAMILY {
        assert_eq!(out[*e]["ok"], json!(true), "{e}: 草稿使 local>remote 应判 ok");
    }
    // 课表族 local < remote 必须判缺数据
    let lacking = json!({"schedules": 0, "schedule_entries": 0});
    let over = json!({"schedules": 1, "schedule_entries": 3});
    let gap = reconcile_stats(&lacking, &over);
    assert_eq!(gap["schedules"]["ok"], json!(false));
    assert_eq!(gap["schedule_entries"]["ok"], json!(false));
    assert_eq!(gap["schedule_entries"]["local"], json!(0));
    // 缺键按 0 计（保守暴露不等）
    let empty = reconcile_stats(&Value::Null, &json!({"users": 1}));
    assert_eq!(empty["users"], json!({"local": 0, "remote": 1, "ok": false}));
}

// ---------------------------------------------------------------------------
// §5.2 握手
// ---------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handshake_reads_hello_and_marks_connected() {
    let server = start_server().await;
    let mut engine = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &server.base_url,
        &server.fingerprint,
    );
    assert_eq!(engine.status(), ConnectionStatus::Disconnected, "未握手前不得谎报在线");
    assert_eq!(engine.last_sync_at(), None);

    let hello = engine.handshake().unwrap();
    assert_eq!(hello["serverVersion"], json!("3.0.0"));
    assert_eq!(hello["schemaMin"], json!(1));
    assert_eq!(hello["schemaMax"], json!(1));
    assert_eq!(hello["devGuideVersion"], json!("DEV-GUIDE-3.0"));
    assert!(hello["serverTime"].as_str().is_some());
    assert_eq!(engine.status(), ConnectionStatus::Connected);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handshake_schema_mismatch_forbids_read_and_write() {
    // §5.2：服务器 schemaMax=0（低于客户端 SCHEMA_VERSION=1）→ 拒绝读写。
    let stub = spawn_stub(vec![(
        "/api/v1/hello",
        200,
        r#"{"serverVersion":"9.9.9","schemaMin":7,"schemaMax":8,"devGuideVersion":"x","pluginGuideVersion":"y","serverTime":"2026-03-05T10:00:00Z"}"#,
    )]);
    let mut engine = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &stub.base_url,
        &stub.fingerprint,
    );
    let err = engine.handshake().unwrap_err();
    assert!(err.contains("schema"), "{err}");
    assert!(err.contains("新包"), "界面提示文案应指向获取新包：{err}");
    assert_eq!(engine.status(), ConnectionStatus::SchemaMismatch);

    // 禁止读写：三条读写路径全部被拒绝，且不碰镜像（游标保持 0）。
    assert!(engine.poll_once("irrelevant").is_err());
    assert!(engine.full_resync("irrelevant").is_err());
    assert!(engine.reconcile("irrelevant").is_err());
    assert_eq!(engine.status(), ConnectionStatus::SchemaMismatch);
    assert_eq!(engine.mirror().cursor().unwrap(), 0);
    assert_eq!(engine.mirror().stats().unwrap()["users"], json!(0));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handshake_rejects_server_with_wrong_fingerprint() {
    // §11.5：引擎经 PinnedClient 继承钉扎，指纹不符 → Err + Disconnected。
    let server = start_server().await;
    let mut engine = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &server.base_url,
        &"cd".repeat(32),
    );
    let err = engine.handshake().unwrap_err();
    assert!(
        err.to_lowercase().contains("tls") || err.to_lowercase().contains("fingerprint"),
        "应报告 TLS/指纹失败：{err}"
    );
    assert_eq!(engine.status(), ConnectionStatus::Disconnected);
    assert!(engine.poll_once("x").is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn malformed_fingerprint_is_reported_and_disconnected() {
    let server = start_server().await;
    let mut engine = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &server.base_url,
        "not-hex-at-all",
    );
    let err = engine.handshake().unwrap_err();
    assert!(err.contains("fingerprint"), "{err}");
    assert_eq!(engine.status(), ConnectionStatus::Disconnected);
}

// ---------------------------------------------------------------------------
// §5.3 poll：应用 + 游标前进 + 空批
// ---------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn poll_once_applies_batch_advances_cursor_and_persists_meta() {
    let server = start_server().await;
    let client = PinnedClient::new(&server.base_url, &server.fingerprint).unwrap();
    let admin = login(&client, "admin");
    backfill_users_change_log(&server);
    create_time_config(&client, &admin, "默认配置");
    let total = max_seq(&server);
    assert!(total > 0);

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("data").join("mirror.db");
    let mut engine = SyncEngine::new(
        Mirror::open(&path).unwrap(),
        &server.base_url,
        &server.fingerprint,
    );
    engine.handshake().unwrap();

    let out = engine.poll_once(&admin).unwrap();
    assert_eq!(out.applied as i64, total, "首批把全部已提交变更落地");
    assert_eq!(out.cursor, total);
    assert!(!out.has_more, "少于 500 条不该报 hasMore");
    assert_eq!(engine.status(), ConnectionStatus::Connected);
    assert!(engine.last_sync_at().is_some(), "§5.3 需显示数据截止时间");

    // 游标与元数据必须持久化在文件库上（§5.3 / §5.7 崩溃重放的前提）
    let meta = engine.mirror().sync_meta().unwrap();
    assert_eq!(meta["cursor"], json!(total));
    assert_eq!(meta["server_url"], json!(server.base_url));
    assert_eq!(meta["cert_fingerprint"], json!(server.fingerprint));
    assert!(meta["last_sync_at"].as_str().is_some());
    assert_eq!(engine.mirror().row_count("time_configs").unwrap(), 1);
    assert_eq!(engine.mirror().row_count("time_slots").unwrap(), 2);
    assert_eq!(engine.mirror().row_count("users").unwrap(), 1);

    // §5.3 空批极小响应：只有 cursor + hasMore:false，也要正常返回 0 条
    let again = engine.poll_once(&admin).unwrap();
    assert_eq!(again.applied, 0);
    assert_eq!(again.cursor, total);
    assert!(!again.has_more);

    // 重开文件库：游标与数据都还在（引擎从 sync_state 恢复数据截止时间）
    drop(engine);
    let mut engine2 = SyncEngine::new(
        Mirror::open(&path).unwrap(),
        &server.base_url,
        &server.fingerprint,
    );
    assert_eq!(engine2.mirror().cursor().unwrap(), total);
    assert!(engine2.last_sync_at().is_some(), "重启后仍应显示数据截止时间");
    let _ = engine2.poll_once(&admin);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn poll_once_applies_only_500_and_full_resync_pages_until_has_more_false() {
    // §5.3 limit 上限 500 + §5.6 全量重拉循环。
    let server = start_server().await;
    let client = PinnedClient::new(&server.base_url, &server.fingerprint).unwrap();
    let admin = login(&client, "admin");
    backfill_users_change_log(&server);
    let config_id = create_time_config(&client, &admin, "默认配置");
    // 3 条目 × 200 周 = 600 条周变更，加条目/身份/课表/配置/用户远超 500。
    create_draft(&client, &admin, &config_id, "2026春", 200, 3);
    let total = max_seq(&server);
    assert!(total > 500, "样本必须跨页，得到 {total}");

    let mut engine = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &server.base_url,
        &server.fingerprint,
    );
    engine.handshake().unwrap();

    let first = engine.poll_once(&admin).unwrap();
    assert_eq!(first.applied, 500, "单轮必须尊重 500 上限");
    assert!(first.has_more);
    assert!(first.cursor < total);

    let second = engine.poll_once(&admin).unwrap();
    assert_eq!(first.applied + second.applied, total as usize, "逐页拉完");
    assert_eq!(second.cursor, total);
    assert!(!second.has_more);

    // full_resync：丢弃 + 归零 + 循环到 hasMore=false，一次调用即拉全量
    let mut fresh = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &server.base_url,
        &server.fingerprint,
    );
    fresh.handshake().unwrap();
    let full = fresh.full_resync(&admin).unwrap();
    assert_eq!(full.applied, total as usize);
    assert_eq!(full.cursor, total);
    assert!(!full.has_more);
    assert_eq!(fresh.mirror().row_count("schedule_entry_weeks").unwrap(), 600);
    assert_eq!(fresh.mirror().row_count("schedules").unwrap(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_batch_leaves_cursor_untouched() {
    // §5.3 / §5.7：应用失败 → 游标不前进，整批不落库（崩溃重放无副作用）。
    let stub = spawn_stub(vec![
        ("/api/v1/hello", 200, HELLO_OK),
        (
            "/api/v1/sync",
            200,
            r#"{"changes":[{"seq":1,"entity":"reflections","entityId":"r1","op":"rename","payload":{"id":"r1"}}],"cursor":1,"hasMore":false}"#,
        ),
    ]);
    let mut engine = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &stub.base_url,
        &stub.fingerprint,
    );
    engine.handshake().unwrap();
    let err = engine.poll_once("token").unwrap_err();
    assert!(err.contains("apply"), "{err}");
    assert_eq!(engine.mirror().cursor().unwrap(), 0, "失败批次绝不推进游标");
    assert_eq!(engine.mirror().row_count("reflections").unwrap(), 0);

    // 5xx：按连接失败处理（Disconnected + 游标不动）
    let bad = spawn_stub(vec![
        ("/api/v1/hello", 200, HELLO_OK),
        ("/api/v1/sync", 500, r#"{"error":{"code":"INTERNAL"}}"#),
    ]);
    let mut engine2 = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &bad.base_url,
        &bad.fingerprint,
    );
    engine2.handshake().unwrap();
    assert_eq!(engine2.status(), ConnectionStatus::Connected);
    let err = engine2.poll_once("token").unwrap_err();
    assert!(err.contains("500"), "{err}");
    assert_eq!(engine2.status(), ConnectionStatus::Disconnected);
    assert_eq!(engine2.mirror().cursor().unwrap(), 0);

    // 响应缺 cursor 字段 → 报错且不动游标
    let odd = spawn_stub(vec![
        ("/api/v1/hello", 200, HELLO_OK),
        ("/api/v1/sync", 200, r#"{"changes":[],"hasMore":false}"#),
    ]);
    let mut engine3 = SyncEngine::new(Mirror::open_memory().unwrap(), &odd.base_url, &odd.fingerprint);
    engine3.handshake().unwrap();
    assert!(engine3.poll_once("token").is_err());
    assert_eq!(engine3.mirror().cursor().unwrap(), 0);
}

// ---------------------------------------------------------------------------
// §5.7 / §11.3 断网：Err + Disconnected，缓存仍可读
// ---------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn offline_keeps_cursor_and_cache_readable() {
    let server = start_server().await;
    let client = PinnedClient::new(&server.base_url, &server.fingerprint).unwrap();
    let admin = login(&client, "admin");
    backfill_users_change_log(&server);
    let config_id = create_time_config(&client, &admin, "默认配置");
    let draft = create_draft(&client, &admin, &config_id, "2026春", 2, 1);
    let schedule_id = draft["schedule"]["id"].as_str().unwrap().to_string();
    publish(&client, &admin, &schedule_id, 0);
    let total = max_seq(&server);

    let mut engine = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &server.base_url,
        &server.fingerprint,
    );
    engine.handshake().unwrap();
    let out = engine.poll_once(&admin).unwrap();
    assert_eq!(out.cursor, total);
    assert_eq!(engine.mirror().row_count("schedules").unwrap(), 1);
    let cutoff = engine.last_sync_at().unwrap().to_string();

    // 断网：新引擎指向已关闭的地址（真实场景=服务器停止，手动重试）
    let mut offline = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &dead_url(),
        &server.fingerprint,
    );
    let err = offline.handshake().unwrap_err();
    assert!(!err.is_empty());
    assert_eq!(offline.status(), ConnectionStatus::Disconnected);
    let err = offline.poll_once(&admin).unwrap_err();
    assert!(err.contains("transport") || err.contains("tls"), "{err}");
    assert_eq!(offline.mirror().cursor().unwrap(), 0, "断网绝不改游标");
    assert!(offline.last_sync_at().is_none());

    // 已同步过的镜像在断网时照常读（§5.7 读本地缓存 + 显示数据截止时间）
    assert_eq!(engine.status(), ConnectionStatus::Connected);
    let rows = engine.mirror().query("schedules").unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["term_name"], json!("2026春"));
    assert_eq!(engine.mirror().row_count("time_slots").unwrap(), 2);
    assert_eq!(engine.mirror().cursor().unwrap(), total);
    assert_eq!(engine.last_sync_at().unwrap(), cutoff);
}

// ---------------------------------------------------------------------------
// §5.6 重新同步修复 + 对账
// ---------------------------------------------------------------------------

/// 真实全链路数据：公开课表 + 感想 + 留言 + 提案 + 记名投票（§11.3 同步范围）。
struct Dataset {
    server: TestServer,
    admin: String,
    alice: String,
}

async fn seed_dataset(term: &str) -> Dataset {
    let server = start_server().await;
    let client = PinnedClient::new(&server.base_url, &server.fingerprint).unwrap();
    let admin = login(&client, "admin");
    let admin_id = user_id(&client, &admin);
    let alice_id = seed_user(&server, "alice");
    let alice = login(&client, "alice");
    backfill_users_change_log(&server);

    let config_id = create_time_config(&client, &admin, "默认配置");
    let draft = create_draft(&client, &admin, &config_id, term, 2, 1);
    let schedule_id = draft["schedule"]["id"].as_str().unwrap().to_string();
    let logical = draft["entries"][0]["logical_entry_id"].as_str().unwrap().to_string();
    let entry_id = draft["entries"][0]["id"].as_str().unwrap().to_string();
    publish(&client, &admin, &schedule_id, 0);
    seed_reflection(&server, &admin_id, &logical, &schedule_id, &entry_id, "这堂课讲得很好");
    seed_message(&server, &alice_id, &schedule_id, &logical, "补充一点疑问");

    // 一份留在草稿态的课表：使课表族 local > remote（ADR-MAIN-28 口径的来源）
    let _ = create_draft(&client, &admin, &config_id, "2026秋草稿", 1, 1);

    let proposal_id = create_proposal(&client, &admin, "更新插件包");
    cast_vote(&client, &admin, &proposal_id, "approve");
    cast_vote(&client, &alice, &proposal_id, "reject");

    Dataset {
        server,
        admin,
        alice,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn synced_cache_holds_public_schedules_reflections_messages_and_votes() {
    // §11.3：经握手同步到公开课表、感想、留言、提案与记名投票记录。
    let ds = seed_dataset("2026春").await;
    let server = &ds.server;

    let mut engine = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &server.base_url,
        &server.fingerprint,
    );
    engine.handshake().unwrap();
    let out = engine.full_resync(&ds.admin).unwrap();
    assert!(!out.has_more);
    assert_eq!(out.cursor, max_seq(server));
    assert_eq!(out.applied as i64, count_change_log(server));

    let m = engine.mirror();
    let schedules = m.query("schedules").unwrap();
    assert_eq!(schedules.len(), 2, "已发布 + 本人草稿（includeDrafts=1）");
    assert!(schedules.iter().any(|s| s["status"] == json!("published")));
    assert_eq!(m.row_count("schedule_entries").unwrap(), 2);
    assert!(!m.query("reflections").unwrap().is_empty());
    assert_eq!(m.query("reflections").unwrap()[0]["content"], json!("这堂课讲得很好"));
    assert_eq!(m.query("schedule_messages").unwrap()[0]["content"], json!("补充一点疑问"));
    assert_eq!(m.row_count("update_proposals").unwrap(), 1);
    assert_eq!(m.row_count("proposal_electorate").unwrap(), 2);
    assert_eq!(m.row_count("votes").unwrap(), 2, "记名投票：两条票");
    assert_eq!(m.row_count("vote_events").unwrap(), 2);
    let ballots: Vec<String> = m
        .query("votes")
        .unwrap()
        .into_iter()
        .map(|v| v["ballot"].as_str().unwrap().to_string())
        .collect();
    assert!(ballots.iter().any(|b| b == "approve") && ballots.iter().any(|b| b == "reject"));
    // users 不含口令散列（§5.1 纵深防御，镜像只拿公开字段）
    for u in m.query("users").unwrap() {
        assert!(u.get("password_hash").is_none(), "{u}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reconcile_reports_ok_for_healthy_mirror_with_local_drafts() {
    // §5.6 每日首次启动校验：一致时全 ok；课表族因本地草稿而 local>remote 仍判 ok。
    let ds = seed_dataset("2026春").await;
    let server = &ds.server;
    let mut engine = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &server.base_url,
        &server.fingerprint,
    );
    engine.handshake().unwrap();
    engine.full_resync(&ds.admin).unwrap();

    let report = engine.reconcile(&ds.admin).unwrap();
    for e in SYNC_WHITELIST {
        assert_eq!(report[*e]["ok"], json!(true), "{e}: {}", report[*e]);
    }
    // 同口径实体逐键相等
    for e in ["users", "time_configs", "time_slots", "reflections", "schedule_messages", "update_proposals", "proposal_electorate", "votes", "vote_events"] {
        assert_eq!(report[e]["local"], report[e]["remote"], "{e}");
    }
    // 课表族本地偏多（草稿因人而异），仍 ok
    assert!(report["schedules"]["local"].as_i64().unwrap() > report["schedules"]["remote"].as_i64().unwrap());

    // 对账只读：不改游标也不写数据
    let before = engine.mirror().stats().unwrap();
    let cursor_before = engine.mirror().cursor().unwrap();
    let _ = engine.reconcile(&ds.admin).unwrap();
    assert_eq!(engine.mirror().stats().unwrap(), before);
    assert_eq!(engine.mirror().cursor().unwrap(), cursor_before);
    let _ = ds.alice;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reconcile_flags_missing_local_data() {
    // local < remote：同口径实体与课表族都必须判为缺数据（上层据此提示重新同步）。
    let ds = seed_dataset("2026春").await;
    let server = &ds.server;
    let client = PinnedClient::new(&server.base_url, &server.fingerprint).unwrap();

    let mut engine = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &server.base_url,
        &server.fingerprint,
    );
    engine.handshake().unwrap();
    // 先只拉一批（此时游标已到位），再在服务器上继续写入 → 本地落后
    engine.poll_once(&ds.admin).unwrap();

    // 本地不再 poll，服务器继续写入 3 套已发布课表（各带一条感想）→ 本地必然落后。
    // 需要 3 套：镜像里已有 3 行课表（1 发布 + 2 草稿），课表族口径是 local>=remote，
    // 少于 3 套新发布会被既有草稿行数掩盖。
    let config_id = create_time_config(&client, &ds.admin, "第二套配置");
    let admin_id = user_id(&client, &ds.admin);
    for term in ["2027春", "2028春", "2029春"] {
        let draft = create_draft(&client, &ds.admin, &config_id, term, 1, 1);
        let sid = draft["schedule"]["id"].as_str().unwrap().to_string();
        let logical = draft["entries"][0]["logical_entry_id"].as_str().unwrap().to_string();
        let entry_id = draft["entries"][0]["id"].as_str().unwrap().to_string();
        publish(&client, &ds.admin, &sid, 0);
        seed_reflection(server, &admin_id, &logical, &sid, &entry_id, &format!("{term}的感想尚未同步"));
    }

    let report = engine.reconcile(&ds.admin).unwrap();
    assert_eq!(report["reflections"]["ok"], json!(false), "{}", report["reflections"]);
    assert_eq!(report["time_configs"]["ok"], json!(false), "{}", report["time_configs"]);
    assert!(report["schedules"]["local"].as_i64().unwrap() < report["schedules"]["remote"].as_i64().unwrap());
    assert_eq!(report["schedules"]["ok"], json!(false), "课表族 local<remote 即缺数据");
    assert_eq!(report["users"]["ok"], json!(true), "未受影响的实体仍应相等");

    // 修复：poll_once 追平后全部 ok
    engine.poll_once(&ds.admin).unwrap();
    let after = engine.reconcile(&ds.admin).unwrap();
    for e in SYNC_WHITELIST {
        assert_eq!(after[*e]["ok"], json!(true), "{e}: {}", after[*e]);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn full_resync_repairs_tampered_and_missing_rows() {
    // §5.6：丢弃本地镜像 + 游标归零 + 全量重拉，能同时清掉凭空多出的行与补回被删的行。
    let ds = seed_dataset("2026春").await;
    let server = &ds.server;
    let mut engine = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &server.base_url,
        &server.fingerprint,
    );
    engine.handshake().unwrap();
    engine.full_resync(&ds.admin).unwrap();
    let good = engine.reconcile(&ds.admin).unwrap();

    // 篡改两类都要能修：本地凭空多出的行（伪造感想 + 伪造节次）与被删掉的真实行（删一票）。
    let vote_key = {
        let v = engine.mirror().query("votes").unwrap().remove(0);
        format!(
            "{}:{}",
            v["proposal_id"].as_str().unwrap(),
            v["user_id"].as_str().unwrap()
        )
    };
    engine
        .mirror_mut()
        .apply_changes(&[
            fake_change(
                999_999,
                "reflections",
                "ghost",
                "upsert",
                json!({"id": "ghost", "content": "伪造", "schema_version": 1}),
            ),
            fake_change(999_998, "votes", &vote_key, "delete", json!({"proposal_id": "p", "user_id": "u"})),
            fake_change(999_997, "time_slots", "fake-slot", "upsert", json!({"id": "fake-slot"})),
        ])
        .unwrap();
    engine.mirror_mut().set_cursor(999_999).unwrap();
    let broken = engine.reconcile(&ds.admin).unwrap();
    assert_eq!(broken["reflections"]["ok"], json!(false), "凭空多出的行要报出来：{}", broken["reflections"]);
    assert_eq!(broken["time_slots"]["ok"], json!(false), "{}", broken["time_slots"]);
    assert_eq!(broken["votes"]["ok"], json!(false), "被删掉的真实行要报出来：{}", broken["votes"]);

    // 重新同步：游标归零后全量重拉，恢复与服务器一致
    let out = engine.full_resync(&ds.admin).unwrap();
    assert_eq!(out.cursor, max_seq(server), "游标必须重算为日志末尾，而不是残留 999999");
    assert!(engine
        .mirror()
        .query("reflections")
        .unwrap()
        .iter()
        .all(|r| r["id"] != json!("ghost")), "伪造行必须被丢弃");
    assert_eq!(engine.mirror().row_count("reflections").unwrap(), 1);
    assert_eq!(engine.mirror().row_count("time_slots").unwrap(), 2);
    assert_eq!(engine.mirror().row_count("votes").unwrap(), 2, "缺失行必须补回");
    let repaired = engine.reconcile(&ds.admin).unwrap();
    assert_eq!(repaired, good, "修复后对账结果应与健康时逐键一致");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn full_resync_keeps_cache_when_first_page_fails() {
    // CR-04：先验证认证与首屏成功，再清空正式库；失败时旧镜像/游标/可读性全部保持。
    let seed = |engine: &mut SyncEngine| {
        engine
            .mirror_mut()
            .apply_changes(&[fake_change(
                1,
                "time_slots",
                "keep-me",
                "upsert",
                json!({"id": "keep-me", "schema_version": 1}),
            )])
            .unwrap();
        engine.mirror_mut().set_cursor(1).unwrap();
    };
    let assert_intact = |engine: &SyncEngine| {
        assert_eq!(engine.mirror().cursor().unwrap(), 1, "游标不得归零");
        assert_eq!(engine.mirror().row_count("time_slots").unwrap(), 1);
        let rows = engine.mirror().query("time_slots").unwrap();
        assert_eq!(rows[0]["id"], json!("keep-me"), "断网仍可读缓存");
    };

    // 401：会话失效
    let unauthorized = spawn_stub(vec![
        ("/api/v1/hello", 200, HELLO_OK),
        ("/api/v1/sync", 401, r#"{"code":"AUTH_REQUIRED"}"#),
    ]);
    let mut engine = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &unauthorized.base_url,
        &unauthorized.fingerprint,
    );
    engine.handshake().unwrap();
    seed(&mut engine);
    let err = engine.full_resync("expired").unwrap_err();
    assert!(err.contains("401"), "{err}");
    assert_eq!(engine.status(), ConnectionStatus::Disconnected);
    assert_intact(&engine);

    // 500：服务端错误
    let failing = spawn_stub(vec![
        ("/api/v1/hello", 200, HELLO_OK),
        ("/api/v1/sync", 500, r#"{"code":"INTERNAL"}"#),
    ]);
    let mut engine = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &failing.base_url,
        &failing.fingerprint,
    );
    engine.handshake().unwrap();
    seed(&mut engine);
    assert!(engine.full_resync("token").is_err());
    assert_intact(&engine);

    // 首屏畸形：changes 不是数组
    let malformed = spawn_stub(vec![
        ("/api/v1/hello", 200, HELLO_OK),
        ("/api/v1/sync", 200, r#"{"changes":{},"cursor":2,"hasMore":false}"#),
    ]);
    let mut engine = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &malformed.base_url,
        &malformed.fingerprint,
    );
    engine.handshake().unwrap();
    seed(&mut engine);
    assert!(engine.full_resync("token").is_err());
    assert_intact(&engine);

    // 断网：握手都失败，full_resync 更不得先清库
    let mut offline = SyncEngine::new(
        Mirror::open_memory().unwrap(),
        &dead_url(),
        &unauthorized.fingerprint,
    );
    seed(&mut offline);
    assert!(offline.full_resync("token").is_err());
    assert_intact(&offline);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn crash_replay_after_partial_batch_is_side_effect_free() {
    // §5.7：同步中途崩溃时游标未前进 → 重启后从旧游标重放，幂等应用不留重复行。
    let ds = seed_dataset("2026春").await;
    let server = &ds.server;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mirror.db");

    let stats;
    let total;
    {
        let mut engine = SyncEngine::new(
            Mirror::open(&path).unwrap(),
            &server.base_url,
            &server.fingerprint,
        );
        engine.handshake().unwrap();
        let out = engine.poll_once(&ds.admin).unwrap();
        total = out.cursor;
        stats = engine.mirror().stats().unwrap();
        assert!(total > 0);
    }

    // 模拟"整批已落库、游标尚未持久化就断电"：把 sync_state.cursor 打回 0（外部改库）。
    {
        let raw = rusqlite::Connection::open(&path).unwrap();
        raw.execute("UPDATE sync_state SET cursor = 0 WHERE id = 1", [])
            .unwrap();
    }

    let mut reopened = SyncEngine::new(
        Mirror::open(&path).unwrap(),
        &server.base_url,
        &server.fingerprint,
    );
    reopened.handshake().unwrap();
    assert_eq!(reopened.mirror().cursor().unwrap(), 0, "重启看到的就是未前进的游标");
    let replay = reopened.poll_once(&ds.admin).unwrap();
    assert_eq!(replay.cursor, total, "重放把同一批再应用一次后回到末尾");
    assert_eq!(
        reopened.mirror().stats().unwrap(),
        stats,
        "重放绝不产生重复行（幂等应用无副作用）"
    );
    // 与全量重拉结果一致（§5.6 两种修复路径同终点）
    let full = reopened.full_resync(&ds.admin).unwrap();
    assert_eq!(full.cursor, max_seq(server));
    assert_eq!(reopened.mirror().stats().unwrap(), stats);
}
