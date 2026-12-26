-- Sektor v2 schema. Idempotent: every statement can be re-run. One statement per ';'.
-- JSON columns hold documents from packages/core/src/contracts.ts. Timestamps are ISO 8601 UTC.
CREATE TABLE IF NOT EXISTS sektor_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')), pw_hash TEXT NOT NULL, pw_salt TEXT NOT NULL, pw_iters INTEGER NOT NULL, failed_logins INTEGER NOT NULL DEFAULT 0, locked_until TEXT, created_at TEXT NOT NULL, last_login_at TEXT);
CREATE TABLE IF NOT EXISTS sektor_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES sektor_users(id) ON DELETE CASCADE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_api_tokens (id TEXT PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, scopes TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT);
CREATE TABLE IF NOT EXISTS sektor_modules (slug TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, label TEXT NOT NULL, icon TEXT NOT NULL, grp TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL, built_in INTEGER NOT NULL DEFAULT 0, fields TEXT NOT NULL DEFAULT '[]', config TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_module_records (id TEXT PRIMARY KEY, module_slug TEXT NOT NULL REFERENCES sektor_modules(slug) ON DELETE CASCADE, data TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'published', updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_schemas (id TEXT PRIMARY KEY, manifest TEXT NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_pages (slug TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', rev INTEGER NOT NULL DEFAULT 1, draft_sections TEXT NOT NULL, live_sections TEXT NOT NULL DEFAULT '[]', seo TEXT NOT NULL, live_seo TEXT NOT NULL DEFAULT '{}', live_title TEXT NOT NULL DEFAULT '', launch_score INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_page_revisions (slug TEXT NOT NULL, rev INTEGER NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL, author TEXT NOT NULL, launch_score INTEGER NOT NULL, sections TEXT NOT NULL, seo TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (slug, rev));
CREATE TABLE IF NOT EXISTS sektor_blog_posts (slug TEXT PRIMARY KEY, title TEXT NOT NULL, excerpt TEXT NOT NULL, body TEXT NOT NULL, cover TEXT, tags TEXT NOT NULL DEFAULT '[]', author TEXT NOT NULL, seo TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', rev INTEGER NOT NULL DEFAULT 1, seo_score INTEGER NOT NULL DEFAULT 0, reading_minutes INTEGER NOT NULL DEFAULT 1, published_at TEXT, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_media (id TEXT PRIMARY KEY, r2_key TEXT NOT NULL UNIQUE, content_hash TEXT NOT NULL UNIQUE, filename TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, focal_x REAL NOT NULL DEFAULT 0.5, focal_y REAL NOT NULL DEFAULT 0.5, alt TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_facts (key TEXT PRIMARY KEY, label TEXT NOT NULL, type TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_facts_refs (fact_key TEXT NOT NULL, page_slug TEXT NOT NULL, PRIMARY KEY (fact_key, page_slug)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sektor_theme (id TEXT PRIMARY KEY, tokens TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_memory_decisions (id TEXT PRIMARY KEY, topic TEXT NOT NULL, decision TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_branches (slug TEXT PRIMARY KEY, label TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_branch_entries (branch_slug TEXT NOT NULL REFERENCES sektor_branches(slug) ON DELETE CASCADE, page_slug TEXT NOT NULL, base_rev INTEGER NOT NULL, base_doc TEXT NOT NULL, doc TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (branch_slug, page_slug));
CREATE TABLE IF NOT EXISTS sektor_snapshots (id TEXT PRIMARY KEY, target TEXT NOT NULL, label TEXT NOT NULL, author TEXT NOT NULL, ops TEXT NOT NULL, reverse_ops TEXT NOT NULL, changes TEXT NOT NULL, rev_before INTEGER NOT NULL, rev_after INTEGER NOT NULL, score_before INTEGER, score_after INTEGER, tokens_saved INTEGER NOT NULL DEFAULT 0, sample INTEGER NOT NULL DEFAULT 0, rolled_back_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_repair_packets (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, path TEXT NOT NULL, title TEXT NOT NULL, brief TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'open', first_seen TEXT NOT NULL, last_seen TEXT NOT NULL);
-- Daily aggregates, one row per (day, kind, key). `samples` is a JSON array of at most 200 latencies for p50/p95.
CREATE TABLE IF NOT EXISTS sektor_telemetry_events (day TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, samples TEXT NOT NULL DEFAULT '[]', tokens INTEGER NOT NULL DEFAULT 0, sample INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, kind, key)) WITHOUT ROWID;
-- Key-only by design: `arg_keys` lists argument key paths, never values. No IPs, emails or free text.
CREATE TABLE IF NOT EXISTS sektor_audit_log (id TEXT PRIMARY KEY, at TEXT NOT NULL, actor_id TEXT NOT NULL, actor_kind TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, arg_keys TEXT NOT NULL DEFAULT '[]', status INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_sektor_records_module ON sektor_module_records (module_slug, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sektor_snapshots_created ON sektor_snapshots (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sektor_audit_at ON sektor_audit_log (at DESC);
CREATE INDEX IF NOT EXISTS idx_sektor_sessions_expiry ON sektor_sessions (expires_at);
-- Sektor v2.1.0 additions: Sectors installs, R2 backups, updater config, upgrade jobs, admin prefs.
CREATE TABLE IF NOT EXISTS sektor_sector_installs (slug TEXT PRIMARY KEY, version TEXT NOT NULL, tier TEXT NOT NULL CHECK (tier IN ('runtime','code')), enabled INTEGER NOT NULL DEFAULT 1, pinned INTEGER NOT NULL DEFAULT 1, archived INTEGER NOT NULL DEFAULT 0, manifest TEXT NOT NULL, config TEXT NOT NULL DEFAULT '{}', installed_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_backups (id TEXT PRIMARY KEY, r2_key TEXT NOT NULL UNIQUE, app_version TEXT NOT NULL, trigger TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, table_counts TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, created_by TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_updater_config (id TEXT PRIMARY KEY, channel TEXT NOT NULL DEFAULT 'stable', auto_backup INTEGER NOT NULL DEFAULT 1, github_repo TEXT NOT NULL DEFAULT '', github_workflow TEXT NOT NULL DEFAULT 'sektor-upgrade.yml', github_token_enc TEXT NOT NULL DEFAULT '', cf_account_id TEXT NOT NULL DEFAULT '', cf_script_name TEXT NOT NULL DEFAULT '', cf_token_enc TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_upgrade_jobs (id TEXT PRIMARY KEY, from_version TEXT NOT NULL, target_version TEXT NOT NULL, status TEXT NOT NULL, backup_id TEXT, message TEXT NOT NULL DEFAULT '', manual_command TEXT, workflow_run_url TEXT, started_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_admin_prefs (id TEXT PRIMARY KEY, theme_id TEXT NOT NULL DEFAULT 'slate-blue', updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_sektor_backups_created ON sektor_backups (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sektor_upgrade_jobs_started ON sektor_upgrade_jobs (started_at DESC);
-- Sektor v2.2.0 additions: Operator harness, custom themes, sidebar, i18n, stock, redirects, webhooks.
CREATE TABLE IF NOT EXISTS sektor_llm_profiles (id TEXT PRIMARY KEY, name TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, base_url TEXT NOT NULL DEFAULT '', wire TEXT NOT NULL DEFAULT 'openai', api_key_enc TEXT NOT NULL DEFAULT '', key_hint TEXT NOT NULL DEFAULT '', max_tokens INTEGER NOT NULL DEFAULT 4096, is_default INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_operator_sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL, profile_id TEXT, mode TEXT NOT NULL DEFAULT 'manual', locale TEXT NOT NULL DEFAULT 'en', branch TEXT, messages TEXT NOT NULL DEFAULT '[]', created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_operator_checkpoints (turn_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', scopes TEXT NOT NULL DEFAULT '[]', snapshot TEXT NOT NULL, touched TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_playbooks (id TEXT PRIMARY KEY, command TEXT NOT NULL UNIQUE, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', prompt TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'manual', built_in INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_custom_themes (id TEXT PRIMARY KEY, name TEXT NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('dark','light')), tokens TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_sidebar_prefs (id TEXT PRIMARY KEY, prefs TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_i18n_config (id TEXT PRIMARY KEY, config TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_seo_config (id TEXT PRIMARY KEY, config TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_stock_items (id TEXT PRIMARY KEY, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, product_record_id TEXT, qty INTEGER NOT NULL DEFAULT 0, reserved INTEGER NOT NULL DEFAULT 0, low_stock_threshold INTEGER NOT NULL DEFAULT 5, unit_cost REAL, location TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_stock_movements (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, sku TEXT NOT NULL, delta INTEGER NOT NULL, qty_after INTEGER NOT NULL, source TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', actor TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_stock_connectors (id TEXT PRIMARY KEY, name TEXT NOT NULL, provider TEXT NOT NULL, sync_mode TEXT NOT NULL, endpoint_url TEXT NOT NULL, auth_header TEXT NOT NULL DEFAULT 'Authorization', field_map TEXT NOT NULL DEFAULT '{}', api_key_enc TEXT NOT NULL DEFAULT '', last_sync_at TEXT, last_sync_status TEXT NOT NULL DEFAULT 'never', last_sync_message TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_redirects (id TEXT PRIMARY KEY, from_path TEXT NOT NULL UNIQUE, to_url TEXT NOT NULL, status INTEGER NOT NULL DEFAULT 301, enabled INTEGER NOT NULL DEFAULT 1, hits INTEGER NOT NULL DEFAULT 0, last_hit_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_webhooks (id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, events TEXT NOT NULL DEFAULT '[]', enabled INTEGER NOT NULL DEFAULT 1, secret_enc TEXT NOT NULL, secret_prefix TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sektor_webhook_deliveries (id TEXT PRIMARY KEY, hook_id TEXT NOT NULL, event TEXT NOT NULL, status TEXT NOT NULL, http_status INTEGER, signature TEXT NOT NULL DEFAULT '', duration_ms INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', payload TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_sektor_stock_movements_created ON sektor_stock_movements (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sektor_webhook_deliveries_created ON sektor_webhook_deliveries (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sektor_operator_sessions_updated ON sektor_operator_sessions (updated_at DESC);
-- Guarded ALTERs: bootstrap runs each one on its own and ignores "duplicate column name".
ALTER TABLE sektor_updater_config ADD COLUMN allow_direct_main_commit INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sektor_updater_config ADD COLUMN allow_core_path_edits INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sektor_updater_config ADD COLUMN default_branch TEXT NOT NULL DEFAULT 'main';
-- v2.3.0 (schema 5): multi-model providers and hot-path composite indexes.
ALTER TABLE sektor_llm_profiles ADD COLUMN enabled_models_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE sektor_llm_profiles ADD COLUMN default_model TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_sektor_checkpoints_session ON sektor_operator_checkpoints (session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sektor_pages_status_sort ON sektor_pages (status, sort_order, slug);
CREATE INDEX IF NOT EXISTS idx_sektor_blog_status_pub ON sektor_blog_posts (status, published_at DESC, slug);
CREATE INDEX IF NOT EXISTS idx_sektor_repair_status ON sektor_repair_packets (status);
-- v2.4.0 (schema 6): capabilities, memory, knowledge index, Next Pass, connection modes, direct upgrade, personal tokens.
CREATE TABLE IF NOT EXISTS sektor_user_caps (user_id TEXT NOT NULL REFERENCES sektor_users(id) ON DELETE CASCADE, cap TEXT NOT NULL CHECK (cap IN ('backlog.review','code.maintain','memory.curate')), granted_by TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (user_id, cap)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sektor_memory (id TEXT PRIMARY KEY, scope_key TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('fact','preference','decision','procedure','episode')), title TEXT NOT NULL, body TEXT NOT NULL CHECK (length(body) <= 600), source TEXT NOT NULL CHECK (source IN ('stated','inferred','imported')), evidence TEXT NOT NULL DEFAULT '', pinned INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','proposed','superseded')), superseded_by TEXT, expires_at TEXT, author_id TEXT NOT NULL, author_kind TEXT NOT NULL CHECK (author_kind IN ('user','agent','token')), rev INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_sektor_memory_scope ON sektor_memory (scope_key, status, pinned DESC, updated_at DESC);
-- Forgotten notes leave only their id, so a restore never brings one back. Excluded from backups.
CREATE TABLE IF NOT EXISTS sektor_memory_tombstones (id TEXT PRIMARY KEY, forgotten_at TEXT NOT NULL);
-- Knowledge index: rebuildable from source tables, so it is never backed up.
CREATE TABLE IF NOT EXISTS sektor_kb_chunks (id TEXT PRIMARY KEY, source TEXT NOT NULL, source_id TEXT NOT NULL, scope_key TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, tag TEXT NOT NULL, hash TEXT NOT NULL, tokens INTEGER NOT NULL, author TEXT, untrusted INTEGER NOT NULL DEFAULT 0, vectorized INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, vec_id TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_sektor_kb_source ON sektor_kb_chunks (source, source_id);
CREATE INDEX IF NOT EXISTS idx_sektor_kb_scope ON sektor_kb_chunks (scope_key);
CREATE INDEX IF NOT EXISTS idx_sektor_kb_vectorized ON sektor_kb_chunks (vectorized);
CREATE INDEX IF NOT EXISTS idx_sektor_kb_vec ON sektor_kb_chunks (vec_id);
-- The knowledge-index dirty scan reads "changed since"; these keep it from scanning whole tables.
CREATE INDEX IF NOT EXISTS idx_sektor_pages_updated ON sektor_pages (updated_at);
CREATE INDEX IF NOT EXISTS idx_sektor_blog_updated ON sektor_blog_posts (updated_at);
CREATE INDEX IF NOT EXISTS idx_sektor_records_updated ON sektor_module_records (updated_at);
CREATE INDEX IF NOT EXISTS idx_sektor_opsessions_updated ON sektor_operator_sessions (updated_at);
CREATE VIRTUAL TABLE IF NOT EXISTS sektor_kb_fts USING fts5(chunk_id UNINDEXED, title, text, tokenize = 'unicode61 remove_diacritics 2');
CREATE TABLE IF NOT EXISTS sektor_index_queue (chunk_ref TEXT PRIMARY KEY, op TEXT NOT NULL CHECK (op IN ('upsert','delete')), queued_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
-- Next Pass (Tier 2 code Sector `next-pass`).
CREATE TABLE IF NOT EXISTS sektor_np_items (id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, kind TEXT NOT NULL CHECK (kind IN ('friction','bug','idea','upgrade')), title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', area TEXT NOT NULL DEFAULT '', severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high','critical')), status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','triaged','accepted','in_brief','shipped','declined','duplicate')), rank REAL NOT NULL DEFAULT 0, target_version TEXT NOT NULL DEFAULT '', votes INTEGER NOT NULL DEFAULT 0, evidence TEXT NOT NULL DEFAULT '{}', proposed_fix TEXT NOT NULL DEFAULT '', origin TEXT NOT NULL CHECK (origin IN ('human','in-app-agent','external-agent','external-paste','sentinel')), untrusted INTEGER NOT NULL DEFAULT 0, duplicate_of TEXT, author_id TEXT NOT NULL, author_kind TEXT NOT NULL DEFAULT 'user', rev INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_sektor_np_status ON sektor_np_items (status, target_version, rank);
CREATE INDEX IF NOT EXISTS idx_sektor_np_author_day ON sektor_np_items (author_id, created_at DESC);
CREATE TABLE IF NOT EXISTS sektor_np_votes (item_id TEXT NOT NULL REFERENCES sektor_np_items(id) ON DELETE CASCADE, user_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (item_id, user_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sektor_np_comments (id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES sektor_np_items(id) ON DELETE CASCADE, author_id TEXT NOT NULL, body TEXT NOT NULL, private INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, untrusted INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_sektor_np_comments_item ON sektor_np_comments (item_id, created_at);
CREATE TABLE IF NOT EXISTS sektor_np_plans (target_version TEXT PRIMARY KEY, body TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL, proposal TEXT);
CREATE TABLE IF NOT EXISTS sektor_np_plan_revisions (target_version TEXT NOT NULL, rev INTEGER NOT NULL, body TEXT NOT NULL, updated_by TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (target_version, rev));
CREATE TABLE IF NOT EXISTS sektor_np_briefs (id TEXT PRIMARY KEY, target_version TEXT NOT NULL, item_ids TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'exported', created_by TEXT NOT NULL, created_at TEXT NOT NULL, exported_at TEXT, committed_path TEXT);
ALTER TABLE sektor_updater_config ADD COLUMN connection_mode TEXT NOT NULL DEFAULT 'standalone';
ALTER TABLE sektor_upgrade_jobs ADD COLUMN path TEXT NOT NULL DEFAULT 'github';
ALTER TABLE sektor_upgrade_jobs ADD COLUMN step TEXT NOT NULL DEFAULT '';
ALTER TABLE sektor_upgrade_jobs ADD COLUMN step_state TEXT NOT NULL DEFAULT '{}';
ALTER TABLE sektor_operator_sessions ADD COLUMN summary TEXT NOT NULL DEFAULT '';
ALTER TABLE sektor_operator_sessions ADD COLUMN summarized_through INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sektor_sessions ADD COLUMN reauth_at TEXT;
ALTER TABLE sektor_api_tokens ADD COLUMN owner_user_id TEXT;
