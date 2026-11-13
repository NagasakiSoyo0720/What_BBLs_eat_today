use sched_server::{backup, db, env, routes, state, tls};
use std::sync::{Arc, Mutex};

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let mut mode = "server".to_string();
    for arg in std::env::args().skip(1) {
        if let Some(v) = arg.strip_prefix("--mode=") {
            mode = v.to_string();
        }
    }
    if mode == "client" {
        tracing::warn!("--mode=client on sched-server is dev-only (SPEC-3.0 3.2)");
    }

    let config = env::Config::from_env().expect("load .env config");
    let addr: std::net::SocketAddr = config.listen_addr.parse().expect("parse LISTEN_ADDR");

    let conn = db::open(&config.database_path).expect("open database");
    db::migrate(&conn).expect("migrate");
    db::init_admin(&conn, &config.admin_username, &config.fixed_password).expect("init admin");

    let cert = tls::ensure_cert(&config.cert_dir).expect("certificate");
    tracing::info!(
        fingerprint_sha256 = %cert.fingerprint_sha256,
        "TLS certificate ready; deliver fingerprint out-of-band to client packager"
    );

    let app_state = state::AppState {
        db: Arc::new(Mutex::new(conn)),
        config: Arc::new(config),
    };
    backup::spawn_daily(app_state.clone());
    let app = routes::router(app_state);

    rustls::crypto::ring::default_provider()
        .install_default()
        .expect("install ring crypto provider");
    let tls_config = axum_server::tls_rustls::RustlsConfig::from_pem(
        cert.cert_pem.into_bytes(),
        cert.key_pem.into_bytes(),
    )
    .await
    .expect("tls config");

    tracing::info!(%addr, "sched-server listening (https)");
    axum_server::bind_rustls(addr, tls_config)
        .serve(app.into_make_service_with_connect_info::<std::net::SocketAddr>())
        .await
        .expect("serve");
}