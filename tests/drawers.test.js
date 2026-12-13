import { describe, it, expect } from 'vitest';
import drawers from '../src/renderer/lib/drawers.js';

describe('resolveClick', () => {
  it('opens a new drawer and closes other unpinned drawers', () => {
    const state = { mail: { pinned: false }, cal: { pinned: true } };
    expect(drawers.resolveClick(state, 'todo')).toEqual({ action: 'open', toClose: ['mail'] });
  });

  it('toggles an open, unpinned drawer shut', () => {
    expect(drawers.resolveClick({ mail: { pinned: false } }, 'mail'))
      .toEqual({ action: 'close', toClose: [] });
  });

  it('focuses (does not close) an open, pinned drawer', () => {
    expect(drawers.resolveClick({ mail: { pinned: true } }, 'mail'))
      .toEqual({ action: 'focus', toClose: [] });
  });

  it('keeps every pinned drawer open when opening another', () => {
    const state = { mail: { pinned: true }, cal: { pinned: true } };
    expect(drawers.resolveClick(state, 'todo')).toEqual({ action: 'open', toClose: [] });
  });

  it('opens with nothing to close when no drawers are open', () => {
    expect(drawers.resolveClick({}, 'mail')).toEqual({ action: 'open', toClose: [] });
  });
});

// ---------------------------------------------------------------------------
// Hover-to-open. The safety-critical part is `hoverable`: some tab types do
// something irreversible when activated, and brushing past them must not.
// ---------------------------------------------------------------------------
describe('hoverable', () => {
  const embed = () => 'embed';
  const real = () => 'real';

  it('refuses the tab types that act on the world', () => {
    // 'launch' hands a path to the OS, 'window' summons an external window.
    // Opening either by accident is not undoable by moving the mouse away.
    expect(drawers.hoverable({ type: 'launch', path: 'C:/x.exe' }, embed)).toBe(false);
    expect(drawers.hoverable({ type: 'window' }, embed)).toBe(false);
    expect(drawers.hoverable({ type: 'startmenu' }, embed)).toBe(false);
  });

  it('refuses a page set to the real browser, but allows the embedded one', () => {
    const tab = { type: 'page', url: 'https://mail.google.com/' };
    expect(drawers.hoverable(tab, real)).toBe(false);   // would spawn a browser
    expect(drawers.hoverable(tab, embed)).toBe(true);   // in-app drawer
  });

  it('allows the in-app drawers', () => {
    for (const type of ['files', 'folder', 'tool', 'launcher', 'menu', 'localapp']) {
      expect(drawers.hoverable({ type }, embed)).toBe(true);
    }
  });

  it('refuses junk rather than throwing', () => {
    expect(drawers.hoverable(null, embed)).toBe(false);
    expect(drawers.hoverable({}, embed)).toBe(false);
    expect(drawers.hoverable({ type: 'files' }, undefined)).toBe(true);
  });
});

describe('resolveHover', () => {
  const on = { hoverOpen: true, hoverable: true };

  it('does nothing when hover-open is off', () => {
    expect(drawers.resolveHover({}, 'a', { hoverOpen: false, hoverable: true })).toBe('ignore');
  });

  it('does nothing for a tab that must not open on hover', () => {
    expect(drawers.resolveHover({}, 'a', { hoverOpen: true, hoverable: false })).toBe('ignore');
  });

  it('opens after the dwell when nothing is open', () => {
    expect(drawers.resolveHover({}, 'a', on)).toBe('open');
  });

  it('switches at once when an unpinned drawer is already open', () => {
    // Re-waiting the dwell on every button makes walking the strip feel stuck.
    expect(drawers.resolveHover({ b: { pinned: false } }, 'a', on)).toBe('switch');
  });

  it('still waits the dwell when the only open drawer is pinned', () => {
    // A pinned drawer is a parked panel, not a menu the pointer is walking.
    expect(drawers.resolveHover({ b: { pinned: true } }, 'a', on)).toBe('open');
  });

  it('ignores a drawer that is already open', () => {
    expect(drawers.resolveHover({ a: { pinned: false } }, 'a', on)).toBe('ignore');
  });
});

describe('resolveHoverOut', () => {
  const on = { hoverOpen: true };

  it('closes the drawer hover opened', () => {
    expect(drawers.resolveHoverOut({ a: { pinned: false, stuck: false } }, 'a', on)).toBe(true);
  });

  it('keeps a drawer the user actually clicked', () => {
    // Click still means click: hovering away must not undo a deliberate open.
    expect(drawers.resolveHoverOut({ a: { pinned: false, stuck: true } }, 'a', on)).toBe(false);
  });

  it('keeps a pinned drawer', () => {
    expect(drawers.resolveHoverOut({ a: { pinned: true, stuck: false } }, 'a', on)).toBe(false);
  });

  it('closes nothing while hover-open is off', () => {
    expect(drawers.resolveHoverOut({ a: { pinned: false, stuck: false } }, 'a', { hoverOpen: false })).toBe(false);
  });

  it('handles a drawer that is already gone', () => {
    expect(drawers.resolveHoverOut({}, 'a', on)).toBe(false);
  });
});

describe('topUpTabs', () => {
  it('appends a default tab the saved list never had', () => {
    const r = drawers.topUpTabs([{ id: 'pc' }], [{ id: 'desktop' }], []);
    expect(r.tabs.map((t) => t.id)).toEqual(['pc', 'desktop']);
    expect(r.added).toEqual(['desktop']);
  });

  it('does not add it twice, so a deliberate delete sticks', () => {
    const r = drawers.topUpTabs([{ id: 'pc' }], [{ id: 'desktop' }], ['desktop']);
    expect(r.tabs.map((t) => t.id)).toEqual(['pc']);
    expect(r.added).toEqual([]);
  });

  it('leaves a list that already has the tab alone', () => {
    const saved = [{ id: 'desktop' }, { id: 'pc' }];
    const r = drawers.topUpTabs(saved, [{ id: 'desktop' }], []);
    expect(r.tabs).toBe(saved); // same array — nothing to save
    expect(r.added).toEqual([]);
  });

  it('survives junk input', () => {
    expect(drawers.topUpTabs(null, null, null).tabs).toEqual([]);
    expect(drawers.topUpTabs([{ id: 'pc' }], [null, { id: 'x' }], undefined).added).toEqual(['x']);
  });
});
