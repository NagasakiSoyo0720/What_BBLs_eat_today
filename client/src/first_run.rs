//! §9.2/§9.3：首启释放随安装包内置的源码快照与 devkit。
//!
//! 安装包把 `system.schedpkg`（自身系统包 = 前端与插件完整源码）与
//! `devkit.zip` 作为资源内置；首次启动解压到 `{data_dir}/source/{version}/`
//! 与 `{data_dir}/devkit/{devkitVersion}/`。已存在的版本目录一律不覆盖
//! （用户或 Agent 修改过的源码永不被更新冲掉）。

use std::path::{Path, PathBuf};

/// 源码快照版本 = 当前内核版本。
pub const SOURCE_VERSION: &str = sched_core::version::KERNEL_VERSION;
/// devkit 版本（与 `docs/开发改造规范.md` 附录 A 的版本矩阵一致）。
pub const DEVKIT_VERSION: &str = "2026.11";

/// 解压内置资源；返回本次释放的相对目录列表（空表示无需释放）。
pub fn release_bundled(resource_dir: &Path, data_dir: &Path) -> Result<Vec<String>, String> {
    let mut released = Vec::new();
    let system_pkg = find_resource(resource_dir, "system.schedpkg");
    let source_target = data_dir.join("source").join(SOURCE_VERSION);
    if let Some(pkg) = system_pkg {
        if !source_target.exists() {
            extract_zip(&pkg, &source_target)?;
            released.push(format!("source/{SOURCE_VERSION}"));
        }
    }
    let devkit_zip = find_resource(resource_dir, "devkit.zip");
    let devkit_target = data_dir.join("devkit").join(DEVKIT_VERSION);
    if let Some(zip) = devkit_zip {
        if !devkit_target.exists() {
            extract_zip(&zip, &devkit_target)?;
            released.push(format!("devkit/{DEVKIT_VERSION}"));
        }
    }
    if devkit_target.exists() {
        write_dev_shell_launcher(data_dir)?;
    }
    Ok(released)
}

/// §9.3：在数据目录根生成开发 shell 启动脚本（双击进入带本地 PATH 的环境）。
/// 已存在则不覆盖（用户可能改过）。
fn write_dev_shell_launcher(data_dir: &Path) -> Result<(), String> {
    let launcher = data_dir.join("dev-env.cmd");
    if launcher.exists() {
        return Ok(());
    }
    let body = [
        "@echo off".to_string(),
        "rem 课表比对系统 devkit 入口：仅本窗口内设置 PATH，不写全局环境（§9.3）。".to_string(),
        format!("set \"DEVKIT=%~dp0devkit\\{DEVKIT_VERSION}\""),
        "set \"PATH=%DEVKIT%\\node;%DEVKIT%\\git\\cmd;%DEVKIT%\\tools\\node_modules\\.bin;%PATH%\"".to_string(),
        format!("echo devkit ready (versions: devkit\\{DEVKIT_VERSION}\\VERSION.json)"),
        "cmd /k".to_string(),
    ]
    .join("\r\n")
        + "\r\n";
    std::fs::write(&launcher, body).map_err(|e| format!("write launcher: {e}"))
}

/// Tauri 资源目录既可能在根上，也可能保留 `resources/` 前缀，两处都查。
fn find_resource(resource_dir: &Path, name: &str) -> Option<PathBuf> {
    let direct = resource_dir.join(name);
    if direct.exists() {
        return Some(direct);
    }
    let nested = resource_dir.join("resources").join(name);
    nested.exists().then_some(nested)
}

fn extract_zip(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let file = std::fs::File::open(zip_path).map_err(|e| format!("open {}: {e}", zip_path.display()))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("zip: {e}"))?;
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let rel = entry
            .enclosed_name()
            .ok_or_else(|| "zip entry path unsafe".to_string())?
            .to_path_buf();
        let out = dest.join(&rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        } else {
            if let Some(parent) = out.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut buf = Vec::new();
            std::io::Read::read_to_end(&mut entry, &mut buf).map_err(|e| e.to_string())?;
            std::fs::write(&out, buf).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_zip(path: &Path, files: &[(&str, &[u8])]) {
        use std::io::Write;
        let mut cursor = std::io::Cursor::new(Vec::new());
        {
            let mut zw = zip::ZipWriter::new(&mut cursor);
            for (name, data) in files {
                zw.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
                zw.write_all(data).unwrap();
            }
            zw.finish().unwrap();
        }
        std::fs::write(path, cursor.into_inner()).unwrap();
    }

    #[test]
    fn releases_source_and_devkit_once_without_overwriting() {
        let tmp = tempfile::TempDir::new().unwrap();
        let res = tmp.path().join("res");
        let data = tmp.path().join("data");
        std::fs::create_dir_all(&res).unwrap();
        write_zip(&res.join("system.schedpkg"), &[("frontend/src/main.ts", b"export {};\n")]);
        write_zip(&res.join("devkit.zip"), &[("node/node.exe", b"fake")]);

        let released = release_bundled(&res, &data).unwrap();
        assert_eq!(released.len(), 2);
        assert!(data.join("source").join(SOURCE_VERSION).join("frontend/src/main.ts").exists());
        assert!(data.join("devkit").join(DEVKIT_VERSION).join("node/node.exe").exists());
        assert!(data.join("dev-env.cmd").exists(), "dev shell launcher");

        // 第二次不重复释放；用户改动不被覆盖
        let marker = data.join("source").join(SOURCE_VERSION).join("user-edit.txt");
        std::fs::write(&marker, b"keep me").unwrap();
        let again = release_bundled(&res, &data).unwrap();
        assert!(again.is_empty());
        assert_eq!(std::fs::read_to_string(marker).unwrap(), "keep me");
    }

    #[test]
    fn missing_resources_are_a_no_op() {
        let tmp = tempfile::TempDir::new().unwrap();
        let released = release_bundled(tmp.path(), &tmp.path().join("data")).unwrap();
        assert!(released.is_empty());
    }
}
