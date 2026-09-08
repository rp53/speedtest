-- Migration: 002_add_ip_columns
-- Feature: txst-speedtest-portal
-- Additive, idempotent migration that captures three richer IP values on each
-- Test_Result. All three columns are NULLABLE and are redacted at write time
-- when REDACT_IP_ADDRESSES=true (same as the existing `ip` column, Req 9.3):
--
--   * public_ip          -- the client's public IP as reported by the
--                           measurement backend's getIP.php (the LEADING IP
--                           token of the engine `clientIp` status field). TEXT
--                           so it can hold either an IPv4 or IPv6 address.
--   * private_ip         -- an OPTIONAL user/technician-supplied "Private / LAN
--                           IP". The browser/server cannot read it, so it comes
--                           from the pre-test form. VARCHAR(45) = the maximum
--                           textual INET length (a fully-expanded IPv6 address,
--                           incl. an IPv4-mapped suffix).
--   * server_observed_ip -- what the server sees at the socket (request.ip).
--                           The pre-existing `ip` column keeps its current
--                           value for back-compat; this column mirrors it (the
--                           same server-derived value is written to both).
--
-- This migration is purely additive: it does NOT re-run any existing DDL from
-- 001 (the table and its indexes already exist). `ADD COLUMN IF NOT EXISTS`
-- makes each statement idempotent, so re-applying the file is a no-op.
--
-- =============================================================================
-- LEAST-PRIVILEGE / PRIVILEGE-SEPARATION NOTE
-- =============================================================================
-- Like 001, this DDL (ALTER TABLE) MUST be run out of band by the privileged
-- migration role, NOT by the application's runtime role. NO new grants are
-- required: the new columns inherit the table-level privileges already granted
-- on test_results, so the runtime role's existing DML grants (INSERT, SELECT,
-- UPDATE, DELETE ON test_results) cover them without any additional GRANT.
-- =============================================================================

ALTER TABLE test_results ADD COLUMN IF NOT EXISTS public_ip TEXT;
ALTER TABLE test_results ADD COLUMN IF NOT EXISTS private_ip VARCHAR(45);
ALTER TABLE test_results ADD COLUMN IF NOT EXISTS server_observed_ip TEXT;
