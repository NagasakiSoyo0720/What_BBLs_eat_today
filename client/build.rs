fn main() {
    // §9.2：服务器地址与证书指纹在构建时内置为客户端默认值。
    // 通过环境变量注入；未注入时保持空地址与占位指纹（首启向导填写）。
    let url = std::env::var("SCHED_DEFAULT_SERVER_URL").unwrap_or_default();
    let fingerprint = std::env::var("SCHED_DEFAULT_CERT_FINGERPRINT").unwrap_or_default();
    println!("cargo:rustc-env=SCHED_DEFAULT_SERVER_URL={url}");
    println!("cargo:rustc-env=SCHED_DEFAULT_CERT_FINGERPRINT={fingerprint}");
    println!("cargo:rerun-if-env-changed=SCHED_DEFAULT_SERVER_URL");
    println!("cargo:rerun-if-env-changed=SCHED_DEFAULT_CERT_FINGERPRINT");
    tauri_build::build()
}
