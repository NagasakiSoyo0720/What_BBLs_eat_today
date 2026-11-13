use rcgen::{CertificateParams, DnType, KeyPair};
use sha2::{Digest, Sha256};
use std::path::Path;

pub struct CertMaterial {
    pub cert_pem: String,
    pub key_pem: String,
    pub fingerprint_sha256: String,
}

fn fingerprint(der: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(der);
    hex::encode(h.finalize())
}

/// §9.1：首启动生成长期自签证书；私钥入备份；指纹打印到日志带外交付。
pub fn ensure_cert(cert_dir: &str) -> Result<CertMaterial, String> {
    let dir = Path::new(cert_dir);
    std::fs::create_dir_all(dir).map_err(|e| format!("create cert dir: {e}"))?;
    let cert_path = dir.join("cert.pem");
    let key_path = dir.join("key.pem");
    let der_path = dir.join("cert.der");

    if cert_path.exists() && key_path.exists() && der_path.exists() {
        let cert_pem = std::fs::read_to_string(&cert_path).map_err(|e| e.to_string())?;
        let key_pem = std::fs::read_to_string(&key_path).map_err(|e| e.to_string())?;
        let der = std::fs::read(&der_path).map_err(|e| e.to_string())?;
        return Ok(CertMaterial { cert_pem, key_pem, fingerprint_sha256: fingerprint(&der) });
    }

    let mut params = CertificateParams::new(vec!["sched-server".to_string()]).map_err(|e| e.to_string())?;
    params.distinguished_name.push(DnType::CommonName, "sched-server");
    params.not_before = rcgen::date_time_ymd(2026, 1, 1);
    params.not_after = rcgen::date_time_ymd(2046, 1, 1);
    let key_pair = KeyPair::generate().map_err(|e| e.to_string())?;
    let cert = params.self_signed(&key_pair).map_err(|e| e.to_string())?;

    let cert_pem = cert.pem();
    let key_pem = key_pair.serialize_pem();
    let der = cert.der().to_vec();
    std::fs::write(&cert_path, &cert_pem).map_err(|e| e.to_string())?;
    std::fs::write(&key_path, &key_pem).map_err(|e| e.to_string())?;
    std::fs::write(&der_path, &der).map_err(|e| e.to_string())?;

    Ok(CertMaterial { cert_pem, key_pem, fingerprint_sha256: fingerprint(&der) })
}