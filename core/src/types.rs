//! SPEC-3.0 §4.2 核心数据模型 —— 18 个实体类型 + CHECK 约束枚举。
//!
//! 纯数据类型模块：无 IO、无平台 API、无属性式条件编译。
//! 字段命名与 SQLite 列名逐一对应（snake_case）；serde 默认忽略未知字段（ADR-7）。
//!
//! 类型映射约定：
//! - TEXT → `String`（UUID id、ISO 8601 UTC 时间戳、`HH:mm` 钟点、JSON 文本快照）
//! - INTEGER → `i64`；REAL → `f64`；NULL 可空列 → `Option<T>`
//! - 布尔标志（revoked、is_current）→ `bool`（JSON 为 true/false；
//!   SQLite 0/1 ↔ bool 的映射属阶段二存储层职责）
//! - `deleted_at` 等为 `Option<String>` 时间戳文本

use serde::{Deserialize, Serialize};

/// 当前共享记录 schema 版本（§4.2：SCHEMA_VERSION = 1）。
pub const SCHEMA_VERSION: i64 = 1;

/// §5.1 同步白名单（服务器写路径与客户端镜像共用的唯一权威定义）。
pub const SYNC_WHITELIST: &[&str] = &[
    "users",
    "time_configs",
    "time_slots",
    "schedules",
    "schedule_entries",
    "schedule_entry_weeks",
    "schedule_entry_identities",
    "reflections",
    "schedule_messages",
    "update_proposals",
    "proposal_electorate",
    "votes",
    "vote_events",
];

// ---------------------------------------------------------------------------
// CHECK 约束枚举（§4.2；serde 值与 SQL CHECK 字符串逐一对应）
// ---------------------------------------------------------------------------

/// users.role CHECK(role IN ('user','admin'))
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Admin,
}

/// users.status CHECK(status IN ('active','disabled'))
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UserStatus {
    Active,
    Disabled,
}

/// schedules.status CHECK(status IN ('draft','published','archived'))
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScheduleStatus {
    Draft,
    Published,
    Archived,
}

/// 讨论记录 link_status CHECK('active','source_changed','detached')
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkStatus {
    Active,
    SourceChanged,
    Detached,
}

/// update_proposals.status CHECK('voting','approved','rejected','withdrawn')
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProposalStatus {
    Voting,
    Approved,
    Rejected,
    Withdrawn,
}

/// votes.ballot / vote_events.new_ballot CHECK('approve','reject','abstain')
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Ballot {
    Approve,
    Reject,
    Abstain,
}

/// schedule_messages.target_type CHECK('entry','reflection','message')
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetType {
    Entry,
    Reflection,
    Message,
}

/// change_log.op CHECK('upsert','delete')
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeOp {
    Upsert,
    Delete,
}

// ---------------------------------------------------------------------------
// 身份表
// ---------------------------------------------------------------------------

/// users —— 账号身份。password_hash 永不同步（仅存服务器）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct User {
    pub id: String,
    pub username: String,
    pub display_name: String,
    pub password_hash: String,
    pub role: Role,
    pub status: UserStatus,
    pub avatar_text: Option<String>,
    /// ISO 8601 UTC 时间戳文本
    pub created_at: String,
    pub schema_version: i64,
}

/// sessions —— 会话，仅存于服务器，不同步。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Session {
    pub id: String,
    pub user_id: String,
    pub token_hash: String,
    pub created_at: String,
    pub last_seen_at: String,
    /// 列 DEFAULT 0；JSON 序列化为 true/false
    pub revoked: bool,
    pub schema_version: i64,
}

/// login_events —— 登录事件，不同步。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LoginEvent {
    pub id: String,
    pub user_id: String,
    pub created_at: String,
    pub source_ip: Option<String>,
    pub schema_version: i64,
}

// ---------------------------------------------------------------------------
// 课表数据表
// ---------------------------------------------------------------------------

/// time_configs —— 作息时间配置，唯一 (user_id, name, version)。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimeConfig {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub version: i64,
    pub created_at: String,
    pub schema_version: i64,
}

/// time_slots —— 节次定义；weekday 1..=7，slot_no 1..=30，end_time > start_time。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimeSlot {
    pub id: String,
    pub config_id: String,
    pub weekday: i64,
    pub slot_no: i64,
    pub label: String,
    /// 课程钟点 "HH:mm" 文本（计算时转分钟整数，见 time 模块）
    pub start_time: String,
    /// 课程钟点 "HH:mm" 文本
    pub end_time: String,
    pub schema_version: i64,
}

/// schedules —— 课表主记录。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Schedule {
    pub id: String,
    pub owner_id: String,
    pub term_name: String,
    /// YYYY-MM-DD 学期起始日
    pub term_start_date: String,
    /// YYYY-MM-DD 学期结束日
    pub term_end_date: String,
    pub total_weeks: i64,
    /// 作息配置；`None` 表示用户未提供作息，课表只按节次参与比对。
    #[serde(default)]
    pub time_config_id: Option<String>,
    pub status: ScheduleStatus,
    /// 列 DEFAULT 0；JSON 序列化为 true/false
    pub is_current: bool,
    pub version: i64,
    pub published_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub schema_version: i64,
}

/// schedule_entry_identities —— 逻辑条目标识（跨课表稳定身份）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScheduleEntryIdentity {
    pub id: String,
    pub owner_id: String,
    pub term_key: String,
    pub created_at: String,
    pub retired_at: Option<String>,
    pub schema_version: i64,
}

/// schedule_entries —— 课程条目当前修订；唯一 (schedule_id, logical_entry_id)。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScheduleEntry {
    pub id: String,
    pub logical_entry_id: String,
    pub schedule_id: String,
    pub weekday: i64,
    pub start_slot_no: i64,
    pub end_slot_no: i64,
    pub course_name: String,
    pub teacher: Option<String>,
    pub location: Option<String>,
    /// REAL NULL —— 识别置信度
    pub confidence: Option<f64>,
    /// 可选扩展字段（JSON 文本，由导入插件定义，内核不解释）。
    /// NULL 表示未采集；旧客户端不传该字段时也落到 NULL。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extras: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub schema_version: i64,
}

/// schedule_entry_weeks —— 生效周集合；联合主键 (entry_id, week_no)，无 id。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScheduleEntryWeek {
    pub entry_id: String,
    pub week_no: i64,
    pub schema_version: i64,
}

// ---------------------------------------------------------------------------
// 讨论数据表
// ---------------------------------------------------------------------------

/// reflections —— 课程感想，锚定逻辑条目而非物理修订。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Reflection {
    pub id: String,
    pub author_id: String,
    pub logical_entry_id: String,
    /// YYYY-MM-DD 锚定日期
    pub entry_date: String,
    pub schedule_id_at_creation: String,
    pub source_entry_revision_id: String,
    pub current_entry_revision_id: Option<String>,
    /// 创建时条目快照的 JSON 文本
    pub entry_snapshot: String,
    pub link_status: LinkStatus,
    /// 纯文本，1..=2000 字符
    pub content: String,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub schema_version: i64,
}

/// schedule_messages —— 课表留言与回复。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScheduleMessage {
    pub id: String,
    pub schedule_id: String,
    pub logical_entry_id: String,
    /// YYYY-MM-DD 锚定日期
    pub entry_date: String,
    pub author_id: String,
    pub target_type: TargetType,
    pub target_reflection_id: Option<String>,
    pub parent_message_id: Option<String>,
    pub root_message_id: Option<String>,
    pub depth: i64,
    /// 目标快照的 JSON 文本
    pub target_snapshot: Option<String>,
    pub link_status: LinkStatus,
    /// 纯文本，1..=500 字符
    pub content: String,
    pub created_at: String,
    pub deleted_at: Option<String>,
    pub deleted_by: Option<String>,
    pub schema_version: i64,
}

// ---------------------------------------------------------------------------
// 治理数据表
// ---------------------------------------------------------------------------

/// update_proposals —— 插件更新提案。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UpdateProposal {
    pub id: String,
    pub title: String,
    pub reason: String,
    pub package_name: String,
    /// sha256 十六进制摘要文本
    pub package_sha256: String,
    pub proposer_id: String,
    pub electorate_size: i64,
    pub threshold: i64,
    pub status: ProposalStatus,
    pub created_at: String,
    pub decided_at: Option<String>,
    pub schema_version: i64,
}

/// proposal_electorate —— 投票权人集合；联合主键，无 id。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProposalElectorate {
    pub proposal_id: String,
    pub user_id: String,
    pub schema_version: i64,
}

/// votes —— 当前投票状态；联合主键 (proposal_id, user_id)，无 id。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Vote {
    pub proposal_id: String,
    pub user_id: String,
    pub ballot: Ballot,
    pub updated_at: String,
    pub schema_version: i64,
}

/// vote_events —— 投票流水，只追加。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VoteEvent {
    pub id: String,
    pub proposal_id: String,
    pub user_id: String,
    pub previous_ballot: Option<Ballot>,
    pub new_ballot: Ballot,
    pub created_at: String,
    pub schema_version: i64,
}

// ---------------------------------------------------------------------------
// 同步基础设施 / 客户端本地表（无独立 schema_version 列，§4.2）
// ---------------------------------------------------------------------------

/// change_log —— 服务器变更日志；schema_version 内嵌于 payload JSON。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChangeLogEntry {
    /// INTEGER PRIMARY KEY AUTOINCREMENT
    pub seq: i64,
    /// 变更涉及的表名
    pub entity: String,
    pub entity_id: String,
    pub op: ChangeOp,
    /// 记录载荷（JSON，内含 schema_version）
    pub payload: serde_json::Value,
    pub actor_id: Option<String>,
    pub created_at: String,
}

/// sync_state —— 客户端本地同步游标；不同步，单行表 (id=1)。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SyncState {
    pub id: i64,
    pub cursor: i64,
    pub server_url: String,
    pub last_sync_at: Option<String>,
    pub cert_fingerprint: String,
}

/// plugin_records —— 客户端本地插件安装记录；不同步。
/// 注：spec §4.2 列名写作 `devGuideVersion`（疑似 camelCase 笔误），
/// 按本任务接口契约统一为 snake_case JSON 键，差异已上报主 Agent。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PluginRecord {
    pub id: String,
    pub plugin_id: String,
    pub version: String,
    pub author: String,
    #[serde(rename = "devGuideVersion")]
    pub dev_guide_version: String,
    pub status: String,
    pub installed_at: String,
    pub uninstalled_at: Option<String>,
}
