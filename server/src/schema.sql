-- SPEC-3.0 §4.2 核心数据模型（服务器权威库）
-- 布尔 INTEGER 0/1；时间戳 ISO 8601 UTC 文本；ID UUID 文本；schema_version 每条共享记录携带。

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user','admin')),
  status TEXT NOT NULL CHECK(status IN ('active','disabled')),
  avatar_text TEXT,
  created_at TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  -- 注销标记：1 = 管理员已注销（保留账号行与治理外键，内容对其他用户不可见，不占名额）。
  -- 不同步到客户端（USER_PAYLOAD_COLS 不含此列），客户端看到的 status 仍为 disabled。
  revoked INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  schema_version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS login_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  source_ip TEXT,
  schema_version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS time_configs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  UNIQUE(user_id, name, version)
);

CREATE TABLE IF NOT EXISTS time_slots (
  id TEXT PRIMARY KEY,
  config_id TEXT NOT NULL REFERENCES time_configs(id),
  weekday INTEGER NOT NULL CHECK(weekday BETWEEN 1 AND 7),
  slot_no INTEGER NOT NULL CHECK(slot_no BETWEEN 1 AND 30),
  label TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  UNIQUE(config_id, weekday, slot_no),
  CHECK(end_time > start_time)
);

CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  term_name TEXT NOT NULL,
  term_start_date TEXT NOT NULL,
  term_end_date TEXT NOT NULL,
  total_weeks INTEGER NOT NULL,
  time_config_id TEXT REFERENCES time_configs(id),
  status TEXT NOT NULL CHECK(status IN ('draft','published','archived')),
  is_current INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL,
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  schema_version INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_schedules_current
  ON schedules(owner_id, term_name) WHERE is_current = 1 AND status = 'published';

CREATE TABLE IF NOT EXISTS schedule_entry_identities (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  term_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  retired_at TEXT,
  schema_version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS schedule_entries (
  id TEXT PRIMARY KEY,
  logical_entry_id TEXT NOT NULL REFERENCES schedule_entry_identities(id),
  schedule_id TEXT NOT NULL REFERENCES schedules(id),
  weekday INTEGER NOT NULL CHECK(weekday BETWEEN 1 AND 7),
  start_slot_no INTEGER NOT NULL CHECK(start_slot_no BETWEEN 1 AND 30),
  end_slot_no INTEGER NOT NULL CHECK(end_slot_no BETWEEN 1 AND 30),
  course_name TEXT NOT NULL,
  teacher TEXT,
  location TEXT,
  confidence REAL,
  extras TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  UNIQUE(schedule_id, logical_entry_id),
  CHECK(start_slot_no <= end_slot_no)
);

CREATE TABLE IF NOT EXISTS schedule_entry_weeks (
  entry_id TEXT NOT NULL REFERENCES schedule_entries(id),
  week_no INTEGER NOT NULL CHECK(week_no >= 1),
  schema_version INTEGER NOT NULL,
  PRIMARY KEY(entry_id, week_no)
);

CREATE TABLE IF NOT EXISTS reflections (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL REFERENCES users(id),
  logical_entry_id TEXT NOT NULL REFERENCES schedule_entry_identities(id),
  entry_date TEXT NOT NULL,
  schedule_id_at_creation TEXT NOT NULL REFERENCES schedules(id),
  source_entry_revision_id TEXT NOT NULL REFERENCES schedule_entries(id),
  current_entry_revision_id TEXT REFERENCES schedule_entries(id),
  entry_snapshot TEXT NOT NULL,
  link_status TEXT NOT NULL CHECK(link_status IN ('active','source_changed','detached')),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  schema_version INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_reflections_unique
  ON reflections(author_id, logical_entry_id, entry_date) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS schedule_messages (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL REFERENCES schedules(id),
  logical_entry_id TEXT NOT NULL REFERENCES schedule_entry_identities(id),
  entry_date TEXT NOT NULL,
  author_id TEXT NOT NULL REFERENCES users(id),
  target_type TEXT NOT NULL CHECK(target_type IN ('entry','reflection','message')),
  target_reflection_id TEXT REFERENCES reflections(id),
  parent_message_id TEXT REFERENCES schedule_messages(id),
  root_message_id TEXT REFERENCES schedule_messages(id),
  depth INTEGER NOT NULL DEFAULT 0,
  target_snapshot TEXT,
  link_status TEXT NOT NULL CHECK(link_status IN ('active','source_changed','detached')),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT,
  deleted_by TEXT REFERENCES users(id),
  schema_version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS update_proposals (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  reason TEXT NOT NULL,
  package_name TEXT NOT NULL,
  package_sha256 TEXT NOT NULL,
  proposer_id TEXT NOT NULL REFERENCES users(id),
  electorate_size INTEGER NOT NULL,
  threshold INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('voting','approved','rejected','withdrawn')),
  created_at TEXT NOT NULL,
  decided_at TEXT,
  schema_version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS proposal_electorate (
  proposal_id TEXT NOT NULL REFERENCES update_proposals(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  schema_version INTEGER NOT NULL,
  PRIMARY KEY(proposal_id, user_id)
);

CREATE TABLE IF NOT EXISTS votes (
  proposal_id TEXT NOT NULL REFERENCES update_proposals(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  ballot TEXT NOT NULL CHECK(ballot IN ('approve','reject','abstain')),
  updated_at TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  PRIMARY KEY(proposal_id, user_id)
);

CREATE TABLE IF NOT EXISTS vote_events (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES update_proposals(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  previous_ballot TEXT,
  new_ballot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  schema_version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS change_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK(op IN ('upsert','delete')),
  payload TEXT NOT NULL,
  actor_id TEXT,
  created_at TEXT NOT NULL
);

-- ADR-MAIN-10：幂等去重基础设施（服务器本地，不同步）
CREATE TABLE IF NOT EXISTS idempotency_keys (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  response TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(user_id, key)
);