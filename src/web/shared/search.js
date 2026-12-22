// Public name search: a form (name, optional birth and death), the result list
// and the locate card. Used on the public page, the standalone /s/ page and in
// the embed. It reports a located grave through onLocate and a cleared search
// through onClear; the map decides how to show it (mapView.highlightGrave).
import { requestJson } from './api.js';
import { t } from './i18n/index.js';
import { openRequestDialog } from './requests.js';
import { renderTdmNotice } from './tdmNotice.js';

/** Shortest name the server accepts. */
const NAME_MIN = 3;

/**
 * The lines of the locate card for a locate result, or for a code that is not
 * on the map (null). Pure, so the choice of text can be tested directly.
 *
 * @param {{ place: number, slot: string | null, point_kind: string, burials_at_place: number } | null} locate
 * @returns {string[]}
 */
export function cardLines(locate) {
  if (!locate) return [t('search.cardNotOnMap')];
  const lines = [t('search.cardPlace', { place: `${locate.place}${locate.slot ?? ''}` })];
  if (locate.point_kind === 'estimated') lines.push(t('search.cardEstimated'));
  if (locate.burials_at_place > 1) {
    lines.push(t('search.cardBurials', { n: locate.burials_at_place }));
  }
  return lines;
}

/**
 * @param {Document} doc
 * @param {string} tag
 * @param {Record<string, string | boolean>} [attrs] boolean true sets the attribute with no value
 * @param {Array<Node | string>} [children]
 */
function make(doc, tag, attrs = {}, children = []) {
  const node = doc.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === true) node.setAttribute(name, '');
    else if (value !== false) node.setAttribute(name, value);
  }
  node.append(...children);
  return node;
}

/**
 * Mounts the search UI into `container`.
 *
 * @param {Element} container
 * @param {{ apiBase: string, tenant: string, graveyard: string,
 *   onLocate?: (locate: object, mode: 'instant' | 'stepped') => ({ done: boolean } | void),
 *   onNextStep?: () => ({ done: boolean }), onClear?: () => void,
 *   getLocation?: () => ({ x: number, y: number } | null) }} options
 * @returns {{ destroy: () => void }}
 */
export function mountSearch(container, options) {
  const doc = container.ownerDocument;
  const base = `${options.apiBase}/${encodeURIComponent(options.tenant)}/${encodeURIComponent(options.graveyard)}`;
  let cursor = null;
  let shown = 0;
  let seq = 0;

  const nameInput = make(doc, 'input', {
    id: 'sm-search-name',
    type: 'search',
    name: 'name',
    required: true,
    minlength: String(NAME_MIN),
    autocomplete: 'off',
  });
  const birthInput = make(doc, 'input', {
    id: 'sm-search-birth',
    type: 'text',
    name: 'birth',
    inputmode: 'numeric',
    placeholder: t('search.dateHint'),
    autocomplete: 'off',
  });
  const deathInput = make(doc, 'input', {
    id: 'sm-search-death',
    type: 'text',
    name: 'death',
    inputmode: 'numeric',
    placeholder: t('search.dateHint'),
    autocomplete: 'off',
  });
  const submit = make(doc, 'button', { type: 'submit' }, [t('search.submit')]);
  const clear = make(doc, 'button', { type: 'button' }, [t('search.clear')]);
  const form = make(doc, 'form', { role: 'search', 'aria-label': t('search.title') }, [
    make(doc, 'label', {}, [t('search.name'), nameInput]),
    make(doc, 'label', {}, [t('search.birth'), birthInput]),
    make(doc, 'label', {}, [t('search.death'), deathInput]),
    make(doc, 'div', { class: 'sm-search-actions' }, [submit, clear]),
  ]);

  const count = make(doc, 'p', { class: 'sm-search-count', role: 'status', 'aria-live': 'polite' });
  const list = make(doc, 'ol', { class: 'sm-search-results' });
  const more = make(doc, 'button', { type: 'button', hidden: true }, [t('search.more')]);

  const cardList = make(doc, 'ul', { class: 'sm-card-lines' });
  const reportButton = make(
    doc,
    'button',
    { type: 'button', hidden: true, 'data-action': 'report-error' },
    [t('search.reportError')],
  );
  const hideButton = make(
    doc,
    'button',
    { type: 'button', hidden: true, 'data-action': 'request-hide' },
    [t('search.requestHide')],
  );
  const cardNotice = make(doc, 'div', { class: 'sm-card-notice' });
  // How a located grave is shown: at once, or step by step (the visitor presses Next).
  const modeSelect = make(doc, 'select', { id: 'sm-present-mode' }, [
    make(doc, 'option', { value: 'instant' }, [t('search.modeInstant')]),
    make(doc, 'option', { value: 'stepped' }, [t('search.modeStepped')]),
  ]);
  const nextButton = make(doc, 'button', { type: 'button', hidden: true, class: 'sm-step-next' }, [
    t('search.nextStep'),
  ]);
  const modeRow = make(doc, 'div', { class: 'sm-card-mode' }, [
    make(doc, 'label', {}, [t('search.modeLabel'), modeSelect]),
    nextButton,
  ]);
  const card = make(doc, 'section', { class: 'sm-card', 'aria-live': 'polite', hidden: true }, [
    modeRow,
    cardList,
    make(doc, 'div', { class: 'sm-card-actions' }, [reportButton, hideButton]),
    cardNotice,
  ]);
  // The TDM notice (P12): under the results and in the locate card. Set from the server's notice.
  const noticeHost = make(doc, 'div', { class: 'sm-search-notice' });
  /** @type {object | null} */
  let lastNotice = null;
  // Not tied to a grave: reports something wrong on the map itself.
  const generalReport = make(
    doc,
    'button',
    { type: 'button', class: 'sm-report-general', 'data-action': 'report-error-general' },
    [t('requests.reportGeneral')],
  );

  container.replaceChildren(
    make(doc, 'div', { class: 'sm-search' }, [
      form,
      count,
      list,
      more,
      card,
      generalReport,
      noticeHost,
    ]),
  );

  /** The grave code of the card on screen, for the request buttons. */
  let cardCode = null;
  /** The last located grave, so a change of mode can show it again. */
  let lastLocate = null;
  const requestBase = () => base;
  reportButton.addEventListener('click', () =>
    openRequestDialog(doc, { kind: 'error', base: requestBase(), graveCode: cardCode }),
  );
  hideButton.addEventListener('click', () =>
    openRequestDialog(doc, { kind: 'hide', base: requestBase(), graveCode: cardCode }),
  );
  generalReport.addEventListener('click', () =>
    openRequestDialog(doc, {
      kind: 'error',
      base: requestBase(),
      graveCode: null,
      location: options.getLocation?.() ?? null,
    }),
  );

  /** @param {string} text */
  const setCount = (text) => {
    count.textContent = text;
  };

  /** @param {Array<{ name: string, birth: string | null, death: string | null, grave_code: string }>} results */
  const appendResults = (results) => {
    for (const item of results) {
      const years = `${item.birth ?? '?'} – ${item.death ?? '?'}`;
      const button = make(doc, 'button', { type: 'button', 'data-code': item.grave_code }, [
        make(doc, 'span', { class: 'sm-search-name' }, [item.name]),
        make(doc, 'span', { class: 'sm-search-years' }, [` ${years}`]),
      ]);
      button.addEventListener('click', () => locate(item.grave_code));
      list.append(make(doc, 'li', {}, [button]));
    }
  };

  /** @param {boolean} append */
  const search = async (append) => {
    const name = nameInput.value.trim();
    if ([...name].length < NAME_MIN) {
      setCount(t('search.tooShort'));
      return;
    }
    const params = new URLSearchParams({ name });
    const birth = birthInput.value.trim();
    const death = deathInput.value.trim();
    if (birth) params.set('birth', birth);
    if (death) params.set('death', death);
    if (append && cursor) params.set('cursor', cursor);

    const mine = ++seq;
    setCount(t('search.loading'));
    try {
      const data = await requestJson(`${base}/graves/search?${params}`);
      if (mine !== seq) return;
      if (!append) {
        list.replaceChildren();
        shown = 0;
        hideCard();
      }
      appendResults(data.results);
      if (data.notice) {
        lastNotice = data.notice;
        noticeHost.replaceChildren(renderTdmNotice(doc, data.notice));
      }
      shown += data.results.length;
      cursor = data.next_cursor;
      more.hidden = !cursor;
      setCount(shown === 0 ? t('search.noResults') : t('search.count', { n: shown }));
    } catch (err) {
      if (mine !== seq) return;
      setCount(err?.status === 400 ? String(err.message) : t('search.failed'));
    }
  };

  const hideCard = () => {
    cardCode = null;
    lastLocate = null;
    card.hidden = true;
    cardList.replaceChildren();
    reportButton.hidden = true;
    hideButton.hidden = true;
    nextButton.hidden = true;
  };

  /**
   * Shows a located grave in the mode chosen in the card, and shows the Next
   * button when the stepped mode has more steps.
   * @param {object} locateResult
   */
  const present = (locateResult) => {
    const mode = modeSelect.value;
    const state = options.onLocate?.(locateResult, mode);
    nextButton.hidden = mode !== 'stepped' || !state || state.done;
  };

  /** @param {string} code */
  const locate = async (code) => {
    const mine = ++seq;
    cardCode = code;
    card.hidden = false;
    cardList.replaceChildren(make(doc, 'li', {}, [t('search.locating')]));
    let locateResult = null;
    try {
      locateResult = await requestJson(`${base}/locate/${encodeURIComponent(code)}`);
    } catch (err) {
      if (mine !== seq) return;
      if (err?.status !== 404) {
        cardList.replaceChildren(make(doc, 'li', {}, [t('search.failed')]));
        return;
      }
    }
    if (mine !== seq) return;
    cardList.replaceChildren(...cardLines(locateResult).map((line) => make(doc, 'li', {}, [line])));
    const cardText = locateResult?.notice ?? lastNotice;
    cardNotice.replaceChildren(cardText ? renderTdmNotice(doc, cardText) : '');
    reportButton.hidden = false;
    hideButton.hidden = false;
    if (locateResult) {
      lastLocate = locateResult;
      present(locateResult);
    } else {
      options.onClear?.();
    }
  };

  modeSelect.addEventListener('change', () => {
    if (lastLocate) present(lastLocate);
  });
  nextButton.addEventListener('click', () => {
    const state = options.onNextStep?.();
    nextButton.hidden = !state || state.done;
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    search(false);
  });
  more.addEventListener('click', () => search(true));
  clear.addEventListener('click', () => {
    seq++;
    nameInput.value = '';
    birthInput.value = '';
    deathInput.value = '';
    cursor = null;
    shown = 0;
    list.replaceChildren();
    more.hidden = true;
    setCount('');
    hideCard();
    options.onClear?.();
  });

  return {
    destroy() {
      seq++;
      container.replaceChildren();
    },
  };
}
