use sched_server::state::AppState;
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex};

pub const TEST_PASSWORD: &str = "test-fixed-password-123";

pub struct TestServer {
    pub base_url: String,
    pub fingerprint: String,
    pub state: AppState,
    _handle: tokio::task::JoinHandle<()>,
}

/// 起一个真实 sched-server（内存库 + rcgen 自签证书 + 临时端口），
/// 返回 base_url 与证书指纹——客户端钉扎集成测试用。
pub async fn start_server() -> TestServer {
    let mut params = rcgen::CertificateParams::new(vec!["localhost".to_string()]).unwrap();
    params.distinguished_name.push(rcgen::DnType::CommonName, "sched-test");
    let kp = rcgen::KeyPair::generate().unwrap();
    let cert = params.self_signed(&kp).unwrap();
    let mut h = Sha256::new();
    h.update(cert.der().as_ref());
    let fingerprint = hex::encode(h.finalize());

    rustls::crypto::ring::default_provider().install_default().ok();
    let tls = axum_server::tls_rustls::RustlsConfig::from_pem(
        cert.pem().into_bytes(),
        kp.serialize_pem().into_bytes(),
    )
    .await
    .unwrap();

    let conn = sched_server::db::open_memory().unwrap();
    sched_server::db::migrate(&conn).unwrap();
    sched_server::db::init_admin(&conn, "admin", TEST_PASSWORD).unwrap();
    let config = sched_server::env::Config {
        fixed_password: TEST_PASSWORD.into(),
        admin_username: "admin".into(),
        database_path: ":memory:".into(),
        cert_dir: "./target/test-certs".into(),
        backup_dir: "./target/test-backups".into(),
        listen_addr: "127.0.0.1:0".into(),
    };
    let state = AppState { db: Arc::new(Mutex::new(conn)), config: Arc::new(config) };
    let app = sched_server::routes::router(state.clone());

    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    drop(listener);
    let handle = tokio::spawn(async move {
        axum_server::bind_rustls(addr, tls)
            .serve(app.into_make_service_with_connect_info::<std::net::SocketAddr>())
            .await
            .unwrap();
    });
    for _ in 0..200 {
        if tokio::net::TcpStream::connect(addr).await.is_ok() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    TestServer {
        base_url: format!("https://127.0.0.1:{}", addr.port()),
        fingerprint,
        state,
        _handle: handle,
    }
}

pub fn seed_user(server: &TestServer, username: &str) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let hash = sched_server::auth::hash_password(TEST_PASSWORD);
    let db = server.state.db.lock().unwrap();
    db.execute(
        "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, schema_version)
         VALUES (?1, ?2, ?3, ?4, 'user', 'active', ?5, 1)",
        rusqlite::params![id, username, username, hash, sched_server::db::now_utc()],
    )
    .unwrap();
    id
}