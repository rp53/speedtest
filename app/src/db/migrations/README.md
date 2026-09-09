# Database Migrations

SQL migrations for the TXST Speedtest Portal `Results_Database` (Amazon RDS for
PostgreSQL). Files are named `NNN_description.sql` and applied in ascending
numeric order.

Apply order: files run in ascending numeric order — `001`, `002`, then `003`.

| Migration | Description |
| --- | --- |
| `001_create_test_results.sql` | Creates the `test_results` table (typed NUMERIC metrics; discrete `building`/`room`/`ticket_number`; nullable identity, agent, and log fields) plus the `idx_test_results_building_ts` and `idx_test_results_ts` indexes. |
| `002_add_ip_columns.sql` | Additive, idempotent (`ADD COLUMN IF NOT EXISTS`). Adds three nullable IP columns: `public_ip TEXT` (client public IP from `getIP.php`), `private_ip VARCHAR(45)` (optional user-provided LAN IP), and `server_observed_ip TEXT` (mirrors `request.ip`; the existing `ip` column is kept as-is). All are redacted when `REDACT_IP_ADDRESSES=true`. No new grants are needed — the columns inherit the table's existing DML privileges. |
| `003_add_building_details_and_floor.sql` | Additive, idempotent (`ADD COLUMN IF NOT EXISTS`). Supports the CSV-driven Building selection (required), numeric `floor` (required), and optional `room`. Adds `floor NUMERIC(6,1)` and the denormalized building detail columns resolved server-side from `app/public/data/buildings.csv`: `building_code VARCHAR(32)`, `building_description TEXT`, `building_address1 TEXT`, `building_city VARCHAR(100)`, `building_state VARCHAR(50)`, `building_zip VARCHAR(20)`, `building_abbreviation VARCHAR(50)`. All nullable (existing rows keep NULLs). The existing `building` column is retained and continues to hold the building Description for trend aggregation. No new grants are needed — the columns inherit the table's existing DML privileges. |

## Privilege separation (least privilege)

Migrations and application runtime use **different database roles**:

- **Migration role (privileged, out of band).** Holds DDL privileges
  (`CREATE`/`ALTER`/`DROP`) and is used solely to apply the files in this
  directory. It is never used as the application's runtime connection user.
  Schema changes are applied out of band (deploy/ops step), not by the running
  app.

- **Runtime role (application).** Restricted to DML on `test_results` only:
  `INSERT`, `SELECT`, `UPDATE`, `DELETE`. It has no DDL privileges and cannot
  modify the schema.

After `001_create_test_results.sql` is applied under the migration role, grant
the runtime role its limited privileges (also under the migration role).
Subsequent additive migrations such as `002_add_ip_columns.sql` need no new
grants — new columns inherit the table-level privileges already granted here:

```sql
GRANT INSERT, SELECT, UPDATE, DELETE ON test_results TO <runtime_role>;
GRANT USAGE, SELECT ON SEQUENCE test_results_id_seq TO <runtime_role>;
```

The sequence grant lets the runtime role use the `BIGSERIAL` `id` default on
`INSERT`. These grants are intentionally kept out of the migration file because
the runtime role name is environment-specific and privilege administration is a
separate operational concern from schema definition.

_Requirements: 3.8, 2.8, 4.1, 9.5_
