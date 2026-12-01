import { mount as mountImport } from '../graves/import.js';
import { mount as mountGraves } from '../graves/graves.js';
import { mount as mountDenied } from '../graves/denied.js';
import { mount as mountConfig } from '../graves/config.js';
import { t } from '../../shared/i18n/index.js';

/**
 * Grave pages (P8). Each is a page definition for the registry in pages.js.
 * @type {import('../pages.js').PageDef[]}
 */
export const gravePages = [
  {
    id: 'import',
    route: 'import',
    title: t('graves.navImport'),
    right: 'import',
    mount: mountImport,
  },
  {
    id: 'graves',
    route: 'graves',
    title: t('graves.navGraves'),
    right: 'view',
    mount: mountGraves,
  },
  {
    id: 'denied',
    route: 'denied',
    title: t('graves.navDenied'),
    right: 'graves',
    mount: mountDenied,
  },
  {
    id: 'import-config',
    route: 'import-config',
    title: t('graves.navConfig'),
    right: 'admin',
    mount: mountConfig,
  },
];
