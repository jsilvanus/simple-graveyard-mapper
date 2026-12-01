import { mountEditor } from '../editor/editor.js';
import { t } from '../../shared/i18n/index.js';

/** Editor page: the map of one graveyard, working copy and publishing. */
export const editorPage = {
  id: 'map',
  route: 'map',
  title: t('navMap'),
  right: 'view',
  mount(container, ctx) {
    return mountEditor(container, ctx);
  },
};
