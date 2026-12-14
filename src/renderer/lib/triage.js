// Pure logic for "app triage": walking the Start Menu app by app and filing
// each one into a category (or marking it for uninstall). No DOM — loaded as a
// plain <script> in the renderer (window.SSTriage) and required by Vitest.
//
// The Start Menu is a tree of folders, most of which carry one app plus its
// manual, its uninstaller and a web link. What a person wants to triage is the
// flat list of actual programs, each seen once.
;(function (root) {
  'use strict';

  // Flatten the menu tree to its leaves.
  //   - `folder` keeps the parent folder's name, which is often more
  //     recognisable than the shortcut's ("Adobe Acrobat" vs "Acrobat").
  //   - Deduped by name, case-insensitively: the same program is usually in
  //     both the per-user and the all-users Start Menu, and a person should
  //     not be asked about it twice.
  function flattenApps(tree, folder) {
    const out = [];
    for (const n of tree || []) {
      if (!n || !n.path) continue;
      if (n.isDir) out.push(...flattenApps(n.children || [], n.name));
      else out.push({ name: n.name, path: n.path, folder: folder || '' });
    }
    if (folder !== undefined) return out; // only dedupe/sort at the top level
    const seen = new Set();
    const uniq = [];
    for (const a of out) {
      const key = String(a.name).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      uniq.push(a);
    }
    uniq.sort((a, b) => String(a.name).localeCompare(String(b.name), 'ja'));
    return uniq;
  }

  // The apps still to be decided on. `assigned` maps path -> category name (or
  // the 'uninstall'/'skip' markers); anything in it has been dealt with.
  function pendingApps(apps, assigned) {
    const done = assigned || {};
    return (apps || []).filter((a) => a && !done[a.path]);
  }

  // Categories currently in use, in the order they were first used, so the
  // buttons stay where the user learned them rather than reshuffling.
  function usedCategories(assigned, reserved) {
    const skip = new Set(reserved || ['uninstall', 'skip']);
    const out = [];
    for (const k of Object.keys(assigned || {})) {
      const v = assigned[k];
      if (!v || skip.has(v) || out.includes(v)) continue;
      out.push(v);
    }
    return out;
  }

  // How far through the list we are. `total` counts every app, not just the
  // pending ones, so the number does not jump around as items are filed.
  function progress(apps, assigned) {
    const total = (apps || []).length;
    const done = total - pendingApps(apps, assigned).length;
    return { done, total, left: total - done };
  }

  // A category's launcher drawer. One tab per category, with a stable id so
  // re-filing into the same category reuses the drawer instead of making a
  // second one.
  function categoryTabId(name) {
    return 'cat:' + String(name == null ? '' : name).trim().toLowerCase().replace(/\s+/g, '-');
  }

  // Is this name usable as a category? Rejects blanks and the two reserved
  // markers, which would otherwise collide with the assigned-map values.
  function validCategory(name, reserved) {
    const n = String(name == null ? '' : name).trim();
    if (!n) return false;
    return !(reserved || ['uninstall', 'skip']).includes(n.toLowerCase());
  }

  const api = { flattenApps, pendingApps, usedCategories, progress, categoryTabId, validCategory };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.SSTriage = api;
})(typeof window !== 'undefined' ? window : null);
