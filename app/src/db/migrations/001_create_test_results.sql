-- Migration: 001_create_test_results
-- Feature: txst-speedtest-portal
-- Creates the purpose-built test_results table with typed metric columns,
-- discrete queryable location/ticket fields, nullable identity/agent fields,
-- and trend/retention indexes.
--
-- Requirements: 3.8 (discrete queryable columns), 2.8 (building stored as a
-- discrete queryable field), 4.1 (trend grouping by building), 9.5 (retention
-- sweeps by age).
--
-- =============================================================================
-- LEAST-PRIVILEGE / PRIVILEGE-SEPARATION NOTES
-- =============================================================================
-- This migration (DDL: CREATE TABLE / CREATE INDEX) MUST be run out of band by a
-- separate, privileged migration role -- NOT by the application's runtime role.
--
--   * Migration role (out of band): holds DDL privileges (CREATE/ALTER/DROP on
--     the schema) and is used only to apply migrations. It is never configured
--     as the application's runtime database user.
--
--   * Runtime role (application): limited to DML on test_results only, i.e.
--     INSERT, SELECT, UPDATE, DELETE. It has NO DDL privileges and cannot alter
--     the schema. Grant exactly:
--
--         GRANT INSERT, SELECT, UPDATE, DELETE ON test_results TO <runtime_role>;
--         GRANT USAGE, SELECT ON SEQUENCE test_results_id_seq TO <runtime_role>;
--
--     (The sequence grant is required so the runtime role can INSERT rows that
--     use the BIGSERIAL id default.)
--
-- The grants above are intentionally NOT executed by this migration, because the
-- runtime role name is environment-specific and privilege administration is a
-- separate operational concern from schema definition. Apply them under the
-- privileged migration role after this migration runs.
-- =============================================================================

CREATE TABLE test_results (
    id                     BIGSERIAL PRIMARY KEY,
    timestamp              TIMESTAMPTZ  NOT NULL DEFAULT now(),   -- UTC, second precision (Req 3.2)

    -- Core metrics (Req 1, 3.2)
    dl_mbps                NUMERIC(10,2) NOT NULL,                -- 0.00 .. 100000.00
    ul_mbps                NUMERIC(10,2) NOT NULL,
    ping_ms                NUMERIC(8,2)  NOT NULL,                -- 0.00 .. 60000.00
    jitter_ms              NUMERIC(8,2)  NOT NULL,

    -- Latency-under-load / loss (nullable per Req 3.4)
    idle_latency_ms        NUMERIC(8,2),
    loaded_latency_dl_ms   NUMERIC(8,2),
    loaded_latency_ul_ms   NUMERIC(8,2),
    packet_loss_pct        NUMERIC(4,1),                          -- 0.0 .. 100.0

    -- Network identity
    ip                     TEXT,                                  -- redacted when enabled (Req 9.3)
    isp                    TEXT,                                  -- nullable (Req 3.4)
    ua                     TEXT,                                  -- nullable (Req 3.4)

    -- Location & ticket (discrete, queryable) (Req 2.8, 3.8)
    building               VARCHAR(100),
    room                   VARCHAR(100),
    ticket_number          VARCHAR(100),

    -- Authenticated user attributes (null when unattributed) (Req 3.5, 5.9, 9.6)
    user_upn               VARCHAR(320),
    user_display_name      VARCHAR(200),

    -- Agent-supplied telemetry (nullable; filled later) (Req 6.4)
    ssid                   VARCHAR(255),
    network_info           TEXT,
    os_info                TEXT,

    -- Raw client log (redacted when enabled)
    client_log             TEXT
);

-- Trend queries: aggregate by building within a time range (Req 4)
CREATE INDEX idx_test_results_building_ts ON test_results (building, timestamp);
-- Retention sweeps by age (Req 9.5)
CREATE INDEX idx_test_results_ts ON test_results (timestamp);
