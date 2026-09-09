-- Migration: 003_add_building_details_and_floor
-- Feature: txst-speedtest-portal
-- Additive, idempotent migration that captures a richer, CSV-driven building
-- selection plus a numeric floor on each Test_Result.
--
-- The pre-test form now REQUIRES the user to pick a Building from a controlled
-- list (app/public/data/buildings.csv) and to enter a numeric Floor; Room
-- remains an OPTIONAL free-text field (the existing `room` column is retained
-- and unchanged). When a building is chosen, the server resolves it in the CSV
-- catalog and denormalizes its details onto the row so each Test_Result is a
-- self-contained, point-in-time snapshot (a later CSV edit never rewrites
-- history, and single-table reporting/trends stay simple).
--
-- Columns added (all NULLABLE so this migration is safe on existing rows, which
-- keep NULLs for the new fields):
--
--   * floor                 -- user-entered floor as a number. NUMERIC so it
--                              can hold e.g. 1, 2, 13 (and, defensively, a
--                              basement level like -1). The form requires it
--                              going forward; older rows stay NULL.
--   * building_code         -- the CSV "Property" identifier the form submits
--                              (e.g. '816'); the stable key the server used to
--                              resolve the building. VARCHAR(32).
--   * building_description  -- the CSV "Description" (friendly name shown to the
--                              user, e.g. 'ALBERT B. ALKEK LIBRARY'). TEXT since
--                              a few descriptions are long/multi-line.
--   * building_address1     -- CSV "Address 1". TEXT.
--   * building_city         -- CSV "City". VARCHAR(100).
--   * building_state        -- CSV "State" (e.g. 'TX'). VARCHAR(50).
--   * building_zip          -- CSV "Zip Code". VARCHAR(20) (kept textual to
--                              preserve any leading zeros / extended formats).
--   * building_abbreviation -- CSV "Abbreviation" (may be empty for some
--                              buildings). VARCHAR(50).
--
-- The pre-existing `building` column is retained: the server continues to write
-- the human-readable building Description into it for backward compatibility
-- with the existing trend aggregation (GROUP BY building) and the
-- idx_test_results_building_ts index. `building_description` mirrors that value
-- and is the canonical denormalized detail alongside the other building_* cols.
--
-- This migration is purely additive: it does NOT re-run any DDL from 001/002.
-- `ADD COLUMN IF NOT EXISTS` makes each statement idempotent, so re-applying the
-- file is a no-op.
--
-- =============================================================================
-- LEAST-PRIVILEGE / PRIVILEGE-SEPARATION NOTE
-- =============================================================================
-- Like 001/002, this DDL (ALTER TABLE) MUST be run out of band by the privileged
-- migration role, NOT by the application's runtime role. NO new grants are
-- required: the new columns inherit the table-level privileges already granted
-- on test_results, so the runtime role's existing DML grants (INSERT, SELECT,
-- UPDATE, DELETE ON test_results) cover them without any additional GRANT.
-- =============================================================================

ALTER TABLE test_results ADD COLUMN IF NOT EXISTS floor                 NUMERIC(6,1);
ALTER TABLE test_results ADD COLUMN IF NOT EXISTS building_code         VARCHAR(32);
ALTER TABLE test_results ADD COLUMN IF NOT EXISTS building_description  TEXT;
ALTER TABLE test_results ADD COLUMN IF NOT EXISTS building_address1     TEXT;
ALTER TABLE test_results ADD COLUMN IF NOT EXISTS building_city         VARCHAR(100);
ALTER TABLE test_results ADD COLUMN IF NOT EXISTS building_state        VARCHAR(50);
ALTER TABLE test_results ADD COLUMN IF NOT EXISTS building_zip          VARCHAR(20);
ALTER TABLE test_results ADD COLUMN IF NOT EXISTS building_abbreviation VARCHAR(50);
