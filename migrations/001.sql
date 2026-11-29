CREATE TABLE users (
 id uuid PRIMARY KEY, email text NOT NULL UNIQUE, name text NOT NULL,
 password_hash text NOT NULL, role text NOT NULL DEFAULT 'user' CHECK(role IN ('user','moderator','admin')),
 active boolean NOT NULL DEFAULT true, mfa_secret text, mfa_last_step bigint NOT NULL DEFAULT -1,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
 token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 csrf_token text NOT NULL, mfa_verified boolean NOT NULL DEFAULT false, pending_mfa text,
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, last_seen timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE sources (id text PRIMARY KEY, name text NOT NULL, enabled boolean NOT NULL DEFAULT true, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE jobs (
 id uuid PRIMARY KEY, source_id text NOT NULL REFERENCES sources(id), external_id text NOT NULL,
 title text NOT NULL, company text NOT NULL, country text NOT NULL CHECK(country='SA'), city text NOT NULL,
 mode text NOT NULL CHECK(mode IN ('حضوري','عن بُعد','هجين','غير محدد')),
 contract text NOT NULL CHECK(contract IN ('دائم','موسمي','مؤقت','غير محدد')),
 education text NOT NULL, experience integer CHECK(experience BETWEEN 0 AND 60),
 salary_min integer CHECK(salary_min>=0), salary_max integer CHECK(salary_max>=salary_min),
 description text NOT NULL, skills jsonb NOT NULL DEFAULT '[]', category text NOT NULL DEFAULT '',
 apply_url text, status text NOT NULL CHECK(status IN ('pending','published','hidden','closed')),
 demo boolean NOT NULL DEFAULT false, search_text text NOT NULL,
 published_at timestamptz NOT NULL, expires_at timestamptz, last_seen_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(source_id,external_id)
);
CREATE INDEX jobs_public_date ON jobs(status,published_at DESC,id);
CREATE INDEX jobs_city_mode ON jobs(city,mode,status);
CREATE INDEX jobs_expiry ON jobs(expires_at);
CREATE TABLE saved_jobs (user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,job_id));
CREATE TABLE audit_logs (id uuid PRIMARY KEY, actor_id uuid REFERENCES users(id), action text NOT NULL, target text, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX audit_date ON audit_logs(created_at DESC);
CREATE TABLE sync_runs (id uuid PRIMARY KEY, source_id text NOT NULL REFERENCES sources(id), status text NOT NULL, imported integer NOT NULL DEFAULT 0, rejected integer NOT NULL DEFAULT 0, error_code text, started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz);
CREATE TABLE rate_limits (bucket text PRIMARY KEY, count integer NOT NULL, expires_at timestamptz NOT NULL);
CREATE INDEX rate_limits_expiry ON rate_limits(expires_at);
CREATE TABLE sync_leases (source_id text PRIMARY KEY REFERENCES sources(id), owner uuid NOT NULL, expires_at timestamptz NOT NULL);
