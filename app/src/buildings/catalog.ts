/**
 * CSV-driven building catalog (Task 3.x — building list feature).
 *
 * The list of selectable buildings is controlled entirely by a CSV committed
 * to the repo at `app/public/data/buildings.csv`. This module parses that CSV
 * into an in-memory {@link BuildingCatalog} that the app loads once at startup
 * and uses to:
 *   - serve the catalog to the browser (GET /api/buildings) so the pre-test
 *     form can render a Building dropdown showing each building's friendly
 *     Description; and
 *   - resolve a submitted building `code` server-side into its full detail
 *     record, which is denormalized onto each persisted Test_Result.
 *
 * Editing the CSV (and restarting) changes the catalog — no code change needed.
 *
 * The parser is a small RFC 4180-style reader: it supports quoted fields that
 * contain commas, embedded newlines, and escaped double quotes (`""`), because
 * the source CSV has such rows (e.g. addresses like `"1701 DIRECTOR'S BLVD,
 * SUITE 530"` and multi-line descriptions). It is intentionally dependency-free
 * to match the no-bundler, minimal-deps style of this project.
 *
 * Column order in the CSV header is:
 *   Property, Description, Address 1, City, State, Zip Code, Abbreviation
 */
import { readFileSync } from 'node:fs';
import type { Building } from '../types.js';

/** Expected CSV header columns, in order. */
const EXPECTED_HEADER = [
  'Property',
  'Description',
  'Address 1',
  'City',
  'State',
  'Zip Code',
  'Abbreviation',
] as const;

/**
 * Parse CSV text into rows of string cells (RFC 4180 subset).
 *
 * Handles:
 *  - quoted fields wrapping commas and CR/LF newlines;
 *  - escaped quotes inside a quoted field (`""` -> `"`);
 *  - CRLF or LF line endings;
 *  - a trailing newline (no spurious empty final row).
 *
 * Pure and total: never throws on well-formed-ish input; a stray quote is
 * treated leniently (kept as content) rather than aborting the whole parse.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const n = text.length;

  // Strip a leading UTF-8 BOM if present.
  if (n > 0 && text.charCodeAt(0) === 0xfeff) {
    i = 1;
  }

  const pushField = () => {
    row.push(field);
    field = '';
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };

  while (i < n) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      pushField();
      i += 1;
      continue;
    }
    if (ch === '\r') {
      // Handle CRLF and lone CR.
      pushRow();
      if (text[i + 1] === '\n') i += 2;
      else i += 1;
      continue;
    }
    if (ch === '\n') {
      pushRow();
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }

  // Flush any trailing field/row that was not terminated by a newline.
  if (field !== '' || row.length > 0) {
    pushRow();
  }

  return rows;
}

/** Thrown when the CSV header does not match the expected columns. */
export class BuildingCsvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BuildingCsvError';
  }
}

/**
 * Parse the buildings CSV text into an ordered list of {@link Building}.
 *
 * The header row is validated against {@link EXPECTED_HEADER}. Rows without a
 * non-empty Property code are skipped (a code is required to identify the
 * building). Buildings with an empty Abbreviation are KEPT (abbreviation stored
 * as an empty string) per product decision. Cells are trimmed. Duplicate codes:
 * the first occurrence wins for lookups, but all rows are retained in the list
 * order for display.
 */
export function parseBuildings(csvText: string): Building[] {
  const rows = parseCsv(csvText).filter(
    // Drop fully empty rows (e.g. a blank line).
    (r) => r.some((cell) => cell.trim() !== ''),
  );
  if (rows.length === 0) {
    throw new BuildingCsvError('buildings CSV is empty');
  }

  const header = (rows[0] ?? []).map((h) => h.trim());
  const headerOk =
    header.length >= EXPECTED_HEADER.length &&
    EXPECTED_HEADER.every((col, idx) => header[idx] === col);
  if (!headerOk) {
    throw new BuildingCsvError(
      `buildings CSV header mismatch; expected [${EXPECTED_HEADER.join(', ')}] but got [${header.join(', ')}]`,
    );
  }

  const buildings: Building[] = [];
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r] ?? [];
    const code = (cells[0] ?? '').trim();
    if (code === '') continue; // A Property code is required.
    buildings.push({
      code,
      description: (cells[1] ?? '').trim(),
      address1: (cells[2] ?? '').trim(),
      city: (cells[3] ?? '').trim(),
      state: (cells[4] ?? '').trim(),
      zip: (cells[5] ?? '').trim(),
      abbreviation: (cells[6] ?? '').trim(),
    });
  }
  return buildings;
}

/**
 * An immutable, ordered catalog of buildings with O(1) lookup by code.
 */
export interface BuildingCatalog {
  /** All buildings in CSV order (for rendering the dropdown). */
  list(): readonly Building[];
  /** Resolve a building by its `code`, or `undefined` when not present. */
  get(code: string): Building | undefined;
  /** Whether a building with this `code` exists. */
  has(code: string): boolean;
  /** Number of buildings in the catalog. */
  readonly size: number;
}

/** Build a {@link BuildingCatalog} from a parsed list of buildings. */
export function createBuildingCatalog(buildings: readonly Building[]): BuildingCatalog {
  const byCode = new Map<string, Building>();
  for (const b of buildings) {
    if (!byCode.has(b.code)) byCode.set(b.code, b);
  }
  const frozen = Object.freeze(buildings.slice());
  return {
    list: () => frozen,
    get: (code: string) => byCode.get(code),
    has: (code: string) => byCode.has(code),
    size: frozen.length,
  };
}

/**
 * Load and parse the buildings CSV from disk into a {@link BuildingCatalog}.
 *
 * Called once at startup. Throws {@link BuildingCsvError} on a malformed
 * header/empty file so a misconfigured deploy fails fast rather than serving an
 * empty Building dropdown.
 *
 * @param csvPath Absolute path to the buildings CSV.
 */
export function loadBuildingCatalog(csvPath: string): BuildingCatalog {
  const text = readFileSync(csvPath, 'utf8');
  return createBuildingCatalog(parseBuildings(text));
}
