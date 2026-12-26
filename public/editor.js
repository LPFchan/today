// Editor state, draft persistence, and schedule save/clear logic.
// Separated from app.js so unit tests can import it directly without DOM wiring.

import { ScheduleError, absoluteItems, formatClock, parseSchedule, serializeSchedule } from './schedule.js';

const MINUTE = 60_000;

/**
 * @typedef {{ sub: string, name: string, email: string }} Identity
 * @typedef {{ text: string, anchor: number }} StoredSchedule
 * @typedef {{ start: number, end: number, name: string, lock?: number | null }} TimelineItem
 * @typedef {{
 *   me: Identity,
 *   visibility: string,
 *   routineEnabled?: boolean,
 *   routineDay?: string | null,
 *   keepout?: Record<string, any> | null,
 *   schedule: StoredSchedule | null,
 *   locks?: Array<number | null>,
 * }} ProfilePayload
 * @typedef {{
 *   me: Identity | null,
 *   visibility: string,
 *   routineEnabled: boolean | null,
 *   routineDay: string | null,
 *   keepout: Record<string, any> | null,
 *   sendingKeepout: boolean,
 *   savingPlan: boolean,
 *   schedule: StoredSchedule | null,
 *   items: TimelineItem[],
 *   board: { people: any[] } | null,
 *   profileAt: number,
 *   profileSeq: number,
 *   profileReads: number,
 *   view: 'mine' | 'everyone',
 *   completed: number | null,
 *   lastIndex?: number,
 *   pendingStart: { parsed: Array<{ start: number, end: number, name: string }>, anchor: number, offset: number } | null,
 *   alert: boolean,
 * }} AppState
 * @typedef {(key: string, vars?: Record<string, string | number>) => string} Translator
 */

/** @param {Date} [date] */
export function localMidnight(date = new Date()) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * "12:00–13:00", or just "12:00" for a moment (a line sharing the next one's start).
 * @param {{ start: number, end: number }} item
 * @param {(value: number) => string} format
 */
export function timeRange(item, format) {
  return item.end > item.start ? `${format(item.start)}–${format(item.end)}` : format(item.start);
}

/**
 * @param {number} minutes
 * @param {Translator} t
 */
export function formatDuration(minutes, t) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return t('durationMinutes', { m });
  return m ? t('duration', { h, m }) : t('durationHours', { h });
}

/**
 * @param {string} code
 * @param {number | undefined} line
 * @param {Translator} t
 */
export function scheduleMessage(code, line, t) {
  let message = t(`err_${code}`);
  if (message === `err_${code}`) message = t(`routineErr_${code}`);
  if (message === `routineErr_${code}`) return t('offline');
  return line ? t('errLine', { line }) + message : message;
}

/**
 * A translated string as nodes, with {placeholders} replaced by elements.
 * @param {string} key
 * @param {Record<string, any>} nodes
 * @param {Translator} t
 */
export function fillTemplate(key, nodes, t) {
  return t(key, Object.fromEntries(Object.keys(nodes).map((name) => [name, `{${name}}`])))
    .split(/\{(\w+)\}/)
    .map((part, index) => (index % 2 ? nodes[part] : part));
}

/**
 * @param {{ pathname?: string, alert?: boolean }} [options]
 * @returns {AppState}
 */
export function createInitialState({ pathname = '/', alert = true } = {}) {
  return {
    me: null, // { sub, name, email }
    visibility: 'private',
    routineEnabled: null, // unknown until the signed-in profile is read
    routineDay: null, // the auto-routine day the lock below belongs to
    keepout: null, // my current auto-routine lock, if any
    sendingKeepout: false, // a Done, I'm up or snooze is in flight
    savingPlan: false,
    schedule: null, // { text, anchor }
    items: [], // absolute items of my schedule
    board: null, // { people }
    profileAt: 0, // when /api/me was last requested
    profileSeq: 0, // bumped by every applied profile
    profileReads: 0, // bumped by every started /api/me read
    view: pathname.startsWith('/everyone') ? 'everyone' : 'mine',
    completed: null,
    pendingStart: null,
    alert,
  };
}

/**
 * @param {{
 *   state: AppState,
 *   el: Record<string, any>,
 *   t: Translator,
 *   storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
 *   location: { reload: () => void },
 *   request: (method: string, path: string, body?: any) => Promise<any>,
 *   loadProfile: () => Promise<void>,
 *   loadBoard?: () => Promise<void>,
 *   renderAccount: () => void,
 *   renderVisibility: () => void,
 *   renderMine: (forceList?: boolean) => void,
 *   renderPreview: () => void,
 *   showToast: (message: string) => void,
 *   now?: () => number,
 *   scheduleFrame?: (fn: () => void) => any,
 *   createStrong?: (text: string) => any,
 * }} deps
 */
export function createEditorController(deps) {
  const {
    state,
    el,
    t,
    storage,
    location,
    request,
    loadProfile,
    loadBoard = async () => {},
    renderAccount,
    renderVisibility,
    renderMine,
    renderPreview,
    showToast,
    now = () => Date.now(),
    scheduleFrame = (fn) => requestAnimationFrame(fn),
    createStrong = (text) => Object.assign(document.createElement('strong'), { textContent: text }),
  } = deps;

  const draftKey = () => `today.draft.${state.me?.sub ?? ''}`;

  function loadDraft() {
    return state.me ? storage.getItem(draftKey()) : null;
  }

  /** @param {string} text */
  function saveDraft(text) {
    if (state.me) storage.setItem(draftKey(), text);
  }

  function clearDraft() {
    if (state.me) storage.removeItem(draftKey());
  }

  /** The anchor to count a new plan from: keep a plan that is still running, else today. @param {number} at */
  function anchorForEdit(at) {
    if (state.schedule && state.items.length && at < state.items.at(-1).end) return state.schedule.anchor;
    return localMidnight(new Date(at));
  }

  /** @param {string} message */
  function showError(message) {
    if (!el.editor.open) openEditor();
    el.previewGuide.hidden = true;
    el.previewList.hidden = true;
    el.previewTotal.hidden = true;
    el.planError.textContent = message;
    el.planError.hidden = false;
    el.planInput.setAttribute('aria-invalid', 'true');
    el.planInput.focus();
  }

  function clearError() {
    el.planError.hidden = true;
    el.planInput.removeAttribute('aria-invalid');
  }

  function renderEditorRoutine() {
    const enabled = state.routineEnabled;
    el.editorRoutineStatus.classList.toggle('is-on', enabled === true);
    el.editorRoutineLabel.textContent = t(
      enabled === null ? 'editorRoutineUnknown' : enabled ? 'editorRoutineOn' : 'editorRoutineOff',
    );
    el.editorRoutineHint.hidden = enabled !== true;
    el.planInput.setAttribute('aria-describedby', enabled === true ? 'planError editorRoutineHint' : 'planError');
    el.planInput.disabled = enabled !== false;
    el.clearButton.disabled = enabled !== false || state.savingPlan;
    el.startButton.disabled = enabled !== false || state.savingPlan;
    if (enabled !== false && el.shiftDialog.open) el.shiftDialog.close();
  }

  /** @param {ProfilePayload} profile */
  function applyProfile(profile) {
    state.profileSeq += 1;
    const switched = state.me && state.me.sub !== profile.me.sub;
    // A refresh that returns the same plan keeps completion tracking, so an
    // item ending mid-request still flashes and chimes.
    const samePlan = state.schedule?.text === profile.schedule?.text
      && state.schedule?.anchor === profile.schedule?.anchor;
    state.me = profile.me;
    state.visibility = profile.visibility;
    const wasRoutine = state.routineEnabled;
    state.routineEnabled = typeof profile.routineEnabled === 'boolean' ? profile.routineEnabled : null;
    state.routineDay = profile.routineDay ?? null;
    state.keepout = profile.keepout ?? null;
    state.schedule = profile.schedule;
    // `locks` holds when each of my items locks, in order, while auto-routine is on.
    state.items = profile.schedule
      ? absoluteItems(parseSchedule(profile.schedule.text), profile.schedule.anchor)
        .map((item, index) => ({ ...item, lock: profile.locks?.[index] ?? null }))
      : [];
    if (!samePlan) state.completed = null;
    if (switched) location.reload();
    renderAccount();
    renderVisibility();
    renderEditorRoutine();
    if (el.editor.open) {
      if (state.routineEnabled === true) el.planInput.value = state.schedule?.text ?? '';
      else if (wasRoutine !== false && state.routineEnabled === false) {
        el.planInput.value = loadDraft() ?? state.schedule?.text ?? '';
      }
      renderPreview();
    }
    renderMine(true);
    el.main.removeAttribute('aria-busy');
  }

  function openEditor() {
    if (el.editor.open) return;
    el.planInput.value = state.routineEnabled === true
      ? state.schedule?.text ?? ''
      : loadDraft() ?? state.schedule?.text ?? '';
    const running = anchorForEdit(now()) === state.schedule?.anchor;
    el.startButton.textContent = t(running ? 'save' : 'start');
    renderVisibility();
    renderEditorRoutine();
    renderPreview();
    el.editor.showModal();
    scheduleFrame(() => (el.planInput.disabled ? el.routineSettings : el.planInput).focus());
    loadProfile().catch((error) => showToast(error.message));
  }

  /** @param {string} text */
  function requestStart(text) {
    if (state.routineEnabled !== false || state.savingPlan) return;
    let parsed;
    try {
      parsed = parseSchedule(text);
      if (!parsed.length) throw new ScheduleError('empty');
    } catch (error) {
      if (error instanceof ScheduleError) return showError(scheduleMessage(error.code, error.line, t));
      throw error;
    }

    const current = now();
    const anchor = anchorForEdit(current);
    const running = state.schedule && anchor === state.schedule.anchor
      && state.items.length && current < state.items.at(-1).end;
    const currentMinute = Math.floor((current - anchor) / MINUTE);
    // Starting a fresh day late: offer to slide everything to now.
    if (!running && parsed[0].start < currentMinute) {
      const offset = currentMinute - parsed[0].start;
      const lastEnd = parsed.at(-1).end + offset;
      state.pendingStart = { parsed, anchor, offset };
      el.shiftBody.replaceChildren(
        ...fillTemplate('shiftBody', {
          from: createStrong(formatClock(parsed[0].start)),
          to: createStrong(formatClock(currentMinute)),
          end: createStrong(`${formatClock(lastEnd)}${lastEnd >= 24 * 60 ? ` ${t('nextDay')}` : ''}`),
        }, t),
      );
      el.editor.close();
      el.shiftDialog.showModal();
      return;
    }
    commit(parsed, anchor);
  }

  /**
   * @param {Array<{ start: number, end: number, name: string }>} parsed
   * @param {number} anchor
   */
  async function commit(parsed, anchor) {
    if (state.routineEnabled !== false || state.savingPlan) return;
    const text = serializeSchedule(parsed);
    state.savingPlan = true;
    renderEditorRoutine();
    try {
      applyProfile(await request('PUT', '/api/schedule', { text, anchor }));
      clearDraft();
      clearError();
      if (el.editor.open) el.editor.close();
      showToast(t('saved'));
      if (state.view === 'everyone') loadBoard();
    } catch (error) {
      showError(error instanceof Error ? error.message : String(error));
    } finally {
      state.savingPlan = false;
      renderEditorRoutine();
    }
  }

  async function clearPlan() {
    if (state.routineEnabled !== false || state.savingPlan) return;
    state.savingPlan = true;
    renderEditorRoutine();
    try {
      applyProfile(await request('DELETE', '/api/schedule'));
      clearDraft();
      el.planInput.value = '';
      el.editor.close();
      showToast(t('cleared'));
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
    } finally {
      state.savingPlan = false;
      renderEditorRoutine();
    }
  }

  return {
    loadDraft,
    saveDraft,
    clearDraft,
    anchorForEdit,
    showError,
    clearError,
    renderEditorRoutine,
    applyProfile,
    openEditor,
    requestStart,
    commit,
    clearPlan,
  };
}
