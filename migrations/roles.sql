-- Run once as the schema owner after migrations. These are NOLOGIN group roles.
-- Create separate LOGIN principals through your DB/secret manager and grant one group to each.
CREATE ROLE masar_web NOLOGIN;
CREATE ROLE masar_worker NOLOGIN;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO masar_web,masar_worker;
GRANT SELECT ON schema_migrations TO masar_web,masar_worker;
GRANT SELECT,INSERT,UPDATE ON users,jobs,sources TO masar_web;
GRANT SELECT,INSERT,UPDATE,DELETE ON sessions,saved_jobs,rate_limits TO masar_web;
GRANT SELECT,INSERT ON audit_logs TO masar_web;
GRANT SELECT ON sync_runs TO masar_web;
GRANT SELECT,INSERT,UPDATE ON jobs,sources,sync_runs TO masar_worker;
GRANT SELECT,INSERT,UPDATE,DELETE ON sync_leases TO masar_worker;
-- No access to users/sessions/audit_logs for the worker. No schema writes for either service.
