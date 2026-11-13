use crate::state::AppState;
use std::time::Duration;

pub fn spawn_daily(state: AppState) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(24 * 3600)).await;
            if let Err(e) = run_backup(&state) {
                tracing::error!(error = %e, "daily backup failed");
            }
        }
    });
}

/// §9.1：SQLite 在线备份 API，保留最近 7 份；备份自包含（ADR-12）。
pub fn run_backup(state: &AppState) -> Result<String, String> {
    std::fs::create_dir_all(&state.config.backup_dir).map_err(|e| e.to_string())?;
    let stamp = chrono::Utc::now().format("%Y%m%d");
    let dest_path = std::path::Path::new(&state.config.backup_dir).join(format!("sched-{stamp}.db"));
    {
        let db = state.db.lock().map_err(|_| "db lock poisoned".to_string())?;
        let mut dest = rusqlite::Connection::open(&dest_path).map_err(|e| e.to_string())?;
        let backup = rusqlite::backup::Backup::new(&db, &mut dest).map_err(|e| e.to_string())?;
        backup
            .run_to_completion(100, Duration::from_millis(50), None)
            .map_err(|e| e.to_string())?;
    }
    let mut backups: Vec<std::path::PathBuf> = std::fs::read_dir(&state.config.backup_dir)
        .map_err(|e| e.to_string())?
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
    while backups.len() > 7 {
        let oldest = backups.remove(0);
        let _ = std::fs::remove_file(oldest);
    }
    Ok(dest_path.to_string_lossy().into_owned())
}