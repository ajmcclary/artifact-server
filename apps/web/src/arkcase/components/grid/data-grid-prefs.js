/*
 * DataGrid preferences — what a reader set on a grid, kept between visits under one key per grid:
 * `arkcase.gridprefs.v1:<persistKey>` holds { hidden, sort, rowCapExpanded }. Pure functions over
 * an injectable Storage (localStorage by default), so the grid and Node's test runner share them.
 * Like PanelStore, a read never throws: bad JSON, a wrong shape or no storage reads as null (with
 * one console warning), and a write reports whether it landed.
 */

export const GRID_PREFS_PREFIX = 'arkcase.gridprefs.v1:';

export function gridPrefsKey(persistKey) {
  return GRID_PREFS_PREFIX + String(persistKey);
}

function defaultStorage() {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch (_) {
    return null; // a sandboxed frame throws on the getter itself
  }
}

function warn(key, what, e) {
  if (typeof console !== 'undefined') console.warn('DataGrid ' + key + ': ' + what + ' — ' + ((e && e.message) || e));
}

const DIRS = { asc: 1, desc: 1 };

/* Keep only what the grid can use; anything else in the record is dropped, not trusted. */
export function cleanGridPrefs(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  if (Array.isArray(value.hidden)) out.hidden = value.hidden.filter((f) => typeof f === 'string');
  if (value.sort === null) out.sort = null;
  else if (value.sort && typeof value.sort.field === 'string' && DIRS[value.sort.dir]) out.sort = { field: value.sort.field, dir: value.sort.dir };
  if (typeof value.rowCapExpanded === 'boolean') out.rowCapExpanded = value.rowCapExpanded;
  return out;
}

/** The stored preferences for a grid, or null when there are none or they cannot be read. */
export function readGridPrefs(persistKey, storage) {
  const key = gridPrefsKey(persistKey);
  const target = storage || defaultStorage();
  if (!target) return null;
  try {
    const raw = target.getItem(key);
    if (!raw) return null;
    const clean = cleanGridPrefs(JSON.parse(raw));
    if (!clean) warn(key, 'ignored stored preferences of the wrong shape', 'not an object');
    return clean;
  } catch (e) {
    warn(key, 'could not read the stored preferences', e);
    return null;
  }
}

/** Store a grid's preferences; true when the write landed. */
export function writeGridPrefs(persistKey, prefs, storage) {
  const key = gridPrefsKey(persistKey);
  const target = storage || defaultStorage();
  try {
    if (!target) throw new Error('no storage');
    target.setItem(key, JSON.stringify(cleanGridPrefs(prefs) || {}));
    return true;
  } catch (e) {
    warn(key, 'could not store the preferences', e);
    return false;
  }
}

/*
 * The stored values the grid may seed itself with, checked against today's columns: a sort on a
 * column that is gone or no longer sortable is dropped, hidden fields that no longer exist are
 * dropped, and a hidden list that would leave no column showing is ignored.
 */
export function applicableGridPrefs(prefs, columns) {
  if (!prefs) return {};
  const cols = Array.isArray(columns) ? columns : [];
  const fields = new Set(cols.map((c) => c && c.field));
  const out = {};
  if (prefs.hidden) {
    const hidden = prefs.hidden.filter((f) => fields.has(f));
    if (hidden.length < cols.length) out.hidden = hidden;
  }
  if (prefs.sort === null) out.sort = { field: null, dir: null };
  else if (prefs.sort) {
    const col = cols.find((c) => c && c.field === prefs.sort.field);
    if (col && col.sortable !== false) out.sort = prefs.sort;
  }
  if (typeof prefs.rowCapExpanded === 'boolean') out.rowCapExpanded = prefs.rowCapExpanded;
  return out;
}
