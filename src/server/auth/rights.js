/**
 * Rights model (docs/implementation-plan.md, section 2, "Rights model").
 *
 * Group format: `<prefix><tenant-slug>/sigma-<right>`, for example
 * `parish/example/sigma-map`. Groups grant a right on every graveyard of the
 * tenant. Grants in graveyard_grants add rights for one graveyard. Rights are
 * additive, and `admin` implies every other right.
 */

export const RIGHTS = Object.freeze(['view', 'map', 'import', 'graves', 'requests', 'admin']);

const GROUP_SUFFIX_PREFIX = 'sigma-';
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Expands a set of rights: `admin` implies all rights.
 *
 * @param {Iterable<string>} rights
 * @returns {string[]} sorted in RIGHTS order, no duplicates
 */
export function expandRights(rights) {
  const set = new Set(rights);
  if (set.has('admin')) return [...RIGHTS];
  return RIGHTS.filter((right) => set.has(right));
}

/**
 * @param {unknown} groups the groups claim: an array, a single string, or anything else
 * @returns {string[]}
 */
export function normalizeGroups(groups) {
  if (typeof groups === 'string') return [groups];
  if (Array.isArray(groups)) return groups.filter((group) => typeof group === 'string');
  return [];
}

/**
 * Parses group names into rights per tenant slug. Unknown groups are ignored.
 *
 * @param {unknown} groups
 * @param {string} [prefix] OIDC_GROUP_PREFIX
 * @returns {Record<string, string[]>} tenant slug -> expanded rights
 */
export function parseGroupRights(groups, prefix = 'parish/') {
  /** @type {Map<string, Set<string>>} */
  const bySlug = new Map();
  for (const group of normalizeGroups(groups)) {
    if (!group.startsWith(prefix)) continue;
    const rest = group.slice(prefix.length);
    const cut = rest.lastIndexOf('/');
    if (cut <= 0) continue;
    const slug = rest.slice(0, cut);
    const suffix = rest.slice(cut + 1);
    if (!SLUG_PATTERN.test(slug) || !suffix.startsWith(GROUP_SUFFIX_PREFIX)) continue;
    const right = suffix.slice(GROUP_SUFFIX_PREFIX.length);
    if (!RIGHTS.includes(right)) continue;
    if (!bySlug.has(slug)) bySlug.set(slug, new Set());
    bySlug.get(slug).add(right);
  }
  /** @type {Record<string, string[]>} */
  const result = {};
  for (const [slug, rights] of [...bySlug.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    result[slug] = expandRights(rights);
  }
  return result;
}

/**
 * @param {unknown} groups
 * @param {string | undefined} platformAdminGroup OIDC_PLATFORM_ADMIN_GROUP
 * @returns {boolean}
 */
export function isPlatformAdmin(groups, platformAdminGroup) {
  if (!platformAdminGroup) return false;
  return normalizeGroups(groups).includes(platformAdminGroup);
}

/**
 * Effective rights on one graveyard: group rights of its tenant plus the
 * grant for that graveyard, merged additively.
 *
 * @param {{ groupRights?: string[], grantRights?: string[] }} input
 * @returns {string[]}
 */
export function effectiveRights({ groupRights = [], grantRights = [] }) {
  return expandRights([...groupRights, ...grantRights]);
}
