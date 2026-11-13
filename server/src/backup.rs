//! §9.1 / CR-06：SQLite 在线备份。
//!
//! 约束（审计要求）：启动立即备份；按自然日 + 固定时区（UTC）调度；同日多次运行
//! 不覆盖（文件名带时间）；写临时文件、`PRAGMA integrity_check` 校验后原子 rename；
//! 只有完整备份进入保留集合；文件库用独立只读连接，内存库回退到共享连接。

use crate::state::AppState;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// 保留最近 7 份完整备份。
const RETENTION: usize = 7;
/// 每日备份时刻（UTC 03:00，避开北京时间白天使用高峰）。
const RUN_HOUR_UTC: u32 = 3;

pub fn spawn_daily(state: AppState) {
    tokio::spawn(async move {
        loop {
            // 启动立即补一份，避免"首日空窗"（CR-06）。
            let snapshot = state.clone();
            match tokio::task::spawn_blocking(move || run_backup(&snapshot)).await {
                Ok(Err(e)) => tracing::error!(error = %e, "daily backup failed"),
                Err(e) => tracing::error!(error = %e, "backup task panicked"),
                Ok(Ok(path)) => tracing::info!(path, "backup written"),
            }
            let wait = duration_until_next_run(chrono::Utc::now());
            tokio::time::sleep(wait).await;
        }
    });
}

/// 距下一次 UTC 03:00 的等待时长（纯函数，便于单测）。
pub fn duration_until_next_run(now: chrono::DateTime<chrono::Utc>) -> Duration {
    use chrono::{Days, TimeZone, Utc};
    let today = now.date_naive();
    for offset in 0..3u64 {
        let Some(day) = today.checked_add_days(Days::new(offset)) else {
            break;
        };
        let Some(local) = day.and_hms_opt(RUN_HOUR_UTC, 0, 0) else {
            continue;
        };
        let candidate = Utc.from_utc_datetime(&local);
        if candidate > now {
            return (candidate - now).to_std().unwrap_or(Duration::ZERO);
        }
    }
    Duration::from_secs(24 * 3600)
}

/// 执行一次备份，返回落盘路径。失败时不留下可被误认为备份的临时文件。
pub fn run_backup(state: &AppState) -> Result<String, String> {
    let dir = Path::new(&state.config.backup_dir);
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;

    let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S%.3f");
    let dest = unique_path(dir.join(format!("sched-{stamp}.db")));
    let tmp = dir.join(format!(
        ".tmp-{}-{}.db",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));

    if let Err(e) = write_snapshot(state, &tmp) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    if let Err(e) = std::fs::rename(&tmp, &dest) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("commit backup {}: {e}", dest.display()));
    }
    prune(dir);
    Ok(dest.to_string_lossy().into_owned())
}

/// 用在线备份 API 写临时文件，并对结果做完整性校验。
fn write_snapshot(state: &AppState, tmp: &Path) -> Result<(), String> {
    let finish = |source: &rusqlite::Connection| -> Result<(), String> {
        let mut dest = rusqlite::Connection::open(tmp).map_err(|e| e.to_string())?;
        let backup = rusqlite::backup::Backup::new(source, &mut dest).map_err(|e| e.to_string())?;
        backup
            .run_to_completion(100, Duration::from_millis(50), None)
            .map_err(|e| e.to_string())?;
        drop(backup);
        let check: String = dest
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if check != "ok" {
            return Err(format!("backup integrity_check failed: {check}"));
        }
        Ok(())
    };

    let db_path = Path::new(&state.config.database_path);
    if state.config.database_path != ":memory:" && db_path.exists() {
        // 独立只读连接：备份期间不长时间持有 state.db 的 Mutex。
        let source = rusqlite::Connection::open_with_flags(
            db_path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(|e| format!("open read-only source {}: {e}", db_path.display()))?;
        finish(&source)
    } else {
        let db = state.db.lock().map_err(|_| "db lock poisoned".to_string())?;
        finish(&db)
    }
}

/// 同日同一毫秒多次运行时追加序号，绝不覆盖已有备份。
fn unique_path(base: PathBuf) -> PathBuf {
    if !base.exists() {
        return base;
    }
    let stem = base
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "sched".into());
    for i in 1..1000 {
        let candidate = base.with_file_name(format!("{stem}-{i}.db"));
        if !candidate.exists() {
            return candidate;
        }
    }
    base
}

/// 只清理完整备份（`sched-*.db`）；临时文件不计数也不删除（交给下次启动/人工处理）。
fn prune(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut backups: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .map(|n| {
                    let n = n.to_string_lossy();
                    n.starts_with("sched-") && n.ends_with(".db")
                })
                .unwrap_or(false)
        })
        .collect();
    backups.sort();
    while backups.len() > RETENTION {
        let oldest = backups.remove(0);
        let _ = std::fs::remove_file(oldest);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn next_run_is_utc_0300_and_never_zero() {
        let now = chrono::Utc.with_ymd_and_hms(2026, 11, 14, 1, 0, 0).unwrap();
        let wait = duration_until_next_run(now);
        assert_eq!(wait, Duration::from_secs(2 * 3600));

        let after = chrono::Utc.with_ymd_and_hms(2026, 11, 14, 4, 0, 0).unwrap();
        let wait = duration_until_next_run(after);
        assert_eq!(wait, Duration::from_secs(23 * 3600));

        let exact = chrono::Utc.with_ymd_and_hms(2026, 11, 14, 3, 0, 0).unwrap();
        assert_eq!(duration_until_next_run(exact), Duration::from_secs(24 * 3600));
    }
}
