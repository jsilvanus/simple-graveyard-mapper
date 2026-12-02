import { t } from '../../shared/i18n/index.js';

export const rightsPage = {
  id: 'rights',
  route: 'rights',
  get title() {
    return t('nav.rights');
  },
  right: 'admin',
};
