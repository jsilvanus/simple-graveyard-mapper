import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  parseHautaPrimeCode,
  parseHautaPrimeNameList,
  prefilterTwoFiles,
} from '../../../src/shared/import/hauta-prime-two-file.js';

describe('parseHautaPrimeCode', () => {
  it('parses Hauta-Prime comma codes with leading zeros and extra places', () => {
    assert.deepEqual(parseHautaPrimeCode('R,  2,   33,   21, 21'), {
      ok: true,
      code: '2.33.21',
      graveyardCode: 'R',
      matchKey: 'R:2.33.21',
    });
    assert.deepEqual(parseHautaPrimeCode('R,  1,   01,    2, 2'), {
      ok: true,
      code: '1.1.2',
      graveyardCode: 'R',
      matchKey: 'R:1.1.2',
    });
    assert.deepEqual(parseHautaPrimeCode('R,  1,   01,    6, 6, 7, 8'), {
      ok: true,
      code: '1.1.6',
      graveyardCode: 'R',
      matchKey: 'R:1.1.6',
    });
  });

  it('accepts canonical grave codes too', () => {
    assert.deepEqual(parseHautaPrimeCode('II.12.7.a'), {
      ok: true,
      code: 'II.12.7.a',
      graveyardCode: null,
      matchKey: 'II.12.7.a',
    });
  });
});

describe('parseHautaPrimeNameList', () => {
  it('splits space-separated Surname, GivenNames entries and optional trailing commas', () => {
    const parsed = parseHautaPrimeNameList(
      'Virtanen, Matti Juhani Korhonen, Anna-Liisa LAHTINEN, PEKKA TAPIO, MÄKINEN, EERO',
    );
    assert.deepEqual(parsed, [
      'Virtanen, Matti Juhani',
      'Korhonen, Anna-Liisa',
      'LAHTINEN, PEKKA TAPIO',
      'MÄKINEN, EERO',
    ]);
  });

  it('preserves surname particles such as von, af and de la', () => {
    const parsed = parseHautaPrimeNameList(
      'Virtanen, Matti von Wright, Ferdinand af Hällström, Gustaf',
    );
    assert.deepEqual(parsed, [
      'Virtanen, Matti',
      'von Wright, Ferdinand',
      'af Hällström, Gustaf',
    ]);
  });

  it('handles leading surname particles on the first entry', () => {
    assert.deepEqual(parseHautaPrimeNameList('De la Gardie, Jakob'), ['De la Gardie, Jakob']);
  });
});

describe('prefilterTwoFiles', () => {
  const gravesTsv = [
    'Lista\t\t',
    'Organisaatio\tHautausmaat\t',
    'Hautarivi\t- Mikä tahansa -\t',
    'Tulostusaika\t9.12.2026 14.42\t',
    'Tulostaja\tPitkälahti Riku\t',
    '\t\t',
    'Tunniste\tNykyiset vainajat\tHistoriavainajat',
    'R,  1,   01,    2, 2\tVirtanen, Matti Juhani\tLahtinen, Pekka von Wright, Ferdinand',
    'R,  2,   33,   21, 21\tKorhonen, Anna\t',
  ].join('\n');

  const deceasedTsv = [
    'Lista\t\t\t',
    'Organisaatio\tRiihimäen hautausmaa\t\t',
    'Tulostusaika\t9.12.2026 14.38\t\t',
    'Tulostaja\tPitkälahti Riku\t\t',
    '\t\t\t',
    'Nimi\tHenkilötunnus\tKuolinaika\tHauta',
    'VIRTANEN, MATTI JUHANI\t150645-123B\t10.05.2020\tR,  1,   01,    2, 2',
    'LAHTINEN, PEKKA\t010299+123A\t01.03.1970\tR,  1,   01,    2, 2',
    'von Wright, Ferdinand\t\t\tR,  1,   01,    2, 2',
    'Korhonen, Anna\t\t\tR,  2,   33,   21, 21',
  ].join('\n');

  it('strips historiavainajat, converts HETUs to birth dates, and handles missing dates', () => {
    const res = prefilterTwoFiles({ gravesText: gravesTsv, deceasedText: deceasedTsv });

    assert.equal(res.totalDeceased, 4);
    assert.equal(res.removedCount, 2);
    assert.equal(res.keptCount, 2);
    assert.equal(res.hetuConvertedCount, 1);
    assert.equal(res.hetuInvalidCount, 0);
    assert.equal(res.missingBirthCount, 1);
    assert.equal(res.missingDeathCount, 1);

    assert.deepEqual(
      res.strippedRows.map((r) => r.name),
      ['LAHTINEN, PEKKA', 'von Wright, Ferdinand'],
    );
    assert.deepEqual(res.keptRows, [
      {
        rowNumber: 7,
        name: 'VIRTANEN, MATTI JUHANI',
        grave_code: '1.1.2',
        birth_date: '1945-06-15',
        death_date: '2020-05-10',
      },
      {
        rowNumber: 10,
        name: 'Korhonen, Anna',
        grave_code: '2.33.21',
        birth_date: '',
        death_date: '',
      },
    ]);

    assert.equal(res.csv.includes('150645-123B'), false);
    assert.equal(res.csv.includes('010299+123A'), false);
    assert.equal(res.csv.includes('1945-06-15'), true);
    assert.equal(res.csv.includes('2020-05-10'), true);
  });

  it('works when hetu and deathDate columns are disabled (null)', () => {
    const minimalDeceased = [
      'Lista\t',
      'Organisaatio\tRiihimäen hautausmaa',
      'Tulostusaika\t9.12.2026 14.38',
      'Tulostaja\tPitkälahti Riku',
      '\t',
      'Nimi\tHauta',
      'Korhonen, Anna\tR,  2,   33,   21, 21',
    ].join('\n');

    const res = prefilterTwoFiles({
      gravesText: gravesTsv,
      deceasedText: minimalDeceased,
      options: {
        deceasedColumns: { name: 1, hetu: null, deathDate: null, grave: 2 },
      },
    });
    assert.equal(res.keptCount, 1);
    assert.equal(res.keptRows[0].grave_code, '2.33.21');
    assert.equal(res.keptRows[0].birth_date, '');
    assert.equal(res.keptRows[0].death_date, '');
  });
});
