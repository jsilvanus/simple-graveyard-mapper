import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  effectiveRights,
  expandRights,
  isPlatformAdmin,
  parseGraveyardGroupRights,
  parseGroupRights,
} from '../../../src/server/auth/rights.js';

describe('parseGroupRights', () => {
  const table = [
    {
      name: 'a single sigma group',
      groups: ['parish/example/sigma-map'],
      expected: { example: ['map'] },
    },
    {
      name: 'several rights for one tenant are merged',
      groups: ['parish/example/sigma-view', 'parish/example/sigma-graves'],
      expected: { example: ['view', 'graves'] },
    },
    {
      name: 'admin implies every right',
      groups: ['parish/example/sigma-admin'],
      expected: { example: ['view', 'map', 'import', 'graves', 'requests', 'admin'] },
    },
    {
      name: 'unknown rights are ignored',
      groups: ['parish/example/sigma-fly', 'parish/example/sigma-view'],
      expected: { example: ['view'] },
    },
    {
      name: 'groups without the prefix are ignored',
      groups: ['other/example/sigma-admin', 'sigma-admin'],
      expected: {},
    },
    {
      name: 'a group with no sigma- suffix is ignored',
      groups: ['parish/example/admin', 'parish/example/tunnus-view'],
      expected: {},
    },
    {
      name: 'nested paths are not tenant slugs',
      groups: ['parish/example/extra/sigma-view'],
      expected: {},
    },
    {
      name: 'invalid slugs are ignored',
      groups: ['parish/Example/sigma-view', 'parish/-x/sigma-view'],
      expected: {},
    },
    {
      name: 'several tenants stay separate',
      groups: ['parish/a/sigma-view', 'parish/b/sigma-map'],
      expected: { a: ['view'], b: ['map'] },
    },
    {
      name: 'a single string claim is accepted',
      groups: 'parish/a/sigma-import',
      expected: { a: ['import'] },
    },
    {
      name: 'a missing claim gives no rights',
      groups: undefined,
      expected: {},
    },
  ];

  for (const row of table) {
    it(row.name, () => {
      assert.deepEqual(parseGroupRights(row.groups, 'parish/'), row.expected);
    });
  }

  it('uses the configured prefix', () => {
    assert.deepEqual(parseGroupRights(['kirkko/a/sigma-map'], 'kirkko/'), { a: ['map'] });
  });

  it('ignores per-graveyard colon-scoped groups', () => {
    assert.deepEqual(parseGroupRights(['parish/riihimaki/sigma-vanha:view'], 'parish/'), {});
  });
});

describe('parseGraveyardGroupRights', () => {
  const table = [
    {
      name: 'a single per-graveyard view group',
      groups: ['parish/riihimaki/sigma-vanha:view'],
      expected: { riihimaki: { vanha: ['view'] } },
    },
    {
      name: 'several rights on one graveyard are merged',
      groups: ['parish/riihimaki/sigma-vanha:view', 'parish/riihimaki/sigma-vanha:map'],
      expected: { riihimaki: { vanha: ['view', 'map'] } },
    },
    {
      name: 'graveyard admin implies every right on that graveyard',
      groups: ['parish/riihimaki/sigma-vanha:admin'],
      expected: {
        riihimaki: { vanha: ['view', 'map', 'import', 'graves', 'requests', 'admin'] },
      },
    },
    {
      name: 'tenant-wide groups are ignored',
      groups: ['parish/riihimaki/sigma-map', 'parish/riihimaki/sigma-vanha:map'],
      expected: { riihimaki: { vanha: ['map'] } },
    },
    {
      name: 'invalid graveyard slugs or rights are ignored',
      groups: [
        'parish/riihimaki/sigma-:view',
        'parish/riihimaki/sigma-Bad:view',
        'parish/riihimaki/sigma-vanha:fly',
        'other/riihimaki/sigma-vanha:view',
      ],
      expected: {},
    },
  ];

  for (const row of table) {
    it(row.name, () => {
      assert.deepEqual(parseGraveyardGroupRights(row.groups, 'parish/'), row.expected);
    });
  }
});

describe('expandRights', () => {
  it('returns rights in a stable order without duplicates', () => {
    assert.deepEqual(expandRights(['requests', 'view', 'view']), ['view', 'requests']);
  });

  it('expands admin to every right', () => {
    assert.deepEqual(expandRights(['admin']), [
      'view',
      'map',
      'import',
      'graves',
      'requests',
      'admin',
    ]);
  });
});

describe('effectiveRights', () => {
  it('uses group rights only when there is no grant', () => {
    assert.deepEqual(effectiveRights({ groupRights: ['view'] }), ['view']);
  });

  it('uses the grant only when there are no group rights', () => {
    assert.deepEqual(effectiveRights({ grantRights: ['map'] }), ['map']);
  });

  it('merges group rights and grants additively', () => {
    assert.deepEqual(effectiveRights({ groupRights: ['view'], grantRights: ['graves'] }), [
      'view',
      'graves',
    ]);
  });

  it('merges tenant group rights, per-graveyard group rights, and grants additively', () => {
    assert.deepEqual(
      effectiveRights({
        groupRights: ['view'],
        graveyardGroupRights: ['map'],
        grantRights: ['graves'],
      }),
      ['view', 'map', 'graves'],
    );
  });

  it('a grant of admin gives every right on that graveyard', () => {
    assert.deepEqual(effectiveRights({ grantRights: ['admin'] }).length, 6);
  });

  it('no rights at all gives an empty list', () => {
    assert.deepEqual(effectiveRights({}), []);
  });
});

describe('isPlatformAdmin', () => {
  it('is true only for the configured platform group', () => {
    assert.equal(isPlatformAdmin(['sigma-platform'], 'sigma-platform'), true);
    assert.equal(isPlatformAdmin(['parish/a/sigma-admin'], 'sigma-platform'), false);
  });

  it('is false when no platform group is configured', () => {
    assert.equal(isPlatformAdmin(['anything'], undefined), false);
  });
});
