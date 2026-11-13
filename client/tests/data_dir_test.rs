//! SPEC-3.0 §9.2 / §11.17：data_dir 布局、整体迁移与失败回退。

use sched_client::config::Config;
use sched_client::data_dir::{
    default_data_dir, ensure_layout, migrate_data_dir, validate_layout, SUBDIR_KEYS,
};
use std::fs;
use std::path::{Path, PathBuf};

fn test_config() -> Config {
    Config {
        server_url: "https://example.test:8443".into(),
        cert_fingerprint: "ab".repeat(32),
        paths: Default::default(),
    }
}

/// 解析出六个子目录在 data_dir 下的实际路径。
fn layout_dirs(data_dir: &Path, config: &Config) -> Vec<PathBuf> {
    SUBDIR_KEYS
        .iter()
        .map(|k| config.resolve(data_dir, k).unwrap())
        .collect()
}

fn write_file(path: &Path, content: &[u8]) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

fn assert_old_intact(old: &Path, config: &Config) {
    validate_layout(old, config).expect("old layout must still be valid after failure");
    for dir in layout_dirs(old, config) {
        assert!(dir.is_dir(), "missing {}", dir.display());
    }
}

#[test]
fn ensure_layout_creates_all_subdirs_and_is_idempotent() {
    let tmp = tempfile::tempdir().unwrap();
    let data_dir = tmp.path().join("state");
    let config = test_config();

    ensure_layout(&data_dir, &config).unwrap();
    for dir in layout_dirs(&data_dir, &config) {
        assert!(dir.is_dir(), "missing {}", dir.display());
    }

    // 幂等：再次调用不报错、不破坏已有内容
    write_file(&data_dir.join("data/mirror.db"), b"sqlite-ish".as_slice());
    ensure_layout(&data_dir, &config).unwrap();
    ensure_layout(&data_dir, &config).unwrap();
    assert_eq!(fs::read(data_dir.join("data/mirror.db")).unwrap(), b"sqlite-ish");
    validate_layout(&data_dir, &config).unwrap();
}

#[test]
fn validate_layout_detects_missing_subdir() {
    let tmp = tempfile::tempdir().unwrap();
    let data_dir = tmp.path().join("state");
    let config = test_config();
    ensure_layout(&data_dir, &config).unwrap();

    fs::remove_dir(config.resolve(&data_dir, "logs").unwrap()).unwrap();
    let err = validate_layout(&data_dir, &config).unwrap_err();
    assert!(err.contains("logs"), "unexpected error: {err}");
}

#[test]
fn migrate_success_preserves_every_file_including_deep_nesting() {
    let tmp = tempfile::tempdir().unwrap();
    let old = tmp.path().join("old-state");
    let new = tmp.path().join("new-state");
    let config = test_config();

    ensure_layout(&old, &config).unwrap();
    config.save(&old).unwrap();
    // 深层嵌套：plugin-data/{pluginId}/... 与 plugins/{pluginId}/{version}/
    let files: Vec<(PathBuf, Vec<u8>)> = vec![
        (PathBuf::from("data/mirror.db"), b"mirror-bytes".to_vec()),
        (
            PathBuf::from("plugin-data/com.example.parser/v2/state/blob.bin"),
            vec![0u8, 1, 2, 3, 255],
        ),
        (
            PathBuf::from("plugin-data/com.example.parser/config.json"),
            br#"{"k":1}"#.to_vec(),
        ),
        (
            PathBuf::from("plugins/com.example.parser/1.2.0/manifest.json"),
            br#"{"id":"com.example.parser"}"#.to_vec(),
        ),
        (PathBuf::from("runtimes/node/20.11.0/bin/node.exe"), b"pe".to_vec()),
        (PathBuf::from("cache/tick"), b"42".to_vec()),
        (PathBuf::from("logs/client.log"), b"line1\nline2\n".to_vec()),
    ];
    for (rel, bytes) in &files {
        write_file(&old.join(rel), bytes);
    }

    let migrated = migrate_data_dir(&old, &new, &config).unwrap();
    assert_eq!(&migrated, &config, "config content must be unchanged");

    // old 已删除，new 布局合法
    assert!(!old.exists(), "old data_dir must be removed after verified migration");
    validate_layout(&new, &config).unwrap();

    // 文件逐一保留（内容与相对结构一致）
    for (rel, bytes) in &files {
        let p = new.join(rel);
        assert!(p.is_file(), "missing migrated file {}", p.display());
        assert_eq!(fs::read(&p).unwrap(), *bytes, "content drift at {rel:?}");
    }

    // config.toml 随迁且可直接加载
    let loaded = Config::load(&new).unwrap();
    assert_eq!(loaded, config);
}

#[test]
fn migrate_rejects_nonempty_new_and_keeps_old() {
    let tmp = tempfile::tempdir().unwrap();
    let old = tmp.path().join("old-state");
    let new = tmp.path().join("new-state");
    let config = test_config();
    ensure_layout(&old, &config).unwrap();
    config.save(&old).unwrap();
    write_file(&new.join("somebody-elses-file.txt"), b"do not touch".as_slice());

    let err = migrate_data_dir(&old, &new, &config).unwrap_err();
    assert!(err.contains("not empty"), "unexpected error: {err}");
    assert_old_intact(&old, &config);
    assert_eq!(fs::read(new.join("somebody-elses-file.txt")).unwrap(), b"do not touch");
}

#[test]
fn migrate_rejects_new_inside_old() {
    let tmp = tempfile::tempdir().unwrap();
    let old = tmp.path().join("old-state");
    let config = test_config();
    ensure_layout(&old, &config).unwrap();
    config.save(&old).unwrap();

    let new = old.join("cache/relocated");
    let err = migrate_data_dir(&old, &new, &config).unwrap_err();
    assert!(err.contains("inside old"), "unexpected error: {err}");
    assert_old_intact(&old, &config);

    // 同路径也拒绝
    let err = migrate_data_dir(&old, &old, &config).unwrap_err();
    assert!(err.contains("differ"), "unexpected error: {err}");
}

#[test]
fn migrate_rejects_new_pointing_at_a_file_and_keeps_old() {
    let tmp = tempfile::tempdir().unwrap();
    let old = tmp.path().join("old-state");
    let config = test_config();
    ensure_layout(&old, &config).unwrap();
    config.save(&old).unwrap();

    let new = tmp.path().join("blocker");
    write_file(&new, b"i am a file, not a directory".as_slice());

    let err = migrate_data_dir(&old, &new, &config).unwrap_err();
    assert!(err.contains("not a directory"), "unexpected error: {err}");
    assert_old_intact(&old, &config);
    assert_eq!(
        fs::read(&new).unwrap(),
        b"i am a file, not a directory",
        "pre-existing file must not be treated as our residue"
    );
}

#[test]
fn migrate_failure_rolls_back_new_residue_and_keeps_old() {
    let tmp = tempfile::tempdir().unwrap();
    let old = tmp.path().join("old-state");
    let new = tmp.path().join("new-state");
    let config = test_config();

    ensure_layout(&old, &config).unwrap();
    write_file(&old.join("data/mirror.db"), b"mirror-bytes".as_slice());
    write_file(
        &old.join("plugin-data/com.example.parser/v2/state/blob.bin"),
        vec![7u8; 64].as_slice(),
    );
    // 中途失败注入：old 里 config.toml 是目录——复制阶段成功，
    // 第 4 步把 config 保存到 new 时写入失败。
    fs::create_dir(old.join("config.toml")).unwrap();
    write_file(&old.join("config.toml/stray"), b"x".as_slice());

    let err = migrate_data_dir(&old, &new, &config).unwrap_err();
    assert!(!err.is_empty());

    // old 完整保留（未删除、内容俱在）
    assert_old_intact(&old, &config);
    assert_eq!(fs::read(old.join("data/mirror.db")).unwrap(), b"mirror-bytes");
    assert!(old.join("config.toml/stray").is_file());

    // new 的本次残留被清理：migrate 创建的目录整体移除
    assert!(
        !new.exists(),
        "new data_dir residue must be cleaned up after failure"
    );
}

#[test]
fn migrate_failure_keeps_preexisting_empty_new_dir_but_empties_it() {
    let tmp = tempfile::tempdir().unwrap();
    let old = tmp.path().join("old-state");
    let new = tmp.path().join("new-state");
    let config = test_config();

    ensure_layout(&old, &config).unwrap();
    write_file(&old.join("data/mirror.db"), b"mirror-bytes".as_slice());
    fs::create_dir(&new).unwrap();
    // 失败注入同前
    fs::create_dir(old.join("config.toml")).unwrap();

    assert!(migrate_data_dir(&old, &new, &config).is_err());
    assert_old_intact(&old, &config);
    // 预存在的空目录保留，但其中本次迁移写入的残留已清空
    assert!(new.is_dir());
    assert!(fs::read_dir(&new).unwrap().next().is_none(), "new residue not cleaned");
}

#[test]
fn default_data_dir_is_non_empty() {
    let dir = default_data_dir();
    assert!(!dir.as_os_str().is_empty());
    // 缺省目录应是绝对路径（platform 标准目录之下）
    assert!(dir.is_absolute(), "default_data_dir should be absolute: {dir:?}");
}

#[test]
fn first_boot_defaults_are_buildable_placeholders() {
    let cfg = Config::first_boot_defaults();
    // 指纹恒为 64 个十六进制字符（未注入构建指纹时为全 0 占位）
    assert_eq!(cfg.cert_fingerprint.len(), 64);
    assert!(cfg.cert_fingerprint.chars().all(|c| c.is_ascii_hexdigit()));
    // 路径键保持相对缺省
    assert_eq!(cfg.paths, sched_client::config::PathKeys::default());
}
