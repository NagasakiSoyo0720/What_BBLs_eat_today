use std::env;

// 不 derive Debug：FIXED_PASSWORD 不得进日志（ADR-10）。
#[derive(Clone)]
pub struct Config {
    pub fixed_password: String,
    pub admin_username: String,
    pub database_path: String,
    pub cert_dir: String,
    pub backup_dir: String,
    pub listen_addr: String,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        dotenvy::dotenv().ok();
        let required = |k: &str| env::var(k).map_err(|_| format!("missing required env {k}"));
        Ok(Self {
            fixed_password: required("FIXED_PASSWORD")?,
            admin_username: required("ADMIN_USERNAME")?,
            database_path: env::var("DATABASE_PATH").unwrap_or_else(|_| "./data/sched.db".into()),
            cert_dir: env::var("CERT_DIR").unwrap_or_else(|_| "./data/certs".into()),
            backup_dir: env::var("BACKUP_DIR").unwrap_or_else(|_| "./data/backups".into()),
            listen_addr: env::var("LISTEN_ADDR").unwrap_or_else(|_| "0.0.0.0:8443".into()),
        })
    }
}