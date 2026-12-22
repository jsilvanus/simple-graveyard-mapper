/**
 * "Tekoälykartoitus": the parish's switch for the AI grave-mapping tool, and what the
 * tool does with the map images. The tool itself (choosing an area, running it)
 * is on the map page; this page only turns it on or off.
 */
import { t } from '../../shared/i18n/index.js';
import { ApiError, requestJson } from '../../shared/api.js';
import { clear, h } from '../graves/dom.js';

/**
 * @param {HTMLElement} container
 * @param {{ tenant: string }} ctx
 */
export function mount(container, ctx) {
  const tenantPath = `../api/admin/t/${encodeURIComponent(ctx.tenant)}`;
  const message = h('p', { role: 'status' });
  const enabled = /** @type {HTMLInputElement} */ (
    h('input', { type: 'checkbox', name: 'ai_mapping_enabled' })
  );
  const serviceHost = h('p', { class: 'ai-mapping-service' });
  const saveButton = h('button', { type: 'submit' }, [t('aiMapping.admin.save')]);

  const form = h(
    'form',
    {
      class: 'ai-mapping-form',
      onsubmit: (event) => {
        event.preventDefault();
        save();
      },
    },
    [
      h('label', { class: 'ai-mapping-field' }, [enabled, ' ', t('aiMapping.admin.enabled')]),
      h('p', {}, [saveButton]),
    ],
  );

  container.replaceChildren(
    h('section', { class: 'ai-mapping-settings' }, [
      h('h2', {}, [t('aiMapping.admin.title')]),
      h('div', { class: 'ai-mapping-text' }, [
        h('p', {}, [t('aiMapping.admin.hint')]),
        h('ul', {}, [
          h('li', {}, [t('aiMapping.admin.sendsImages')]),
          h('li', {}, [t('aiMapping.admin.retention')]),
          h('li', {}, [t('aiMapping.admin.noRecords')]),
          h('li', {}, [t('aiMapping.admin.checkMap')]),
          h('li', {}, [t('aiMapping.admin.agentTerms')]),
          h('li', {}, [t('aiMapping.admin.costs')]),
        ]),
      ]),
      serviceHost,
      form,
      message,
    ]),
  );

  load();

  async function load() {
    try {
      const { settings, ai_mapping: info } = await requestJson(`${tenantPath}/settings`);
      enabled.checked = settings.ai_mapping_enabled === true;
      // The switch works without the server's key: Claude Code runs need none.
      enabled.disabled = false;
      saveButton.disabled = false;
      clear(serviceHost);
      if (info?.available) {
        serviceHost.append(
          t('aiMapping.admin.limits', { maxRun: info.max_run_usd, monthly: info.monthly_usd }),
        );
      } else {
        serviceHost.append(t('aiMapping.admin.notSetUp'));
      }
    } catch {
      message.textContent = t('aiMapping.admin.failed');
    }
  }

  async function save() {
    message.textContent = '';
    try {
      await requestJson(`${tenantPath}/settings`, {
        method: 'PATCH',
        body: { ai_mapping_enabled: enabled.checked },
      });
      message.textContent = t('aiMapping.admin.saved');
    } catch (err) {
      message.textContent =
        err instanceof ApiError && err.status === 400 ? err.message : t('aiMapping.admin.failed');
    }
  }
}

/** @type {import('../pages.js').PageDef} */
export const aiMappingPage = {
  id: 'aiMapping',
  route: 'ai-mapping',
  title: t('aiMapping.admin.title'),
  right: 'admin',
  mount,
};
