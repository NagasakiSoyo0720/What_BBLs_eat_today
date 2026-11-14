//! 客户端内核状态与轮询调度（§5.3 节奏、§5.6 每日对账、§4.6 sync.onSync）。

use crate::config::Config;
use crate::data_dir;
use crate::mirror::Mirror;
use crate::session::SessionManager;
use crate::sync_engine::{polling_interval, SyncEngine};
use sched_platform::Platform;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub type AlgorithmFn = Arc<dyn Fn(&Value) -> Result<Value, String> + Send + Sync>;
pub type SyncCallback = Box<dyn Fn(&[String]) + Send>;

/// CR-15：单轮轮询内的续拉页数上限（500 条/页，足够消化常见的可见性过滤）。
const MAX_CONTINUE_PAGES: usize = 20;

pub struct KernelState {
    pub config: Config,
    /// A-2：配置保存成功后的运行时副本（`config` 是启动快照，不再回写）。
    /// 没有它，改完地址后 `config_get` 仍返回旧地址——界面会显示一个已经失效的服务器。
    pub runtime_config: Mutex<Option<Config>>,
    pub data_dir: PathBuf,
    pub platform: Box<dyn Platform>,
    pub session: Mutex<SessionManager>,
    pub engine: Mutex<SyncEngine>,
    pub algorithms: Mutex<HashMap<String, AlgorithmFn>>,
    pub active: AtomicBool,
    pub stop: AtomicBool,
    on_sync: Mutex<Vec<SyncCallback>>,
    last_reconcile_day: Mutex<String>,
    /// CR-12：每插件 KV 互斥，避免并发读改写互相覆盖。
    store_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl KernelState {
    pub fn boot(data_dir: &Path, platform: Box<dyn Platform>) -> Result<Arc<Self>, String> {
        let config = Config::load(data_dir)?;
        data_dir::ensure_layout(data_dir, &config)?;
        let mirror_path = config.resolve(data_dir, "data")?.join("mirror.db");
        let mirror = Mirror::open(&mirror_path)?;
        let session = SessionManager::new(&config.server_url, &config.cert_fingerprint)?;
        let engine = SyncEngine::new(mirror, &config.server_url, &config.cert_fingerprint);
        Ok(Arc::new(Self {
            config,
            runtime_config: Mutex::new(None),
            data_dir: data_dir.to_path_buf(),
            platform,
            session: Mutex::new(session),
            engine: Mutex::new(engine),
            algorithms: Mutex::new(HashMap::new()),
            active: AtomicBool::new(true),
            stop: AtomicBool::new(false),
            on_sync: Mutex::new(Vec::new()),
            last_reconcile_day: Mutex::new(String::new()),
            store_locks: Mutex::new(HashMap::new()),
        }))
    }

    /// CR-12：取某插件的 KV 互斥锁（同一插件串行，跨插件并行）。
    pub fn store_lock(&self, plugin_id: &str) -> Arc<Mutex<()>> {
        let mut locks = self.store_locks.lock().unwrap();
        locks
            .entry(plugin_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    pub fn on_sync(&self, cb: SyncCallback) {
        self.on_sync.lock().unwrap().push(cb);
    }

    pub fn notify_sync(&self, entities: &[String]) {
        for cb in self.on_sync.lock().unwrap().iter() {
            cb(entities);
        }
    }

    /// A-2：配置变更后把新地址/指纹装进运行中的会话与同步引擎。
    /// 只改内存态；落盘由调用方（config_set）按"探测成功才保存"的顺序执行。
    pub fn apply_config(&self, config: &Config) -> Result<(), String> {
        self.session
            .lock()
            .unwrap()
            .rebind(&config.server_url, &config.cert_fingerprint)?;
        self.engine
            .lock()
            .unwrap()
            .rebind(&config.server_url, &config.cert_fingerprint);
        *self.runtime_config.lock().unwrap() = Some(config.clone());
        Ok(())
    }

    /// 当前生效的配置：优先运行时副本，否则启动快照。
    pub fn effective_config(&self) -> Config {
        self.runtime_config
            .lock()
            .unwrap()
            .clone()
            .unwrap_or_else(|| self.config.clone())
    }

    /// A-4：写成功后立即拉一轮增量，让界面在 1 tick 内看到自己刚写的数据。
    ///
    /// 过去写路径只把结果交给调用方，本地镜像要等下一个 30 秒轮询 tick 才更新，
    /// 用户看到"已保存但列表没变"，会误以为失败并重复提交。
    /// 这里做 best-effort：最多 3 页，任何失败都静默吞掉（写本身已经成功，
    /// 不能因为刷新失败把整次操作判为失败）。返回变更实体清单供界面重渲染。
    pub fn poll_now(&self) -> Vec<String> {
        let cookie = match self.session.lock().unwrap().cookie() {
            Some(c) => c.to_string(),
            None => return Vec::new(),
        };
        let mut entities: Vec<String> = Vec::new();
        for _ in 0..3 {
            let outcome = self.engine.lock().unwrap().poll_once(&cookie);
            match outcome {
                Ok(o) => {
                    if o.applied > 0 {
                        entities.extend(o.entities.clone());
                    }
                    if !o.has_more {
                        break;
                    }
                }
                Err(e) => {
                    tracing::debug!(error = %e, "post-write refresh failed");
                    break;
                }
            }
        }
        entities.sort();
        entities.dedup();
        if !entities.is_empty() {
            self.notify_sync(&entities);
        }
        entities
    }

    /// 轮询线程：活跃 30s / 闲置 120s（§5.3）；失败不自动重试风暴，
    /// 下一 tick 再试（连接失败由用户手动处理，ADR 决策）；stop 标志快速退出。
    pub fn spawn_polling(self: &Arc<Self>) -> std::thread::JoinHandle<()> {
        let state = Arc::clone(self);
        std::thread::spawn(move || {
            let mut handshaken = false;
            while !state.stop.load(Ordering::Relaxed) {
                // §5.2：握手成功前禁止读写镜像；SchemaMismatch 终止轮询（界面提示去群里取新包）
                if !handshaken {
                    let hs = state.engine.lock().unwrap().handshake();
                    match hs {
                        Ok(_) => handshaken = true,
                        Err(_) => {
                            if state.engine.lock().unwrap().status()
                                == crate::sync_engine::ConnectionStatus::SchemaMismatch
                            {
                                tracing::error!("schema incompatible; polling stopped (get a new package from the group)");
                                return;
                            }
                        }
                    }
                }
                let cookie = if handshaken {
                    state
                        .session
                        .lock()
                        .unwrap()
                        .cookie()
                        .map(|s| s.to_string())
                } else {
                    None
                };
                if let Some(cookie) = cookie {
                    // CR-15：hasMore=true 时立即续拉，不等下一个 tick；有上限防畸形服务器。
                    let mut entities: Vec<String> = Vec::new();
                    let mut pages = 0usize;
                    let mut outcome = state.engine.lock().unwrap().poll_once(&cookie);
                    loop {
                        match outcome {
                            Ok(o) => {
                                if o.applied > 0 {
                                    entities.extend(o.entities.clone());
                                }
                                if !o.has_more || pages >= MAX_CONTINUE_PAGES {
                                    break;
                                }
                                pages += 1;
                                outcome = state.engine.lock().unwrap().poll_once(&cookie);
                            }
                            Err(e) => {
                                tracing::debug!(error = %e, "poll failed; will retry next tick");
                                break;
                            }
                        }
                    }
                    if !entities.is_empty() {
                        entities.sort();
                        entities.dedup();
                        state.notify_sync(&entities);
                    }
                    // §5.6 每日首次启动对账（可选能力，已实现）。
                    // CR-14：只有拿到结果才记“今天已做”，失败留待下一轮重试。
                    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
                    let due = *state.last_reconcile_day.lock().unwrap() != today;
                    if due {
                        if let Ok(report) = state.engine.lock().unwrap().reconcile(&cookie) {
                            *state.last_reconcile_day.lock().unwrap() = today;
                            let bad: Vec<&str> = report
                                .as_object()
                                .map(|m| {
                                    m.iter()
                                        .filter(|(_, v)| v["ok"] == Value::Bool(false))
                                        .map(|(k, _)| k.as_str())
                                        .collect()
                                })
                                .unwrap_or_default();
                            if !bad.is_empty() {
                                tracing::warn!(entities = ?bad, "local mirror behind server; suggest resync");
                            }
                        }
                    }
                }
                let total = polling_interval(state.active.load(Ordering::Relaxed));
                let mut slept = Duration::ZERO;
                while slept < total && !state.stop.load(Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(200));
                    slept += Duration::from_millis(200);
                }
            }
        })
    }
}