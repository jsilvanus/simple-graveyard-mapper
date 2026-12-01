import { ownerPool } from './db.js';

/**
 * Inserts an active grave into the seeded example/main graveyard. Dates are
 * optional ISO dates; the row goes in through the owner role.
 *
 * @param {{ code: string, name: string, birth?: string | null, death?: string | null }} grave
 */
export async function addGrave({ code, name, birth = null, death = null }) {
  const [section, line, place, slot] = code.split('.');
  await ownerPool().query(
    `INSERT INTO graves (tenant_id, graveyard_id, grave_code, section, line, place, slot, name,
                         status, birth_date, death_date)
     SELECT t.id, g.id, $1, $2, $3, $4, $5, $6, 'active', $7, $8
       FROM tenants t JOIN graveyards g ON g.tenant_id = t.id
      WHERE t.slug = 'example' AND g.slug = 'main'`,
    [code, section, Number(line), Number(place), slot ?? null, name, birth, death],
  );
}
