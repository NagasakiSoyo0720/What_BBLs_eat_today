//! ADR-13 / ADR-MAIN-25：指纹钉扎 HTTP 客户端（安全关键核心，主 Agent 实现）。
//! 自定义 rustls ServerCertVerifier：叶证书 DER 的 SHA-256 必须与内置指纹一致，
//! 不接受系统证书库的任意签发；TOFU 指纹更新须用户显式确认（上层负责）。
//! webview 内 fetch 不直接触网——前端一切服务器通信经 Tauri command 进入本客户端。

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, SignatureScheme};
use sha2::{Digest, Sha256};
use std::sync::Arc;

#[derive(Debug)]
struct PinnedVerifier {
    fingerprint: Vec<u8>,
}

impl ServerCertVerifier for PinnedVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let mut h = Sha256::new();
        h.update(end_entity.as_ref());
        if h.finalize().as_slice() == self.fingerprint.as_slice() {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::General(
                "server certificate fingerprint mismatch (ADR-13 pinning)".into(),
            ))
        }
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![
            SignatureScheme::ECDSA_NISTP256_SHA256,
            SignatureScheme::ECDSA_NISTP384_SHA384,
            SignatureScheme::ED25519,
            SignatureScheme::RSA_PSS_SHA256,
            SignatureScheme::RSA_PSS_SHA384,
            SignatureScheme::RSA_PSS_SHA512,
            SignatureScheme::RSA_PKCS1_SHA256,
            SignatureScheme::RSA_PKCS1_SHA384,
            SignatureScheme::RSA_PKCS1_SHA512,
        ]
    }
}

#[derive(Debug)]
pub enum HttpError {
    /// TLS/指纹校验失败（拒绝连接）。
    Tls(String),
    /// 传输层失败（DNS/IO/超时等）。
    Transport(String),
}

impl std::fmt::Display for HttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            HttpError::Tls(m) => write!(f, "tls: {m}"),
            HttpError::Transport(m) => write!(f, "transport: {m}"),
        }
    }
}

#[derive(Debug)]
pub struct ApiResponse {
    pub status: u16,
    pub body: serde_json::Value,
    /// 登录等端点的 Set-Cookie 原值（会话层提取令牌用）。
    pub set_cookie: Option<String>,
}

pub struct PinnedClient {
    agent: ureq::Agent,
    base_url: String,
    fingerprint: String,
}

impl PinnedClient {
    pub fn new(base_url: &str, fingerprint_hex: &str) -> Result<Self, HttpError> {
        let fp = hex::decode(fingerprint_hex.trim())
            .map_err(|e| HttpError::Tls(format!("bad fingerprint hex: {e}")))?;
        if fp.len() != 32 {
            return Err(HttpError::Tls("fingerprint must be 32 bytes (SHA-256)".into()));
        }
        let provider = rustls::crypto::ring::default_provider();
        let cfg = rustls::ClientConfig::builder_with_provider(Arc::new(provider))
            .with_safe_default_protocol_versions()
            .map_err(|e| HttpError::Tls(e.to_string()))?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(PinnedVerifier { fingerprint: fp }))
            .with_no_client_auth();
        let agent = ureq::AgentBuilder::new().tls_config(Arc::new(cfg)).build();
        Ok(Self {
            agent,
            base_url: base_url.trim_end_matches('/').to_string(),
            fingerprint: fingerprint_hex.trim().to_string(),
        })
    }

    pub fn fingerprint(&self) -> &str {
        &self.fingerprint
    }

    pub fn get(&self, path: &str, cookie: Option<&str>) -> Result<ApiResponse, HttpError> {
        self.request("GET", path, cookie, None, None)
    }

    pub fn post(
        &self,
        path: &str,
        cookie: Option<&str>,
        body: &serde_json::Value,
        idempotency_key: Option<&str>,
    ) -> Result<ApiResponse, HttpError> {
        self.request("POST", path, cookie, Some(body), idempotency_key)
    }

    pub fn put(
        &self,
        path: &str,
        cookie: Option<&str>,
        body: &serde_json::Value,
        idempotency_key: Option<&str>,
    ) -> Result<ApiResponse, HttpError> {
        self.request("PUT", path, cookie, Some(body), idempotency_key)
    }

    pub fn patch(
        &self,
        path: &str,
        cookie: Option<&str>,
        body: &serde_json::Value,
        idempotency_key: Option<&str>,
    ) -> Result<ApiResponse, HttpError> {
        self.request("PATCH", path, cookie, Some(body), idempotency_key)
    }

    pub fn delete(
        &self,
        path: &str,
        cookie: Option<&str>,
        idempotency_key: Option<&str>,
    ) -> Result<ApiResponse, HttpError> {
        self.request("DELETE", path, cookie, None, idempotency_key)
    }

    fn request(
        &self,
        method: &str,
        path: &str,
        cookie: Option<&str>,
        body: Option<&serde_json::Value>,
        idem: Option<&str>,
    ) -> Result<ApiResponse, HttpError> {
        let url = format!("{}{}", self.base_url, path);
        let mut req = self.agent.request(method, &url);
        if let Some(c) = cookie {
            req = req.set("Cookie", &format!("session={c}"));
        }
        if let Some(k) = idem {
            req = req.set("Idempotency-Key", k);
        }
        let result = match body {
            Some(b) => req
                .set("Content-Type", "application/json")
                .send_string(&b.to_string()),
            None => req.call(),
        };
        let resp = match result {
            Ok(r) => r,
            Err(ureq::Error::Status(_, r)) => r,
            Err(ureq::Error::Transport(t)) => {
                let msg = t.to_string();
                let lower = msg.to_lowercase();
                if lower.contains("certificate") || lower.contains("fingerprint") || lower.contains("tls") {
                    return Err(HttpError::Tls(msg));
                }
                return Err(HttpError::Transport(msg));
            }
        };
        let status = resp.status();
        let set_cookie = resp.header("set-cookie").map(|v| v.to_string());
        let text = resp.into_string().map_err(|e| HttpError::Transport(e.to_string()))?;
        let body = if text.trim().is_empty() {
            serde_json::Value::Null
        } else {
            serde_json::from_str(&text).unwrap_or(serde_json::Value::String(text))
        };
        Ok(ApiResponse { status, body, set_cookie })
    }
}