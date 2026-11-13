//! SPEC-3.0 §6.5 / §6.2 / §4.3 —— 讨论域纯函数（无 IO、无时钟自取、无平台 API）。
//!
//! 覆盖纯函数清单：`resolve_entry_date`、`validate_reflection_target`、
//! `upsert_reflection_for_entry`、`authorize_discussion_action`、
//! `build_message_threads`、`project_message_for_viewer`、
//! `build_discussion_view_model`、`analyze_discussion_impact`、
//! `propose_entry_mappings`、`retarget_reflection`。
//!
//! 约定：
//! - 日期为 `YYYY-MM-DD` 文本，时间戳为 ISO 8601 UTC 文本；当前时间一律
//!   由调用方作参数注入（`now`），本模块不自取时钟。
//! - 周锚点：week1Start = term_start_date 所在周的周一（§6.5）。
//!   目标日期 = week1Start + (weekNo−1)×7 + (weekday−1)，weekday 1..=7。
//! - 渲染函数（`build_discussion_view_model` / `project_message_for_viewer`）
//!   不决定权限，只消费调用方已过滤的数据与能力标记。

use chrono::{Datelike, NaiveDate};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::types::{
    LinkStatus, Reflection, Role, ScheduleEntry, ScheduleEntryWeek, ScheduleMessage, TargetType,
    TimeSlot,
};
use crate::validate::ValidationError;

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

/// 感想内容上限（§6.5：1～2000 字符纯文本）。
pub const REFLECTION_CONTENT_MAX: usize = 2000;
/// 视觉最多缩进层数（§6.5：逻辑层级无限，视觉最多 3 层）。
pub const MAX_VISUAL_DEPTH: i64 = 3;
/// 软删除留言的正文占位文本（§6.5）。
pub const DELETED_MESSAGE_TEXT: &str = "该留言已删除";
/// 感想被删除后，其直接回复线程的目标提示文本（§6.5）。
pub const DELETED_REFLECTION_NOTE_TEXT: &str = "原感想已删除";

// ---------------------------------------------------------------------------
// 日期工具（纯计算）
// ---------------------------------------------------------------------------

/// 严格解析 `YYYY-MM-DD`（零填充、真实日历日）。
fn parse_iso_date(s: &str) -> Option<NaiveDate> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    if !b.iter().enumerate().all(|(i, c)| match i {
        4 | 7 => true,
        _ => c.is_ascii_digit(),
    }) {
        return None;
    }
    let year: i32 = s[0..4].parse().ok()?;
    let month: u32 = s[5..7].parse().ok()?;
    let day: u32 = s[8..10].parse().ok()?;
    NaiveDate::from_ymd_opt(year, month, day)
}

/// term_start_date 所在周的周一（week1Start）。
fn week1_start(term_start_date: &str) -> Option<NaiveDate> {
    let ts = parse_iso_date(term_start_date)?;
    let back = ts.weekday().num_days_from_monday() as i64;
    ts.checked_sub_signed(chrono::Duration::try_days(back)?)
}

fn fmt_date(d: NaiveDate) -> String {
    format!("{:04}-{:02}-{:02}", d.year(), d.month(), d.day())
}

fn weekday_of(d: NaiveDate) -> i64 {
    d.weekday().num_days_from_monday() as i64 + 1
}

/// entry_date 相对 week1Start 的 (weekday, week_no)；早于 week1Start 返回 None。
fn locate_instance(w1: NaiveDate, entry_date: NaiveDate) -> Option<(i64, i64)> {
    let diff = (entry_date - w1).num_days();
    if diff < 0 {
        return None;
    }
    Some((weekday_of(entry_date), diff / 7 + 1))
}

/// 1 —— 解析学期起算并计算一次课程发生的日期文本。
///
/// week1Start = term_start_date 所在周的周一；
/// 目标日期 = week1Start + (week_no−1)×7 + (weekday−1)。
/// `week_no < 1` 或 `weekday` 不在 1..=7 或日期文本非法时返回 `None`。
pub fn resolve_entry_date(
    term_start_date: &str,
    week_no: i64,
    weekday: i64,
) -> Option<String> {
    if week_no < 1 || weekday < 1 || weekday > 7 {
        return None;
    }
    let w1 = week1_start(term_start_date)?;
    let days = (week_no - 1).checked_mul(7)?.checked_add(weekday - 1)?;
    let d = w1.checked_add_signed(chrono::Duration::try_days(days)?)?;
    Some(fmt_date(d))
}

// ---------------------------------------------------------------------------
// 2 —— 感想目标校验
// ---------------------------------------------------------------------------

/// 感想的课程侧目标规格（由调用方从当前修订取出）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReflectionTargetSpec {
    /// YYYY-MM-DD 学期起始日
    pub term_start_date: String,
    /// 课程 weekday（1..=7）
    pub weekday: i64,
    /// 课程适用周（schedule_entry_weeks.week_no 集合）
    pub applicable_weeks: Vec<i64>,
}

fn err(field: &str, code: &str, message: &str) -> ValidationError {
    ValidationError {
        field: field.to_string(),
        code: code.to_string(),
        message: message.to_string(),
    }
}

/// 2 —— 校验感想目标发生实例与内容。
///
/// 规则（§6.5）：entry_date 的星期与课程 weekday 一致；按学期起算
/// （week1Start=周一）落在课程适用周内；content 为 1..=2000 字符。
/// 收集全部错误，`Ok(())` 或 `Err(Vec<ValidationError>)`。
pub fn validate_reflection_target(
    spec: &ReflectionTargetSpec,
    entry_date: &str,
    content: &str,
) -> Result<(), Vec<ValidationError>> {
    let mut errors: Vec<ValidationError> = Vec::new();

    let len = content.chars().count();
    if !(1..=REFLECTION_CONTENT_MAX).contains(&len) {
        errors.push(err(
            "content",
            "OUT_OF_RANGE",
            "reflections.content must be 1 to 2000 characters",
        ));
    }

    if !(1..=7).contains(&spec.weekday) {
        errors.push(err(
            "weekday",
            "OUT_OF_RANGE",
            "course weekday must be between 1 and 7",
        ));
    }

    let w1 = match week1_start(&spec.term_start_date) {
        Some(v) => Some(v),
        None => {
            errors.push(err(
                "term_start_date",
                "INVALID_FORMAT",
                "term_start_date must be a valid YYYY-MM-DD date",
            ));
            None
        }
    };
    let date = match parse_iso_date(entry_date) {
        Some(v) => Some(v),
        None => {
            errors.push(err(
                "entry_date",
                "INVALID_FORMAT",
                "entry_date must be a valid YYYY-MM-DD date",
            ));
            None
        }
    };
    if let (Some(w1), Some(d)) = (w1, date) {
        if weekday_of(d) != spec.weekday {
            errors.push(err(
                "entry_date",
                "CONSTRAINT_VIOLATION",
                "entry_date weekday does not match course weekday",
            ));
        }
        match locate_instance(w1, d) {
            None => errors.push(err(
                "entry_date",
                "CONSTRAINT_VIOLATION",
                "entry_date is before the term start (week 1 Monday anchor)",
            )),
            Some((_, week_no)) => {
                if !spec.applicable_weeks.contains(&week_no) {
                    errors.push(err(
                        "applicable_weeks",
                        "CONSTRAINT_VIOLATION",
                        "entry_date falls in a week not covered by the course schedule_entry_weeks",
                    ));
                }
            }
        }
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

// ---------------------------------------------------------------------------
// 3 —— 唯一感想 upsert 决策（§4.3 不变量 2）
// ---------------------------------------------------------------------------

/// `upsert_reflection_for_entry` 的决策结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum UpsertReflectionDecision {
    /// 该 (author, logical_entry_id, entry_date) 无未删除感想，应创建
    Create,
    /// 已有未删除感想，应原地更新该记录
    Update { existing_id: String },
}

/// 3 —— 同一 (author_id, logical_entry_id, entry_date) 的未删除感想唯一：
/// 命中返回 `Update`（重复提交即更新），软删除的记录不参与唯一性
/// （删除后可重建）。事务内的写冲突处理（409）属阶段二服务器。
pub fn upsert_reflection_for_entry(
    existing: &[Reflection],
    author_id: &str,
    logical_entry_id: &str,
    entry_date: &str,
) -> UpsertReflectionDecision {
    for r in existing {
        if r.deleted_at.is_none()
            && r.author_id == author_id
            && r.logical_entry_id == logical_entry_id
            && r.entry_date == entry_date
        {
            return UpsertReflectionDecision::Update {
                existing_id: r.id.clone(),
            };
        }
    }
    UpsertReflectionDecision::Create
}

// ---------------------------------------------------------------------------
// 4 —— 权限矩阵（§6.5，服务器端强制属阶段二）
// ---------------------------------------------------------------------------

/// 讨论动作枚举（覆盖 §6.5 权限矩阵各行）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiscussionAction {
    /// 查看感想与线程
    ViewDiscussion,
    /// 所有者创建唯一感想
    CreateReflection,
    /// 所有者更新自己的感想
    UpdateReflection,
    /// 所有者软删除自己的感想
    DeleteReflection,
    /// 所有者显式重新关联感想
    RetargetReflection,
    /// 非所有者发布普通根留言
    PostRootMessage,
    /// 非所有者直接回复感想
    ReplyToReflection,
    /// 回复他人留言及后续回复
    ReplyToMessage,
    /// 删除自己的留言/回复
    DeleteOwnMessage,
    /// 删除本课表下他人留言（所有者治理；管理员按治理授权）
    DeleteOthersMessage,
}

/// 被判定者身份。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiscussionActor {
    pub id: String,
    pub role: Role,
}

/// 授权判定上下文。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiscussionAuthContext {
    pub actor: DiscussionActor,
    /// 课表所有者 id
    pub owner_id: String,
    /// 目标留言作者 id（用于删自己/删他人留言）
    pub target_author_id: Option<String>,
    /// 目标感想是否存在且未删除（决定能否新增直接回复）
    pub reflection_alive: bool,
    /// 治理授权标记：管理员删他人留言须由上层治理授权置 true
    pub governance_granted: bool,
}

fn is_owner(ctx: &DiscussionAuthContext) -> bool {
    ctx.actor.id == ctx.owner_id
}

/// 4 —— §6.5 权限矩阵逐格判定，返回是否允许。
pub fn authorize_discussion_action(
    ctx: &DiscussionAuthContext,
    action: &DiscussionAction,
) -> bool {
    match action {
        DiscussionAction::ViewDiscussion => true,
        DiscussionAction::CreateReflection
        | DiscussionAction::UpdateReflection
        | DiscussionAction::DeleteReflection
        | DiscussionAction::RetargetReflection => is_owner(ctx),
        DiscussionAction::PostRootMessage => !is_owner(ctx),
        DiscussionAction::ReplyToReflection => !is_owner(ctx) && ctx.reflection_alive,
        DiscussionAction::ReplyToMessage => true,
        DiscussionAction::DeleteOwnMessage => {
            ctx.target_author_id.as_deref() == Some(ctx.actor.id.as_str())
        }
        DiscussionAction::DeleteOthersMessage => {
            if ctx.target_author_id.as_deref() == Some(ctx.actor.id.as_str()) {
                // 删自己的记录应走 DeleteOwnMessage；此处按"他人留言"治理路径判定
                return false;
            }
            is_owner(ctx) || (ctx.actor.role == Role::Admin && ctx.governance_granted)
        }
    }
}

// ---------------------------------------------------------------------------
// 5 —— 线程树构建（§6.5 排序删除 / §4.3 不变量 3、4）
// ---------------------------------------------------------------------------

/// 线程内节点（parent/root/depth 保留于 message 字段本身）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MessageTreeNode {
    pub message: ScheduleMessage,
    pub children: Vec<MessageTreeNode>,
}

/// 一个根线程：根消息 + 其下回复树 + 最新活动时间。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiscussionThread {
    pub root: ScheduleMessage,
    pub replies: Vec<MessageTreeNode>,
    /// 线程内最大 created_at（含根），用于根线程倒序
    pub last_activity_at: String,
}

/// 线程构建中检测到的结构性问题（报告而非 panic，§6.5）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ThreadIssue {
    /// 父链成环（含自环）；message_ids 为环上节点
    Cycle { message_ids: Vec<String> },
    /// 父节点的 logical_entry_id / entry_date 与当前消息不一致（跨课程/跨日期回复）
    CrossEntryParent {
        message_id: String,
        parent_message_id: String,
    },
    /// 父消息不存在（孤儿）
    OrphanParentMissing {
        message_id: String,
        missing_parent_message_id: String,
    },
}

/// `build_message_threads` 输出：线程集合 + 问题清单。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ThreadBuildResult {
    /// 根线程按最新活动倒序（同值按根 id 升序，保证确定性）
    pub threads: Vec<DiscussionThread>,
    pub issues: Vec<ThreadIssue>,
}

fn key_of(m: &ScheduleMessage) -> (&str, &str) {
    (m.logical_entry_id.as_str(), m.entry_date.as_str())
}

fn sort_msg(a: &ScheduleMessage, b: &ScheduleMessage) -> std::cmp::Ordering {
    a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id))
}

/// 父指针解析：仅当父存在且与当前消息同 (logical_entry_id, entry_date) 时
/// 返回父下标（含自环 p==i，用于环检测；挂边时另行排除自环）。
fn valid_parent_idx(
    messages: &[ScheduleMessage],
    index: &BTreeMap<&str, usize>,
    i: usize,
) -> Option<usize> {
    let pid = messages[i].parent_message_id.as_ref()?;
    let &p = index.get(pid.as_str())?;
    if key_of(&messages[i]) == key_of(&messages[p]) {
        Some(p)
    } else {
        None
    }
}

/// 从 children 映射递归展开子树（父指针森林：从根可达部分无环；
/// visited 兜底处理重复 id  pathological 数据，不 panic）。
fn build_subtree(
    idx: usize,
    messages: &[ScheduleMessage],
    children: &BTreeMap<String, Vec<usize>>,
    visited: &mut Vec<bool>,
) -> MessageTreeNode {
    visited[idx] = true;
    let m = &messages[idx];
    let child_ids: Vec<usize> = children
        .get(m.id.as_str())
        .cloned()
        .unwrap_or_default();
    let mut child_nodes = Vec::new();
    for c in child_ids {
        if visited[c] {
            continue;
        }
        child_nodes.push(build_subtree(c, messages, children, visited));
    }
    MessageTreeNode {
        message: m.clone(),
        children: child_nodes,
    }
}

fn gather_activity(nodes: &[MessageTreeNode], last: &mut String) {
    let mut stack: Vec<&MessageTreeNode> = nodes.iter().collect();
    while let Some(n) = stack.pop() {
        if n.message.created_at > *last {
            *last = n.message.created_at.clone();
        }
        for c in &n.children {
            stack.push(c);
        }
    }
}

/// 环检测：对不可达（未从任何根访问到）且父指针合法的消息，沿父链上溯。
/// 父指针成环只可能出现在不可达部分（环上节点每点入度为 1，接不到根）。
/// 返回 (cycle_flag, cycles)；cycles 按首个发现节点（created_at,id）顺序。
fn detect_cycles(
    messages: &[ScheduleMessage],
    index: &BTreeMap<&str, usize>,
    visited: &[bool],
) -> (Vec<bool>, Vec<Vec<usize>>) {
    let mut cycle_flag = vec![false; messages.len()];
    let mut cycles: Vec<Vec<usize>> = Vec::new();
    // 0 = 未判定, 1 = 链已判定（非环/导出端）, 2 = 本链上
    let mut state = vec![0u8; messages.len()];
    for i in 0..messages.len() {
        if visited[i] || state[i] != 0 {
            continue;
        }
        if valid_parent_idx(messages, index, i).is_none() {
            state[i] = 1; // 孤儿/跨课程父：由 issues 分类报告
            continue;
        }
        let mut path: Vec<usize> = Vec::new();
        let mut cur = i;
        loop {
            if visited[cur] || state[cur] == 1 {
                break; // 上溯到已知安全链端
            }
            if state[cur] == 2 {
                // 找到环：本链中 cur 起（或更早出现处）到末端
                if let Some(pos) = path.iter().position(|&p| p == cur) {
                    for &p in &path[pos..] {
                        cycle_flag[p] = true;
                    }
                    let mut cyc = path[pos..].to_vec();
                    cyc.sort_by(|&a, &b| sort_msg(&messages[a], &messages[b]));
                    cycles.push(cyc);
                }
                break;
            }
            state[cur] = 2;
            path.push(cur);
            match valid_parent_idx(messages, index, cur) {
                Some(p) => cur = p,
                None => break, // 链端：孤儿/跨课程父在上游，已单列
            }
        }
        for &p in &path {
            state[p] = 1;
        }
    }
    (cycle_flag, cycles)
}

/// 5 —— 构建留言线程树并报告结构问题。
///
/// - 根 = `parent_message_id == None`（target_type entry/reflection）。
/// - 线程内按 (created_at, id) 正序；根线程按最新活动倒序。
/// - 检测循环父链 / 跨 logical_entry_id·entry_date 父节点 / 孤儿父缺失，
///   全部进 issues，不 panic；问题节点不进线程。
pub fn build_message_threads(messages: &[ScheduleMessage]) -> ThreadBuildResult {
    let mut index: BTreeMap<&str, usize> = BTreeMap::new();
    for (i, m) in messages.iter().enumerate() {
        index.entry(m.id.as_str()).or_insert(i);
    }

    // 子边：父存在、非自环且同 (logical_entry_id, entry_date) 才挂边
    let mut children: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (i, m) in messages.iter().enumerate() {
        let pid = match &m.parent_message_id {
            None => continue,
            Some(p) => p,
        };
        if let Some(&p) = index.get(pid.as_str()) {
            if p != i && key_of(m) == key_of(&messages[p]) {
                children.entry(pid.clone()).or_default().push(i);
            }
        }
    }
    for list in children.values_mut() {
        list.sort_by(|&a, &b| sort_msg(&messages[a], &messages[b]));
    }

    // 从各根展开
    let mut visited = vec![false; messages.len()];
    let mut roots: Vec<usize> = (0..messages.len())
        .filter(|&i| messages[i].parent_message_id.is_none())
        .collect();
    roots.sort_by(|&a, &b| sort_msg(&messages[a], &messages[b]));

    let mut threads: Vec<DiscussionThread> = Vec::new();
    for r in roots {
        if visited[r] {
            continue;
        }
        let node = build_subtree(r, messages, &children, &mut visited);
        let mut last_activity = node.message.created_at.clone();
        gather_activity(&node.children, &mut last_activity);
        threads.push(DiscussionThread {
            root: node.message.clone(),
            replies: node.children,
            last_activity_at: last_activity,
        });
    }
    threads.sort_by(|a, b| {
        b.last_activity_at
            .cmp(&a.last_activity_at)
            .then_with(|| a.root.id.cmp(&b.root.id))
    });

    // 不可达节点分类
    let mut issues: Vec<ThreadIssue> = Vec::new();
    let mut order: Vec<usize> = (0..messages.len()).filter(|i| !visited[*i]).collect();
    order.sort_by(|&a, &b| sort_msg(&messages[a], &messages[b]));
    for &i in &order {
        let m = &messages[i];
        let pid = match &m.parent_message_id {
            None => continue, // 根已全部 visited（除重复 id 兜底，跳过）
            Some(p) => p.clone(),
        };
        match index.get(pid.as_str()) {
            None => issues.push(ThreadIssue::OrphanParentMissing {
                message_id: m.id.clone(),
                missing_parent_message_id: pid,
            }),
            Some(&p) => {
                if key_of(m) != key_of(&messages[p]) {
                    issues.push(ThreadIssue::CrossEntryParent {
                        message_id: m.id.clone(),
                        parent_message_id: pid,
                    });
                }
                // 父合法但不可达：环上或环/孤儿链后代，根因由 Cycle/上游报告
            }
        }
    }
    let (_cycle_flag, cycles) = detect_cycles(messages, &index, &visited);
    for cyc in cycles {
        issues.push(ThreadIssue::Cycle {
            message_ids: cyc.iter().map(|&i| messages[i].id.clone()).collect(),
        });
    }

    ThreadBuildResult { threads, issues }
}

// ---------------------------------------------------------------------------
// 6 —— 软删除投影
// ---------------------------------------------------------------------------

/// 面向查看者的留言投影（保留父子结构）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProjectedMessage {
    pub message_id: String,
    pub schedule_id: String,
    pub logical_entry_id: String,
    pub entry_date: String,
    pub author_id: String,
    pub target_type: TargetType,
    pub target_reflection_id: Option<String>,
    pub parent_message_id: Option<String>,
    pub root_message_id: Option<String>,
    pub depth: i64,
    pub link_status: LinkStatus,
    /// 已删除时为 DELETED_MESSAGE_TEXT，否则为原文
    pub content_display: String,
    pub is_deleted: bool,
    pub created_at: String,
}

/// 6 —— 软删除留言正文替换为占位文本，父子结构与其余字段原样保留，
/// 子回复仍可见、可回复（§6.5 排序删除）。
pub fn project_message_for_viewer(message: &ScheduleMessage) -> ProjectedMessage {
    let is_deleted = message.deleted_at.is_some();
    ProjectedMessage {
        message_id: message.id.clone(),
        schedule_id: message.schedule_id.clone(),
        logical_entry_id: message.logical_entry_id.clone(),
        entry_date: message.entry_date.clone(),
        author_id: message.author_id.clone(),
        target_type: message.target_type.clone(),
        target_reflection_id: message.target_reflection_id.clone(),
        parent_message_id: message.parent_message_id.clone(),
        root_message_id: message.root_message_id.clone(),
        depth: message.depth,
        link_status: message.link_status.clone(),
        content_display: if is_deleted {
            DELETED_MESSAGE_TEXT.to_string()
        } else {
            message.content.clone()
        },
        is_deleted,
        created_at: message.created_at.clone(),
    }
}

// ---------------------------------------------------------------------------
// 7 —— 讨论视图模型（双板块 + 视觉 3 层折叠）
// ---------------------------------------------------------------------------

/// 感想区板块视图。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReflectionSectionView {
    pub reflection_id: String,
    pub author_display_name: String,
    pub content: String,
    pub updated_at: String,
    /// ACTIVE / SOURCE_CHANGED / DETACHED（来源状态）
    pub link_status: LinkStatus,
    /// 创建时条目快照（JSON 文本），供快照对比
    pub entry_snapshot: String,
    /// 当前修订快照（JSON 文本），由调用方注入；无当前修订为 None
    pub current_snapshot: Option<String>,
}

/// 留言区线程内的扁平视图节点。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MessageNodeView {
    pub message_id: String,
    pub author_id: String,
    pub author_display_name: String,
    /// 软删除已投影为占位文本
    pub content_display: String,
    pub is_deleted: bool,
    pub created_at: String,
    /// 逻辑深度（无限层级，§4.3 不变量 4）
    pub depth: i64,
    /// 视觉缩进层：min(depth, MAX_VISUAL_DEPTH)
    pub visual_depth: i64,
    /// depth > MAX_VISUAL_DEPTH 的深层折叠标记
    pub flattened: bool,
    /// 折叠节点显示"回复 @某用户"时的被回复者显示名
    pub reply_to_display_name: Option<String>,
    /// 直接回复感想的节点在感想已删除时为 DELETED_REFLECTION_NOTE_TEXT
    pub reflection_deleted_note: Option<String>,
    pub link_status: LinkStatus,
}

impl MessageNodeView {
    /// 折叠节点的显示标签："回复 @某用户"。
    pub fn reply_label(&self) -> Option<String> {
        self.reply_to_display_name
            .as_ref()
            .map(|n| format!("回复 @{}", n))
    }
}

/// 留言区一个根线程视图。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ThreadView {
    pub root_message_id: String,
    pub last_activity_at: String,
    /// 含根与全部可见回复，按 (created_at, id) 正序扁平排列
    pub nodes: Vec<MessageNodeView>,
}

/// 讨论视图模型（感想区 + 留言区，不使用混合时间流）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiscussionViewModel {
    pub reflection_section: Option<ReflectionSectionView>,
    pub threads: Vec<ThreadView>,
}

/// `build_discussion_view_model` 输入（调用方负责预过滤与权限过滤）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiscussionViewInput {
    /// 感想区数据源：所有者唯一未删除感想；None = 不存在或已软删除
    pub reflection: Option<Reflection>,
    /// 当前修订快照（感想区快照对比用）
    pub current_snapshot: Option<String>,
    /// build_message_threads 产出的线程（本发生实例已过滤）
    pub threads: Vec<DiscussionThread>,
    /// 用户 id -> 显示名（含留言作者与被回复者）
    pub display_names: BTreeMap<String, String>,
}

fn display_name(names: &BTreeMap<String, String>, id: &str) -> String {
    names
        .get(id)
        .cloned()
        .unwrap_or_else(|| id.to_string())
}

fn flatten_thread(
    thread: &DiscussionThread,
    names: &BTreeMap<String, String>,
    reflection_alive: bool,
) -> ThreadView {
    // 收集节点及其父作者 id（根无父）
    let mut collected: Vec<(&ScheduleMessage, Option<String>)> = vec![(&thread.root, None)];
    let mut stack: Vec<(&MessageTreeNode, String)> = thread
        .replies
        .iter()
        .map(|n| (n, thread.root.author_id.clone()))
        .collect();
    while let Some((node, parent_author)) = stack.pop() {
        collected.push((&node.message, Some(parent_author)));
        for c in &node.children {
            stack.push((c, node.message.author_id.clone()));
        }
    }
    collected.sort_by(|a, b| sort_msg(a.0, b.0));

    let parents: BTreeMap<&str, String> = collected
        .iter()
        .filter_map(|(m, pa)| pa.as_ref().map(|p| (m.id.as_str(), p.clone())))
        .collect();

    let nodes = collected
        .iter()
        .map(|(m, _)| {
            let visual_depth = if m.depth > MAX_VISUAL_DEPTH {
                MAX_VISUAL_DEPTH
            } else {
                m.depth.max(0)
            };
            let flattened = m.depth > MAX_VISUAL_DEPTH;
            let reply_to_display_name = if flattened {
                let parent_author = parents
                    .get(m.id.as_str())
                    .cloned()
                    .unwrap_or_else(|| m.author_id.clone());
                Some(display_name(names, &parent_author))
            } else {
                None
            };
            let reflection_deleted_note =
                if m.target_type == TargetType::Reflection && !reflection_alive {
                    Some(DELETED_REFLECTION_NOTE_TEXT.to_string())
                } else {
                    None
                };
            MessageNodeView {
                message_id: m.id.clone(),
                author_id: m.author_id.clone(),
                author_display_name: display_name(names, &m.author_id),
                content_display: if m.deleted_at.is_some() {
                    DELETED_MESSAGE_TEXT.to_string()
                } else {
                    m.content.clone()
                },
                is_deleted: m.deleted_at.is_some(),
                created_at: m.created_at.clone(),
                depth: m.depth,
                visual_depth,
                flattened,
                reply_to_display_name,
                reflection_deleted_note,
                link_status: m.link_status.clone(),
            }
        })
        .collect();
    ThreadView {
        root_message_id: thread.root.id.clone(),
        last_activity_at: thread.last_activity_at.clone(),
        nodes,
    }
}

/// 7 —— 组装讨论视图模型（双板块）。
///
/// - 感想区：仅所有者对当前实例的唯一未删除感想（正文、更新时间、
///   来源状态、快照对比材料）；`input.reflection` 为 None 时感想区为空。
/// - 留言区：线程视图；逻辑层级无限、视觉最多缩进 3 层（visual_depth），
///   更深层 flattened=true 并携带"回复 @某用户"的被回复者显示名，
///   按 (created_at, id) 时间顺序扁平排列。
/// - 渲染所需权限已过滤（本函数不判定权限）；软删除正文在此投影；
///   感想已删除时其直接回复节点标注 DELETED_REFLECTION_NOTE_TEXT。
pub fn build_discussion_view_model(input: &DiscussionViewInput) -> DiscussionViewModel {
    let reflection_section = input.reflection.as_ref().map(|r| ReflectionSectionView {
        reflection_id: r.id.clone(),
        author_display_name: display_name(&input.display_names, &r.author_id),
        content: r.content.clone(),
        updated_at: r.updated_at.clone(),
        link_status: r.link_status.clone(),
        entry_snapshot: r.entry_snapshot.clone(),
        current_snapshot: input.current_snapshot.clone(),
    });
    let reflection_alive = input
        .reflection
        .as_ref()
        .map(|r| r.deleted_at.is_none())
        .unwrap_or(false);
    let threads = input
        .threads
        .iter()
        .map(|t| flatten_thread(t, &input.display_names, reflection_alive))
        .collect();
    DiscussionViewModel {
        reflection_section,
        threads,
    }
}

// ---------------------------------------------------------------------------
// 8 —— 课表变更影响分析（§6.2 影响矩阵 7 行）
// ---------------------------------------------------------------------------

/// 影响分析输入（旧/新修订集 + 作息 + 映射候选 + 学期锚点）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImpactAnalysisInput {
    pub term_start_date: String,
    pub reflections: Vec<Reflection>,
    pub old_entries: Vec<ScheduleEntry>,
    pub old_weeks: Vec<ScheduleEntryWeek>,
    pub new_entries: Vec<ScheduleEntry>,
    pub new_weeks: Vec<ScheduleEntryWeek>,
    /// 旧作息时间节次（钟点变化检测，矩阵行 6）
    pub old_time_slots: Vec<TimeSlot>,
    /// 新作息时间节次
    pub new_time_slots: Vec<TimeSlot>,
    /// propose_entry_mappings 或治理层给出的映射候选
    pub mappings: Vec<EntryMappingCandidate>,
}

/// 影响原因（稳定代码）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ImpactReason {
    /// 矩阵行 7：新增无关课程等，感想不受影响
    NoChange,
    /// 矩阵行 1/2：课程名/教师/地点/节次区间变化
    SourceFieldChanged { fields: Vec<String> },
    /// 矩阵行 6：仅时间配置调整导致钟点变化
    ClockTimesChanged,
    /// 矩阵行 3：移动到其他日期
    MovedToOtherDate,
    /// 矩阵行 4：课程删除/新修订中无延续
    EntryDeleted,
    /// 矩阵行 4：目标日期的教学周被移除
    WeekRemoved,
    /// 矩阵行 5：拆分/合并/映射不确定，未显式重新关联前不得发布
    AmbiguousMapping,
}

/// 单条感想的影响明细。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImpactItem {
    pub reflection_id: String,
    pub old_logical_entry_id: String,
    pub new_logical_entry_id: Option<String>,
    pub entry_date: String,
    /// 该感想应落到的 link_status（歧义映射按未重新关联给出 DETACHED）
    pub resulting_link_status: LinkStatus,
    /// DETACHED 时为 None（当前修订引用置空，矩阵行 4）
    pub resulting_current_revision_id: Option<String>,
    pub reason: ImpactReason,
}

/// 影响分析输出：四类明细。歧义映射存在时上层必须阻断自动发布。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImpactAnalysisReport {
    pub unchanged: Vec<ImpactItem>,
    pub source_changed: Vec<ImpactItem>,
    pub detached: Vec<ImpactItem>,
    pub ambiguous_mappings: Vec<ImpactItem>,
}

impl ImpactAnalysisReport {
    /// 存在歧义映射 → 不得自动发布（返回标记供上层阻断）。
    pub fn blocks_auto_publish(&self) -> bool {
        !self.ambiguous_mappings.is_empty()
    }
}

fn weeks_of(week_rows: &[ScheduleEntryWeek], entry_id: &str) -> Vec<i64> {
    let mut v: Vec<i64> = week_rows
        .iter()
        .filter(|w| w.entry_id == entry_id)
        .map(|w| w.week_no)
        .collect();
    v.sort_unstable();
    v.dedup();
    v
}

fn slot_time(slots: &[TimeSlot], weekday: i64, slot_no: i64) -> Option<(&str, &str)> {
    slots
        .iter()
        .find(|s| s.weekday == weekday && s.slot_no == slot_no)
        .map(|s| (s.start_time.as_str(), s.end_time.as_str()))
}

fn field_diff(o: &ScheduleEntry, n: &ScheduleEntry) -> Vec<String> {
    let mut f = Vec::new();
    if o.course_name != n.course_name {
        f.push("course_name".to_string());
    }
    if o.teacher != n.teacher {
        f.push("teacher".to_string());
    }
    if o.location != n.location {
        f.push("location".to_string());
    }
    if o.start_slot_no != n.start_slot_no || o.end_slot_no != n.end_slot_no {
        f.push("slot_no".to_string());
    }
    f
}

/// 8 —— 课表变更时感想影响分析（§6.2 影响矩阵逐行；留言与感想同规则）。
///
/// 永不自动转移（§4.3 不变量 5）：日期实例不再成立即 DETACHED 且引用置空；
/// 映射不确定进 ambiguous_mappings 并要求上层阻断自动发布。
pub fn analyze_discussion_impact(input: &ImpactAnalysisInput) -> ImpactAnalysisReport {
    let mut report = ImpactAnalysisReport {
        unchanged: Vec::new(),
        source_changed: Vec::new(),
        detached: Vec::new(),
        ambiguous_mappings: Vec::new(),
    };
    let w1 = week1_start(&input.term_start_date);

    for r in &input.reflections {
        let old_entry = input
            .old_entries
            .iter()
            .find(|e| e.logical_entry_id == r.logical_entry_id);
        let base = ImpactItem {
            reflection_id: r.id.clone(),
            old_logical_entry_id: r.logical_entry_id.clone(),
            new_logical_entry_id: None,
            entry_date: r.entry_date.clone(),
            resulting_link_status: LinkStatus::Detached,
            resulting_current_revision_id: None,
            reason: ImpactReason::EntryDeleted,
        };
        let old_entry = match old_entry {
            Some(e) => e,
            None => {
                report.detached.push(base);
                continue;
            }
        };
        let instance = match (w1, parse_iso_date(&r.entry_date)) {
            (Some(w1), Some(d)) => locate_instance(w1, d),
            _ => None,
        };

        let cands: Vec<&EntryMappingCandidate> = input
            .mappings
            .iter()
            .filter(|c| c.old_logical_entry_id == r.logical_entry_id)
            .collect();
        let chosen = cands.iter().find(|c| !c.ambiguous).and_then(|c| c.new_logical_entry_id.clone());
        let ambiguous = cands.iter().any(|c| c.ambiguous);

        if chosen.is_none() && ambiguous {
            // 矩阵行 5：拆分/合并/映射不确定 → 提示影响，未显式重新关联则 DETACHED
            let mut item = base;
            item.new_logical_entry_id = cands
                .iter()
                .find(|c| c.ambiguous)
                .and_then(|c| c.new_logical_entry_id.clone());
            item.reason = ImpactReason::AmbiguousMapping;
            report.ambiguous_mappings.push(item);
            continue;
        }
        let Some(nlid) = chosen else {
            // 新修订无延续 → DETACHED，当前修订引用置空（矩阵行 4）
            report.detached.push(base);
            continue;
        };
        let new_entry = match input.new_entries.iter().find(|e| e.logical_entry_id == nlid) {
            Some(e) => e,
            None => {
                let mut item = base;
                item.new_logical_entry_id = Some(nlid);
                report.detached.push(item);
                continue;
            }
        };

        // 该发生实例在新修订中是否仍成立
        let Some((wd, week_no)) = instance else {
            let mut item = base;
            item.new_logical_entry_id = Some(nlid);
            item.reason = ImpactReason::AmbiguousMapping;
            report.ambiguous_mappings.push(item);
            continue;
        };
        let new_weeks = weeks_of(&input.new_weeks, &new_entry.id);
        if wd != new_entry.weekday || !new_weeks.contains(&week_no) {
            let mut item = base;
            item.new_logical_entry_id = Some(nlid);
            item.reason = if wd != new_entry.weekday {
                ImpactReason::MovedToOtherDate
            } else {
                ImpactReason::WeekRemoved
            };
            report.detached.push(item);
            continue;
        }

        // 实例仍在同一天：区分字段/节次变化 与 钟点变化
        let diff = field_diff(old_entry, new_entry);
        if !diff.is_empty() {
            report.source_changed.push(ImpactItem {
                reflection_id: r.id.clone(),
                old_logical_entry_id: r.logical_entry_id.clone(),
                new_logical_entry_id: Some(nlid),
                entry_date: r.entry_date.clone(),
                resulting_link_status: LinkStatus::SourceChanged,
                resulting_current_revision_id: Some(new_entry.id.clone()),
                reason: ImpactReason::SourceFieldChanged { fields: diff },
            });
            continue;
        }
        let old_clock = (
            slot_time(&input.old_time_slots, old_entry.weekday, old_entry.start_slot_no),
            slot_time(&input.old_time_slots, old_entry.weekday, old_entry.end_slot_no),
        );
        let new_clock = (
            slot_time(&input.new_time_slots, new_entry.weekday, new_entry.start_slot_no),
            slot_time(&input.new_time_slots, new_entry.weekday, new_entry.end_slot_no),
        );
        if old_clock != new_clock {
            report.source_changed.push(ImpactItem {
                reflection_id: r.id.clone(),
                old_logical_entry_id: r.logical_entry_id.clone(),
                new_logical_entry_id: Some(nlid),
                entry_date: r.entry_date.clone(),
                resulting_link_status: LinkStatus::SourceChanged,
                resulting_current_revision_id: Some(new_entry.id.clone()),
                reason: ImpactReason::ClockTimesChanged,
            });
            continue;
        }
        report.unchanged.push(ImpactItem {
            reflection_id: r.id.clone(),
            old_logical_entry_id: r.logical_entry_id.clone(),
            new_logical_entry_id: Some(nlid),
            entry_date: r.entry_date.clone(),
            resulting_link_status: LinkStatus::Active,
            resulting_current_revision_id: Some(new_entry.id.clone()),
            reason: ImpactReason::NoChange,
        });
    }
    report
}

// ---------------------------------------------------------------------------
// 9 —— 条目映射候选（建议，不做自动决定）
// ---------------------------------------------------------------------------

/// 一条 (旧条目 -> 新条目) 映射候选。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EntryMappingCandidate {
    pub old_logical_entry_id: String,
    pub new_logical_entry_id: Option<String>,
    /// 0..=1 置信度；同 logical_entry_id 直接映射为 1.0
    pub confidence: f64,
    /// 不确定（拆分/合并/相似度过低或双候选接近）标记；不做自动决定
    pub ambiguous: bool,
}

fn char_set(s: &str) -> Vec<char> {
    let mut v: Vec<char> = s.chars().filter(|c| !c.is_whitespace()).collect();
    v.sort_unstable();
    v.dedup();
    v
}

fn name_similarity(a: &str, b: &str) -> f64 {
    let (sa, sb) = (char_set(a), char_set(b));
    if sa.is_empty() || sb.is_empty() {
        return 0.0;
    }
    let inter = sa.iter().filter(|c| sb.contains(c)).count();
    let union = sa.len() + sb.len() - inter;
    inter as f64 / union as f64
}

fn slot_iou(o1: i64, e1: i64, o2: i64, e2: i64) -> f64 {
    let lo = o1.max(o2);
    let hi = e1.min(e2);
    let inter = (hi - lo + 1).max(0);
    let union = (e1.max(e2) - o1.min(o2) + 1).max(0);
    if union == 0 {
        0.0
    } else {
        inter as f64 / union as f64
    }
}

fn pair_score(o: &ScheduleEntry, n: &ScheduleEntry) -> f64 {
    let wd = if o.weekday == n.weekday { 1.0 } else { 0.0 };
    let slot = slot_iou(o.start_slot_no, o.end_slot_no, n.start_slot_no, n.end_slot_no);
    let name = name_similarity(&o.course_name, &n.course_name);
    0.35 * wd + 0.25 * slot + 0.40 * name
}

const CONFIDENT_SCORE: f64 = 0.6;
const CONFIDENT_MARGIN: f64 = 0.15;
const WEAK_SCORE: f64 = 0.35;

/// 9 —— 课表修订间条目映射候选。
///
/// - 同 logical_entry_id → 直接映射（confidence 1.0，非歧义）。
/// - 其余按 weekday / 节次区间重叠度 / 课程名字符相似度打分：
///   高分且领先次优足够多 → 单一非歧义候选；否则给出至多 top-2 候选
///   并标 ambiguous。无 ≥0.35 证据时不产出候选（视为未延续）。
/// 本函数只做建议，不做自动决定（§6.2 矩阵行 5）。
pub fn propose_entry_mappings(old: &[ScheduleEntry], new: &[ScheduleEntry]) -> Vec<EntryMappingCandidate> {
    let mut consumed_new: Vec<String> = Vec::new();
    let mut out: Vec<EntryMappingCandidate> = Vec::new();

    for o in old {
        if let Some(n) = new
            .iter()
            .find(|n| n.logical_entry_id == o.logical_entry_id && !consumed_new.contains(&n.logical_entry_id))
        {
            consumed_new.push(n.logical_entry_id.clone());
            out.push(EntryMappingCandidate {
                old_logical_entry_id: o.logical_entry_id.clone(),
                new_logical_entry_id: Some(n.logical_entry_id.clone()),
                confidence: 1.0,
                ambiguous: false,
            });
        }
    }
    for o in old {
        if out.iter().any(|c| c.old_logical_entry_id == o.logical_entry_id) {
            continue;
        }
        let mut scored: Vec<(f64, &ScheduleEntry)> = new
            .iter()
            .filter(|n| !consumed_new.contains(&n.logical_entry_id))
            .map(|n| (pair_score(o, n), n))
            .filter(|(s, _)| *s >= WEAK_SCORE)
            .collect();
        scored.sort_by(|a, b| {
            b.0.partial_cmp(&a.0)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.1.logical_entry_id.cmp(&b.1.logical_entry_id))
        });
        let Some((best, n1)) = scored.first() else { continue };
        let second = scored.get(1).map(|(s2, _)| *s2).unwrap_or(0.0);
        let confident = *best >= CONFIDENT_SCORE && best - second >= CONFIDENT_MARGIN;
        if confident {
            out.push(EntryMappingCandidate {
                old_logical_entry_id: o.logical_entry_id.clone(),
                new_logical_entry_id: Some(n1.logical_entry_id.clone()),
                confidence: *best,
                ambiguous: false,
            });
        } else {
            // 拆分/合并/不确定：给出 top-2 候选并标歧义
            for (s, n) in scored.iter().take(2) {
                out.push(EntryMappingCandidate {
                    old_logical_entry_id: o.logical_entry_id.clone(),
                    new_logical_entry_id: Some(n.logical_entry_id.clone()),
                    confidence: *s,
                    ambiguous: true,
                });
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------
// 10 —— 显式重新关联（矩阵行 5 的解锁动作；授权由 4 把关）
// ---------------------------------------------------------------------------

/// 10 —— 将感想显式重新关联到新 (logical_entry_id, entry_date)，
/// link_status 置 Active，更新 updated_at（now 作参数注入）。
/// 保留创建时快照与来源修订（历史不物理删除，§4.3 不变量 6）。
/// 新日期非法时返回 None，不做变更。仅所有者可发起（由
/// `authorize_discussion_action(RetargetReflection)` 把关）。
pub fn retarget_reflection(
    reflection: &Reflection,
    new_logical_entry_id: &str,
    new_entry_date: &str,
    now: &str,
) -> Option<Reflection> {
    parse_iso_date(new_entry_date)?;
    let mut r = reflection.clone();
    r.logical_entry_id = new_logical_entry_id.to_string();
    r.entry_date = new_entry_date.to_string();
    r.link_status = LinkStatus::Active;
    r.current_entry_revision_id = None; // 由写路径解析当前修订后回填
    r.updated_at = now.to_string();
    Some(r)
}
