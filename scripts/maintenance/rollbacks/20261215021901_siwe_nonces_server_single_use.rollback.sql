-- Rollback of 20261215021901_siwe_nonces_server_single_use.sql.
-- Drops issue_siwe_nonce, consume_siwe_nonce and public.siwe_nonces (only
-- short-lived nonces; nothing else references them). Roll the API routes back
-- to the cookie-only build FIRST: the server-side routes refuse every sign-in
-- (503) once the functions are gone. A second run is a no-op.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DROP FUNCTION IF EXISTS public.consume_siwe_nonce(text);
DROP FUNCTION IF EXISTS public.issue_siwe_nonce(text);
DROP TABLE IF EXISTS public.siwe_nonces;

COMMIT;
