//! SPEC-3.2 §4.1 容量：注册账号总数硬上限 6。
//!
//! 这是业务不变量，不是部署配置：`MAX_USERS` 只允许定义在这里，
//! 不得从 `.env` 读取（ADR-10；U1.2 防漂移测试会机械核对）。
//! 计数口径为 `COUNT(*) FROM users WHERE revoked = 0`——包含首启管理员、
//! 普通用户、active 与 disabled 账号；停用不释放名额，管理员注销释放名额。
//! 注销账号（revoked=1）行保留以维持治理外键，但不计入 6 人上限。

use rusqlite::Connection;

/// §4.1：服务器注册账号总数硬上限（含管理员与 disabled）。
pub const MAX_USERS: i64 = 6;

/// 当前账号总数（§4.1 人数口径；注销账号不占名额）。
pub fn user_count(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM users WHERE revoked = 0",
        [],
        |r| r.get(0),
    )
}

/// 容量判定单一实现：登录占坑与管理员建号共用（ADR-16「同一规则只实现一次」）。
///
/// 历史库若已超过 6 行，本函数恒为 true：只禁止新增，既有账号仍可登录。
pub fn capacity_reached(conn: &Connection) -> rusqlite::Result<bool> {
    Ok(user_count(conn)? >= MAX_USERS)
}
