/** Adapter configuration form: column numbers, slot notation and header row. */
import { t } from '../../shared/i18n/index.js';
import { ApiError } from '../../shared/api.js';
import { gravesApi } from './api.js';
import { h } from './dom.js';

const ADAPTER = 'hauta-prime';

/**
 * @param {HTMLElement} container
 * @param {{ tenant: string, graveyard: string }} ctx
 */
export function mount(container, ctx) {
  const api = gravesApi(ctx);
  const message = h('p', { role: 'status' });
  const fields = {};
  const numberField = (key, label) => {
    fields[key] = h('input', {
      type: 'number',
      min: '1',
      max: '50',
      name: key,
      'aria-label': label,
    });
    return h('label', {}, [label, ' ', fields[key]]);
  };
  const slotMap = h('textarea', { name: 'slot_map', rows: '3' });
  const slotPattern = h('input', { name: 'slot_pattern', maxlength: '200' });
  const header = h('input', { type: 'checkbox', name: 'has_header' });

  container.replaceChildren(
    h('section', {}, [
      h('h2', {}, [t('graves.config')]),
      h(
        'form',
        {
          onsubmit: (e) => {
            e.preventDefault();
            save();
          },
        },
        [
          h('p', {}, [
            numberField('name', 'Nimi-sarake'),
            ' ',
            numberField('grave_code', 'Haudan koodi -sarake'),
          ]),
          h('p', {}, [
            numberField('legacy_grave', 'Vanha hauta -sarake'),
            ' ',
            numberField('removal', 'Poisto-sarake'),
          ]),
          h('p', {}, [
            numberField('birth_date', 'Syntymäaika -sarake'),
            ' ',
            numberField('death_date', 'Kuolinaika -sarake'),
          ]),
          h('p', {}, [h('label', {}, ['Paikan kirjain: säännöllinen lauseke ', slotPattern])]),
          h('p', {}, [h('label', {}, ['Kirjainten kartoitus (JSON, esim. {"A":"a"}) ', slotMap])]),
          h('p', {}, [h('label', {}, [header, ' Ensimmäinen rivi on otsikko'])]),
          h('button', { type: 'submit' }, [t('graves.configSave')]),
        ],
      ),
      message,
    ]),
  );

  /** Fills the form from the server's effective config. */
  async function load() {
    try {
      const { config } = await api.getConfig(ADAPTER);
      fields.name.value = config.columns.name ?? '';
      fields.grave_code.value = config.columns.grave_code ?? '';
      fields.legacy_grave.value = config.columns.legacy_grave ?? '';
      fields.removal.value = config.columns.removal ?? '';
      fields.birth_date.value = config.columns.birth_date ?? '';
      fields.death_date.value = config.columns.death_date ?? '';
      slotPattern.value = config.slot.pattern;
      slotMap.value = JSON.stringify(config.slot.map);
      header.checked = config.hasHeader;
    } catch (err) {
      message.textContent =
        err instanceof ApiError && err.status === 403 ? t('graves.forbidden') : t('graves.generic');
    }
  }

  async function save() {
    const col = (el) => (el.value === '' ? null : Number(el.value));
    let map;
    try {
      map = JSON.parse(slotMap.value || '{}');
    } catch {
      message.textContent = t('graves.generic');
      return;
    }
    const config = {
      columns: {
        name: col(fields.name),
        grave_code: col(fields.grave_code),
        legacy_grave: col(fields.legacy_grave),
        removal: col(fields.removal),
        birth_date: col(fields.birth_date),
        death_date: col(fields.death_date),
      },
      slot: { pattern: slotPattern.value, map },
      hasHeader: header.checked,
    };
    try {
      await api.saveConfig(ADAPTER, config);
      message.textContent = t('graves.configSaved');
    } catch (err) {
      message.textContent = err instanceof ApiError ? err.error : t('graves.generic');
    }
  }

  load();
}
