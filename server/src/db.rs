use rusqlite::Connection;
use serde_json::Value;

pub fn now_utc() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

pub fn open(database_path: &str) -> Result<Connection, rusqlite::Error> {
    if let Some(parent) = std::path::Path::new(database_path).parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let conn = Connection::open(database_path)?;
    pragmas(&conn)?;
    Ok(conn)
}

pub fn open_memory() -> Result<Connection, rusqlite::Error> {
    let conn = Connection::open_in_memory()?;
    pragmas(&conn)?;
    Ok(conn)
}

fn pragmas(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "busy_timeout", 5000)?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    Ok(())
}

pub fn migrate(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(include_str!("schema.sql"))?;
    // ADR-7 只增不改：CREATE TABLE IF NOT EXISTS 不会给旧库补列。
    // extras 是 3.0 的增量列（可选 JSON 文本），旧库启动时补上，旧数据保持 NULL。
    if !has_column(conn, "schedule_entries", "extras")? {
        conn.execute("ALTER TABLE schedule_entries ADD COLUMN extras TEXT", [])?;
    }
    // 注销功能：users.revoked 标记列（账号行保留以维持治理外键；不占名额、内容不可见）。
    // 默认值 0，旧库补列后现有账号全部视为未注销。
    if !has_column(conn, "users", "revoked")? {
        conn.execute(
            "ALTER TABLE users ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    // 补列之后回填：存量 users 变更载荷是加列前写的，不含 revoked，
    // 客户端镜像因此分不清「已注销」和「停用」。缺字段的补一条 upsert（append-only，合法同步动作）。
    backfill_users_revoked(conn)?;
    // 3.0：time_config_id 允许 NULL（无作息用户只按节次比对）。
    // SQLite 不能直接去掉 NOT NULL，只能重建表；外键暂时关闭，RENAME 后引用回到 schedules。
    if column_not_null(conn, "schedules", "time_config_id")? {
        conn.execute_batch(
            "PRAGMA foreign_keys=OFF;
             BEGIN;
             CREATE TABLE schedules_new (
               id TEXT PRIMARY KEY,
               owner_id TEXT NOT NULL REFERENCES users(id),
               term_name TEXT NOT NULL,
               term_start_date TEXT NOT NULL,
               term_end_date TEXT NOT NULL,
               total_weeks INTEGER NOT NULL,
               time_config_id TEXT REFERENCES time_configs(id),
               status TEXT NOT NULL CHECK(status IN ('draft','published','archived')),
               is_current INTEGER NOT NULL DEFAULT 0,
               version INTEGER NOT NULL,
               published_at TEXT,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL,
               schema_version INTEGER NOT NULL
             );
             INSERT INTO schedules_new
               SELECT id, owner_id, term_name, term_start_date, term_end_date,
                      total_weeks, time_config_id, status, is_current, version,
                      published_at, created_at, updated_at, schema_version
               FROM schedules;
             DROP TABLE schedules;
             ALTER TABLE schedules_new RENAME TO schedules;
             CREATE UNIQUE INDEX IF NOT EXISTS idx_schedules_current
               ON schedules(owner_id, term_name) WHERE is_current = 1 AND status = 'published';
             COMMIT;
             PRAGMA foreign_keys=ON;",
        )?;
    }
    Ok(())
}

fn column_not_null(conn: &Connection, table: &str, column: &str) -> Result<bool, rusqlite::Error> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            let not_null: i64 = row.get(3)?;
            return Ok(not_null != 0);
        }
    }
    Ok(false)
}

fn has_column(conn: &Connection, table: &str, column: &str) -> Result<bool, rusqlite::Error> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn init_admin(
    conn: &Connection,
    admin_username: &str,
    fixed_password: &str,
) -> Result<(), rusqlite::Error> {
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))?;
    if count > 0 {
        return Ok(());
    }
    let username = sched_core::identity::normalize_username(admin_username);
    let hash = crate::auth::hash_password(fixed_password);
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_utc();
    conn.execute(
        "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, schema_version)
         VALUES (?1, ?2, ?3, ?4, 'admin', 'active', ?5, 1)",
        rusqlite::params![id, username, username, hash, now],
    )?;
    // 引导管理员也是共享记录：写 change_log 客户端才能同步到（password_hash 永不进同步流，§5.1）
    let payload = serde_json::json!({
        "id": id, "username": username, "display_name": username,
        "role": "admin", "status": "active", "avatar_text": null,
        "created_at": now, "schema_version": sched_core::types::SCHEMA_VERSION
    });
    append_change_log(conn, "users", &id, "upsert", &payload, None)?;
    Ok(())
}

/// §5.4：业务写入同事务内追加 change_log。调用方持有事务。
/// `users` 同步载荷列（与 `routes::identity::USER_PAYLOAD_COLS` 一致，此处内联避免跨模块耦合）。
const USERS_SYNC_COLS: &str =
    "id, username, display_name, role, status, avatar_text, created_at, schema_version, revoked";

/// 见 [`migrate`] 中的调用点：只对「最新一条 users 载荷缺 `revoked`」的账号补发一条 upsert。
///
/// 一次性作用：补过之后该账号最新的载荷已含 `revoked`，下次启动不会再补。
fn backfill_users_revoked(conn: &Connection) -> Result<(), rusqlite::Error> {
    let pending: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT u.id FROM users u
             WHERE COALESCE((
                 SELECT c.payload FROM change_log c
                 WHERE c.entity = 'users' AND c.entity_id = u.id
                 ORDER BY c.seq DESC LIMIT 1
             ), '') NOT LIKE '%\"revoked\"%'",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    for id in pending {
        let params: &[&dyn rusqlite::ToSql] = &[&id as &dyn rusqlite::ToSql];
        let payload = row_to_json_opt(conn, &format!("SELECT {USERS_SYNC_COLS} FROM users WHERE id = ?1"), params)?;
        if let Some(payload) = payload {
            append_change_log(conn, "users", &id, "upsert", &payload, None)?;
        }
    }
    Ok(())
}

pub fn append_change_log(
    conn: &Connection,
    entity: &str,
    entity_id: &str,
    op: &str,
    payload: &Value,
    actor_id: Option<&str>,
) -> Result<i64, rusqlite::Error> {
    conn.execute(
        "INSERT INTO change_log (entity, entity_id, op, payload, actor_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![entity, entity_id, op, payload.to_string(), actor_id, now_utc()],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn idempotency_lookup(
    conn: &Connection,
    user_id: &str,
    key: &str,
) -> Result<Option<String>, rusqlite::Error> {
    let mut stmt =
        conn.prepare("SELECT response FROM idempotency_keys WHERE user_id = ?1 AND key = ?2")?;
    let mut rows = stmt.query(rusqlite::params![user_id, key])?;
    match rows.next()? {
        Some(row) => Ok(Some(row.get(0)?)),
        None => Ok(None),
    }
}

pub fn idempotency_store(
    conn: &Connection,
    user_id: &str,
    key: &str,
    response: &str,
) -> Result<(), rusqlite::Error> {
    conn.execute(
        "INSERT OR IGNORE INTO idempotency_keys (user_id, key, response, created_at)
         VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![user_id, key, response, now_utc()],
    )?;
    Ok(())
}

/// 行 → JSON（ADR-MAIN-14）：revoked/is_current 映射 bool；payload 列解析为 JSON。
pub fn rows_to_json(
    conn: &Connection,
    sql: &str,
    params: &[&dyn rusqlite::ToSql],
) -> Result<Vec<Value>, rusqlite::Error> {
    let mut stmt = conn.prepare(sql)?;
    let cols: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = stmt.query(params)?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let mut map = serde_json::Map::new();
        for (i, name) in cols.iter().enumerate() {
            let v = match row.get_ref(i)? {
                rusqlite::types::ValueRef::Null => Value::Null,
                rusqlite::types::ValueRef::Integer(n) => {
                    if name == "revoked" || name == "is_current" {
                        Value::Bool(n != 0)
                    } else {
                        Value::from(n)
                    }
                }
                rusqlite::types::ValueRef::Real(f) => Value::from(f),
                rusqlite::types::ValueRef::Text(t) => {
                    let s = String::from_utf8_lossy(t).into_owned();
                    if name == "payload" {
                        serde_json::from_str(&s).unwrap_or(Value::String(s))
                    } else {
                        Value::String(s)
                    }
                }
                rusqlite::types::ValueRef::Blob(b) => Value::String(hex::encode(b)),
            };
            map.insert(name.clone(), v);
        }
        out.push(Value::Object(map));
    }
    Ok(out)
}

pub fn row_to_json_opt(
    conn: &Connection,
    sql: &str,
    params: &[&dyn rusqlite::ToSql],
) -> Result<Option<Value>, rusqlite::Error> {
    Ok(rows_to_json(conn, sql, params)?.into_iter().next())
}