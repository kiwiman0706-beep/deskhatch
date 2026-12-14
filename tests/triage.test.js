import { describe, it, expect } from 'vitest';
import triage from '../src/renderer/lib/triage.js';

const tree = [
  {
    name: 'Adobe', path: 'C:/m/Adobe', isDir: true, children: [
      { name: 'Acrobat', path: 'C:/m/Adobe/Acrobat.lnk', isDir: false },
      { name: 'Acrobat Help', path: 'C:/m/Adobe/Help.lnk', isDir: false },
    ],
  },
  { name: 'Notepad', path: 'C:/m/Notepad.lnk', isDir: false },
  {
    name: 'Games', path: 'C:/m/Games', isDir: true, children: [
      { name: 'Solitaire', path: 'C:/m/Games/Sol.lnk', isDir: false },
      { name: 'Deep', path: 'C:/m/Games/Deep', isDir: true, children: [
        { name: 'Chess', path: 'C:/m/Games/Deep/Chess.lnk', isDir: false },
      ] },
    ],
  },
];

describe('flattenApps', () => {
  it('returns only the leaves, at any depth', () => {
    const apps = triage.flattenApps(tree);
    expect(apps.map((a) => a.name).sort()).toEqual(
      ['Acrobat', 'Acrobat Help', 'Chess', 'Notepad', 'Solitaire']
    );
  });

  it('keeps the parent folder name, which is often the recognisable one', () => {
    const apps = triage.flattenApps(tree);
    expect(apps.find((a) => a.name === 'Acrobat').folder).toBe('Adobe');
    expect(apps.find((a) => a.name === 'Chess').folder).toBe('Deep');
    expect(apps.find((a) => a.name === 'Notepad').folder).toBe('');
  });

  it('sorts by name so the walk is predictable', () => {
    expect(triage.flattenApps(tree).map((a) => a.name)).toEqual(
      ['Acrobat', 'Acrobat Help', 'Chess', 'Notepad', 'Solitaire']
    );
  });

  it('asks about the same program only once', () => {
    // The per-user and all-users Start Menus both carry most programs.
    const dup = [
      { name: 'Notepad', path: 'C:/users/me/Notepad.lnk', isDir: false },
      { name: 'notepad', path: 'C:/all/Notepad.lnk', isDir: false },
    ];
    expect(triage.flattenApps(dup)).toHaveLength(1);
  });

  it('survives an empty or broken tree', () => {
    expect(triage.flattenApps(null)).toEqual([]);
    expect(triage.flattenApps([null, { name: 'x' }, { isDir: true, children: null }])).toEqual([]);
  });
});

describe('pendingApps', () => {
  const apps = triage.flattenApps(tree);

  it('drops everything already decided on, whatever the decision was', () => {
    const assigned = { 'C:/m/Adobe/Acrobat.lnk': 'Work', 'C:/m/Notepad.lnk': 'skip', 'C:/m/Games/Sol.lnk': 'uninstall' };
    expect(triage.pendingApps(apps, assigned).map((a) => a.name)).toEqual(['Acrobat Help', 'Chess']);
  });

  it('returns everything when nothing is assigned', () => {
    expect(triage.pendingApps(apps, {})).toHaveLength(5);
    expect(triage.pendingApps(apps, null)).toHaveLength(5);
  });
});

describe('usedCategories', () => {
  it('lists real categories in first-use order, so buttons do not reshuffle', () => {
    const assigned = { a: 'Media', b: 'Work', c: 'Media', d: 'Games' };
    expect(triage.usedCategories(assigned)).toEqual(['Media', 'Work', 'Games']);
  });

  it('leaves out the reserved markers', () => {
    expect(triage.usedCategories({ a: 'skip', b: 'uninstall', c: 'Work' })).toEqual(['Work']);
  });

  it('handles nothing assigned yet', () => {
    expect(triage.usedCategories(null)).toEqual([]);
  });
});

describe('progress', () => {
  const apps = triage.flattenApps(tree);

  it('counts against the full list, so the total does not move', () => {
    expect(triage.progress(apps, {})).toEqual({ done: 0, total: 5, left: 5 });
    expect(triage.progress(apps, { 'C:/m/Notepad.lnk': 'Work' })).toEqual({ done: 1, total: 5, left: 4 });
  });

  it('reports a finished walk', () => {
    const all = {};
    for (const a of apps) all[a.path] = 'Work';
    expect(triage.progress(apps, all)).toEqual({ done: 5, total: 5, left: 0 });
  });
});

describe('categoryTabId', () => {
  it('is stable, so re-filing reuses the same drawer', () => {
    expect(triage.categoryTabId('Work')).toBe('cat:work');
    expect(triage.categoryTabId('  Work  ')).toBe('cat:work');
    expect(triage.categoryTabId('Work Stuff')).toBe('cat:work-stuff');
  });

  it('keeps non-latin names, which do not case-fold away', () => {
    expect(triage.categoryTabId('仕事')).toBe('cat:仕事');
  });
});

describe('validCategory', () => {
  it('rejects blanks', () => {
    expect(triage.validCategory('')).toBe(false);
    expect(triage.validCategory('   ')).toBe(false);
    expect(triage.validCategory(null)).toBe(false);
  });

  it('rejects the reserved markers, which would collide with real categories', () => {
    expect(triage.validCategory('skip')).toBe(false);
    expect(triage.validCategory('Uninstall')).toBe(false);
  });

  it('accepts an ordinary name', () => {
    expect(triage.validCategory('仕事')).toBe(true);
    expect(triage.validCategory('Work')).toBe(true);
  });
});
