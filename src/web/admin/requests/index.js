import { t } from '../../shared/i18n/index.js';
import { mount } from './requests.js';

/** Staff inbox page (P10). Needs the `requests` right on the graveyard. */
export const requestsPage = {
  id: 'requests',
  route: 'requests',
  title: t('requests.adminNav'),
  right: 'requests',
  mount,
};
