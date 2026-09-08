// One-off data export/summary script.
// Reads DB_* connection settings from the repo-root .env and pulls test_results.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import pg from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
const envPath = resolve(__dirname, '../../.env');

// Minimal .env parser that supports single/double-quoted multi-line values.
function parseEnv(text) {
  const env = {};
  let i = 0;
  const lines = text.split(/\r?\n/);
  while (i < lines.length) {
    let line = lines[i];
    i++;
    if (!line || /^\s*#/.test(line)) continue;
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    const key = m[1];
    let rest = m[2];
    if (rest.startsWith('"') || rest.startsWith("'")) {
      const q = rest[0];
      let val = rest.slice(1);
      if (val.endsWith(q) && val.length > 0 && !val.endsWith('\\' + q)) {
        val = val.slice(0, -1);
      } else {
        // multi-line quoted value
        while (i < lines.length) {
          const next = lines[i];
          i++;
          if (next.endsWith(q)) {
            val += '\n' + next.slice(0, -1);
            break;
          }
          val += '\n' + next;
        }
      }
      env[key] = val;
    } else {
      env[key] = rest.trim();
    }
  }
  return env;
}

const env = parseEnv(readFileSync(envPath, 'utf8'));

const ssl = { require: true, rejectUnauthorized: true };
if (env.DB_SSL_CA) ssl.ca = env.DB_SSL_CA;
if ((env.DB_SSL_REJECT_UNAUTHORIZED ?? '').toLowerCase() === 'false') {
  ssl.rejectUnauthorized = false;
}

const pool = new pg.Pool({
  host: env.DB_HOSTNAME,
  port: Number(env.DB_PORT),
  database: env.DB_NAME,
  user: env.DB_USERNAME,
  password: env.DB_PASSWORD,
  ssl,
  connectionTimeoutMillis: 30_000,
});

function toCsvValue(v) {
  if (v === null || v === undefined) return '';
  const s = v instanceof Date ? v.toISOString() : String(v);
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

try {
  // Inventory: list all tables in public schema.
  const tables = await pool.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' ORDER BY table_name`,
  );
  console.log('TABLES:', tables.rows.map((r) => r.table_name).join(', ') || '(none)');

  const count = await pool.query('SELECT COUNT(*)::int AS n FROM test_results');
  const total = count.rows[0].n;
  console.log('ROW_COUNT:', total);

  const res = await pool.query('SELECT * FROM test_results ORDER BY id');
  const cols = res.fields.map((f) => f.name);

  const outDir = resolve(__dirname, '../../data-export');
  mkdirSync(outDir, { recursive: true });
  const outFile = resolve(outDir, 'test_results.csv');

  const header = cols.map(toCsvValue).join(',');
  const body = res.rows
    .map((row) => cols.map((c) => toCsvValue(row[c])).join(','))
    .join('\n');
  writeFileSync(outFile, header + '\n' + body + '\n', 'utf8');
  console.log('WROTE:', outFile, '(' + res.rows.length + ' rows)');

  // JSON copy too, for convenience.
  const jsonFile = resolve(outDir, 'test_results.json');
  writeFileSync(jsonFile, JSON.stringify(res.rows, null, 2), 'utf8');
  console.log('WROTE:', jsonFile);

  // Emit a compact summary for analysis.
  const summary = {};
  summary.columns = res.fields.map((f) => f.name);
  summary.rowCount = total;
  console.log('SUMMARY_JSON_START');
  console.log(JSON.stringify(summary));
  console.log('SUMMARY_JSON_END');
} catch (err) {
  console.error('ERROR:', err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
