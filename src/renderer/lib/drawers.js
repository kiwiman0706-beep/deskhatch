// Pure decision logic for what a button click should do. No DOM.
// state shape: { [id]: { pinned: boolean } }  (the currently open drawers)
;(function (root) {
  'use strict';

  // Given the open drawers and the clicked id, decide the action:
  //   'focus'  -> the drawer is already open and pinned; just raise it
  //   'close'  -> the drawer is open and unpinned; toggle it shut
  //   'open'   -> open it, after closing the unpinned drawers in `toClose`
  // Default behaviour is "one drawer at a time": opening closes other unpinned
  // drawers, but pinned drawers stay (that's the "everything pinned" layout).
  function resolveClick(state, id) {
    const cur = state[id];
    if (cur) {
      return cur.pinned
        ? { action: 'focus', toClose: [] }
        : { action: 'close', toClose: [] };
    }
    const toClose = Object.keys(state).filter((k) => k !== id && !state[k].pinned);
    return { action: 'open', toClose };
  }

  // --- hover-to-open ---------------------------------------------------------
  // On a side bar the buttons sit under the pointer anyway, so opening on hover
  // is natural — but only for drawers that live INSIDE the bar. Some tab types
  // do something irreversible when activated: 'launch' hands a path to the OS,
  // 'window' summons an external window, and a 'page' set to the real browser
  // spawns a browser process. Brushing past a button must never do any of
  // those, so hover is limited to in-app drawers.
  //
  // `engineOf` resolves a page tab's engine ('real' = external browser); it is
  // passed in because that resolution lives in the renderer's settings.
  function hoverable(tab, engineOf) {
    if (!tab || !tab.type) return false;
    if (tab.type === 'launch' || tab.type === 'window' || tab.type === 'startmenu') return false;
    if (tab.type === 'page' && tab.url) {
      const engine = engineOf ? engineOf(tab) : null;
      if (engine === 'real') return false;
    }
    return true;
  }

  // What should hovering a button do?
  //   'ignore'  -> nothing (hover-open off, not hoverable, or already open)
  //   'open'    -> open it after the dwell delay
  //   'switch'  -> another unpinned drawer is already open, so swap at once;
  //                a menu bar feels broken if every switch re-waits the dwell
  // `state` is the same shape resolveClick takes: { [id]: { pinned } }.
  function resolveHover(state, id, opts) {
    const o = opts || {};
    if (!o.hoverOpen || !o.hoverable) return 'ignore';
    if (state[id]) return 'ignore';                       // already open
    const others = Object.keys(state).filter((k) => k !== id);
    // Only an unpinned drawer counts as "a menu is already open". A pinned one
    // is a parked panel, not a menu the pointer is walking along.
    return others.some((k) => !state[k].pinned) ? 'switch' : 'open';
  }

  // Should leaving close this drawer? Pinned and clicked-open ("stuck")
  // drawers stay; only the one hover itself opened goes away.
  function resolveHoverOut(state, id, opts) {
    const o = opts || {};
    if (!o.hoverOpen) return false;
    const cur = state[id];
    if (!cur) return false;
    return !cur.pinned && !cur.stuck;
  }

  // --- one-time tab top-ups ---------------------------------------------------
  // A tab added to the defaults never reaches someone who already has a saved
  // list. topUpTabs() appends the missing ones once; `applied` records which
  // ids have been offered, so a tab the user then deletes stays deleted.
  function topUpTabs(saved, candidates, applied) {
    const list = Array.isArray(saved) ? saved : [];
    const have = new Set(list.map((t) => t && t.id));
    const done = new Set(Array.isArray(applied) ? applied : []);
    const add = (candidates || []).filter((t) => t && t.id && !have.has(t.id) && !done.has(t.id));
    return { tabs: add.length ? list.concat(add) : list, added: add.map((t) => t.id) };
  }

  const api = { resolveClick, hoverable, resolveHover, resolveHoverOut, topUpTabs };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.SSDrawers = api;
})(typeof window !== 'undefined' ? window : null);
