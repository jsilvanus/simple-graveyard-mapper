import { api, ApiError, mapPath } from '../api.js';
import { t } from '../../shared/i18n/index.js';
import { createCanvas, parseForCanvas } from '../editor/canvas.js';
import { serialize, parse } from '../../../shared/svg/index.js';

/**
 * Versions page: list, read-only view, diff (two versions, or a version against
 * the working copy) and rollback. Rollback writes the chosen version into the
 * working copy; it does not publish.
 *
 * @type {import('../pages.js').PageDef}
 */
export const versionsPage = {
  id: 'versions',
  route: 'versions',
  title: t('navVersions'),
  right: 'view',
  mount(container, ctx) {
    const base = mapPath(ctx.tenant, ctx.graveyard);
    const canWrite = ctx.rights.includes('map') || ctx.rights.includes('admin');
    const list = document.createElement('ul');
    list.className = 'versions';
    const msg = document.createElement('p');
    msg.setAttribute('role', 'status');
    const viewer = document.createElement('div');
    viewer.className = 'stage version-view';
    const diffBox = document.createElement('div');
    diffBox.className = 'diff';
    const page = document.createElement('section');
    page.className = 'versions-page';
    const h = document.createElement('h2');
    h.textContent = t('versionsTitle');
    page.append(h, msg, list, viewer, diffBox);
    container.append(page);

    const canvas = createCanvas(viewer);

    const fail = (err) => {
      msg.textContent = err instanceof ApiError ? err.message : t('error');
    };

    async function loadList() {
      const { versions } = await api(`${base}map/versions`, { signal: ctx.signal });
      list.replaceChildren();
      if (versions.length === 0) {
        msg.textContent = t('empty');
        return;
      }
      for (const v of versions) {
        const row = document.createElement('li');
        const label = document.createElement('span');
        label.textContent = `${t('versionNo')} ${v.version_no} · ${v.note || '—'} · ${new Date(v.created_at).toLocaleString('fi-FI')}`;
        const open = button(t('openReadOnly'), () => showVersion(v.version_no));
        const cmp = button(t('compare'), () => compare(v.version_no));
        row.append(label, open, cmp);
        if (canWrite) row.append(button(t('rollback'), () => rollback(v.version_no)));
        list.append(row);
      }
    }

    async function showVersion(no) {
      try {
        const { version } = await api(`${base}map/versions/${no}`, { signal: ctx.signal });
        drawDoc(version.svg);
        msg.textContent = `${t('readOnly')}: ${t('versionNo')} ${no}`;
        diffBox.replaceChildren();
      } catch (err) {
        fail(err);
      }
    }

    async function compare(no) {
      try {
        const data = await api(`${base}map/diff?from=${no}&to=working`, { signal: ctx.signal });
        const d = data.diff;
        diffBox.replaceChildren(
          heading(`${t('versionDiff')}: ${t('versionNo')} ${no} → ${t('compareWorking')}`),
          diffList(t('diffAdded'), d.added),
          diffList(t('diffRemoved'), d.removed),
          diffList(t('diffChanged'), d.changed),
        );
        msg.textContent = '';
      } catch (err) {
        fail(err);
      }
    }

    async function rollback(no) {
      if (!confirm(t('rollbackConfirm'))) return;
      try {
        await api(`${base}map/rollback`, {
          method: 'POST',
          body: { version_no: no },
          signal: ctx.signal,
        });
        msg.textContent = t('rollbackDone');
      } catch (err) {
        fail(err);
      }
    }

    function drawDoc(svgText) {
      const parsed = parse(svgText);
      canvas.layers.replaceChildren();
      const node = parseForCanvas(serialize(parsed));
      for (const layer of node.childNodes) {
        if (
          layer.nodeType === 1 &&
          layer.getAttribute('data-layer') &&
          layer.getAttribute('data-layer') !== 'background'
        ) {
          const g = document.importNode(layer, true);
          canvas.layers.append(g);
        }
      }
      const vb = (parsed.documentElement.getAttribute('viewBox') ?? '0 0 1000 1000')
        .split(/\s+/)
        .map(Number);
      canvas.fit({ minX: vb[0], minY: vb[1], maxX: vb[0] + vb[2], maxY: vb[1] + vb[3] });
    }

    loadList().catch(fail);

    return () => {
      canvas.destroy();
      page.remove();
    };
  },
};

function button(text, onclick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.addEventListener('click', onclick);
  return b;
}

function heading(text) {
  const h = document.createElement('h3');
  h.textContent = text;
  return h;
}

function diffList(title, items) {
  const wrap = document.createElement('div');
  wrap.append(heading(`${title} (${items.length})`));
  const ul = document.createElement('ul');
  for (const item of items) {
    const li = document.createElement('li');
    li.textContent = item.id ?? JSON.stringify(item);
    ul.append(li);
  }
  wrap.append(ul);
  return wrap;
}
