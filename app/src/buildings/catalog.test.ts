import { describe, it, expect } from 'vitest';
import {
  parseCsv,
  parseBuildings,
  createBuildingCatalog,
  BuildingCsvError,
} from './catalog.js';

describe('parseCsv', () => {
  it('parses simple rows', () => {
    expect(parseCsv('a,b,c\n1,2,3\n')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
  });

  it('handles quoted fields containing commas', () => {
    expect(parseCsv('a,b\n"1,2",3\n')).toEqual([
      ['a', 'b'],
      ['1,2', '3'],
    ]);
  });

  it('handles embedded newlines inside quotes', () => {
    expect(parseCsv('a,b\n"line1\nline2",x\n')).toEqual([
      ['a', 'b'],
      ['line1\nline2', 'x'],
    ]);
  });

  it('handles escaped double quotes', () => {
    expect(parseCsv('a\n"he said ""hi"""\n')).toEqual([['a'], ['he said "hi"']]);
  });

  it('handles CRLF line endings and a trailing newline', () => {
    expect(parseCsv('a,b\r\n1,2\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('strips a leading BOM', () => {
    expect(parseCsv('\uFEFFa,b\n1,2\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });
});

const HEADER = 'Property,Description,Address 1,City,State,Zip Code,Abbreviation';

describe('parseBuildings', () => {
  it('parses a well-formed catalog', () => {
    const csv = `${HEADER}\n816,ALBERT B. ALKEK LIBRARY,701 N GUADALUPE ST,SAN MARCOS,TX,78666,ALK\n`;
    const list = parseBuildings(csv);
    expect(list).toEqual([
      {
        code: '816',
        description: 'ALBERT B. ALKEK LIBRARY',
        address1: '701 N GUADALUPE ST',
        city: 'SAN MARCOS',
        state: 'TX',
        zip: '78666',
        abbreviation: 'ALK',
      },
    ]);
  });

  it('keeps buildings with a blank abbreviation', () => {
    const csv = `${HEADER}\n585,SEWELL PARK,700 AQUARENA SPRINGS DR,SAN MARCOS,TX,78666,\n`;
    const list = parseBuildings(csv);
    expect(list).toHaveLength(1);
    expect(list[0].abbreviation).toBe('');
    expect(list[0].description).toBe('SEWELL PARK');
  });

  it('skips rows without a Property code', () => {
    const csv = `${HEADER}\n,NO CODE,ADDR,CITY,TX,78666,XX\n816,ALKEK,701 N GUADALUPE ST,SAN MARCOS,TX,78666,ALK\n`;
    const list = parseBuildings(csv);
    expect(list.map((b) => b.code)).toEqual(['816']);
  });

  it('parses a quoted address containing a comma', () => {
    const csv = `${HEADER}\n931,TEXAS JUSTICE COURT TRAINING CENTER,"1701 DIRECTOR'S BLVD, SUITE 530",AUSTIN,TX,78701,TJCT\n`;
    const list = parseBuildings(csv);
    expect(list[0].address1).toBe("1701 DIRECTOR'S BLVD, SUITE 530");
    expect(list[0].city).toBe('AUSTIN');
  });

  it('throws on a header mismatch', () => {
    expect(() => parseBuildings('Foo,Bar\n1,2\n')).toThrow(BuildingCsvError);
  });

  it('throws on empty input', () => {
    expect(() => parseBuildings('')).toThrow(BuildingCsvError);
  });
});

describe('createBuildingCatalog', () => {
  const catalog = createBuildingCatalog([
    {
      code: '816',
      description: 'ALKEK',
      address1: 'A',
      city: 'SAN MARCOS',
      state: 'TX',
      zip: '78666',
      abbreviation: 'ALK',
    },
    {
      code: '507',
      description: 'COMAL',
      address1: 'B',
      city: 'SAN MARCOS',
      state: 'TX',
      zip: '78666',
      abbreviation: 'CMAL',
    },
  ]);

  it('looks up by code', () => {
    expect(catalog.get('816')?.description).toBe('ALKEK');
    expect(catalog.get('507')?.abbreviation).toBe('CMAL');
    expect(catalog.get('999')).toBeUndefined();
  });

  it('reports has() and size', () => {
    expect(catalog.has('816')).toBe(true);
    expect(catalog.has('nope')).toBe(false);
    expect(catalog.size).toBe(2);
  });

  it('preserves list order', () => {
    expect(catalog.list().map((b) => b.code)).toEqual(['816', '507']);
  });
});
