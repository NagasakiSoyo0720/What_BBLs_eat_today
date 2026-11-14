//! C-5：会话持久化（Windows DPAPI）。
//!
//! 目标：重启客户端保持登录态，同时**不把令牌明文写盘**。
//! DPAPI（`CryptProtectData` / `CryptUnprotectData`）用当前 Windows 账户的主密钥加密，
//! 换机/换 Windows 账户/重装后解密必然失败——这时按 §10 的要求静默回登录页，
//! 不弹错误、不阻塞启动。
//!
//! 为什么不用第三方 keyring crate：本机没有可用的 crate 缓存，引入新依赖会让
//! 构建在离线环境直接失败；DPAPI 是系统自带的，只需两个 FFI 声明。

use serde_json::Value;

/// 落盘的会话内容：令牌 + 用户公开信息（不含密码）。
#[derive(serde::Serialize, serde::Deserialize)]
struct Payload {
    token: String,
    user: Value,
}

#[cfg(windows)]
mod dpapi {
    use std::ffi::c_void;
    use std::ptr;

    #[repr(C)]
    pub struct DataBlob {
        pub cb_data: u32,
        pub pb_data: *mut u8,
    }

    #[link(name = "crypt32")]
    extern "system" {
        pub fn CryptProtectData(
            data_in: *const DataBlob,
            description: *const u16,
            entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
        pub fn CryptUnprotectData(
            data_in: *const DataBlob,
            description: *mut *mut u16,
            entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        pub fn LocalFree(mem: *mut c_void) -> *mut c_void;
    }

    /// 明文 → DPAPI 密文（UI_FORBIDDEN：即便换了交互式会话也不能解密）。
    pub fn protect(plain: &[u8]) -> Result<Vec<u8>, String> {
        let mut input = DataBlob {
            cb_data: plain.len() as u32,
            pb_data: plain.as_ptr() as *mut u8,
        };
        let mut output = DataBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };
        let ok = unsafe {
            CryptProtectData(
                &mut input,
                ptr::null(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                0x1, // CRYPTPROTECT_UI_FORBIDDEN
                &mut output,
            )
        };
        if ok == 0 {
            return Err(format!("CryptProtectData failed: {}", std::io::Error::last_os_error()));
        }
        let bytes = unsafe { std::slice::from_raw_parts(output.pb_data, output.cb_data as usize) }.to_vec();
        unsafe {
            LocalFree(output.pb_data as *mut c_void);
        }
        Ok(bytes)
    }

    pub fn unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
        let mut input = DataBlob {
            cb_data: cipher.len() as u32,
            pb_data: cipher.as_ptr() as *mut u8,
        };
        let mut output = DataBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };
        let ok = unsafe {
            CryptUnprotectData(
                &mut input,
                ptr::null_mut(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                0x1,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(format!("CryptUnprotectData failed: {}", std::io::Error::last_os_error()));
        }
        let bytes = unsafe { std::slice::from_raw_parts(output.pb_data, output.cb_data as usize) }.to_vec();
        unsafe {
            LocalFree(output.pb_data as *mut c_void);
        }
        Ok(bytes)
    }
}

/// 保存会话（原子写：临时文件 + rename，避免半截文件让启动解密失败）。
pub fn save(path: &std::path::Path, token: &str, user: &Value) -> Result<(), String> {
    let payload = Payload {
        token: token.to_string(),
        user: user.clone(),
    };
    let plain = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    let cipher = protect(&plain)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    }
    let tmp = path.with_extension("bin.tmp");
    std::fs::write(&tmp, &cipher).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("commit {}: {e}", path.display()))?;
    Ok(())
}

/// 读取会话；文件不存在/解密失败（换机、换账户、重装）一律返回 None。
pub fn load(path: &std::path::Path) -> Option<(String, Value)> {
    let cipher = std::fs::read(path).ok()?;
    match unprotect(&cipher) {
        Ok(plain) => match serde_json::from_slice::<Payload>(&plain) {
            Ok(payload) => Some((payload.token, payload.user)),
            Err(e) => {
                tracing::warn!(error = %e, "session payload corrupt; falling back to login");
                let _ = clear(path);
                None
            }
        },
        Err(e) => {
            // 换机/换 Windows 账户属于预期失败：静默回登录页（§10）。
            tracing::warn!(error = %e, "session decrypt failed; falling back to login");
            let _ = clear(path);
            None
        }
    }
}

pub fn clear(path: &std::path::Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("remove {}: {e}", path.display())),
    }
}

#[cfg(windows)]
fn protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    dpapi::protect(plain)
}

#[cfg(not(windows))]
fn protect(_plain: &[u8]) -> Result<Vec<u8>, String> {
    Err("session persistence requires Windows DPAPI".to_string())
}

#[cfg(windows)]
fn unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
    dpapi::unprotect(cipher)
}

#[cfg(not(windows))]
fn unprotect(_cipher: &[u8]) -> Result<Vec<u8>, String> {
    Err("session persistence requires Windows DPAPI".to_string())
}
