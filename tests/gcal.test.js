import { describe, it, expect } from 'vitest';
import c from '../src/renderer/lib/gcal.js';

// A timed event in the local zone, so the tests do not depend on the runner's.
const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).toISOString();
const timed = (summary, s, e, extra) => ({
  id: summary, summary,
  start: { dateTime: s }, end: { dateTime: e }, ...(extra || {}),
});
const allDay = (summary, s, e) => ({ id: summary, summary, start: { date: s }, end: { date: e } });

describe('all-day dates', () => {
  it('reads a bare date as LOCAL midnight, not UTC', () => {
    // new Date('2026-12-15') is UTC midnight, which is the 14th for anyone
    // west of Greenwich — every all-day event would show on the wrong day.
    const d = c.parseDateOnly('2026-12-15');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(11);
    expect(d.getDate()).toBe(15);
    expect(d.getHours()).toBe(0);
  });

  it('rejects anything that is not a bare date', () => {
    expect(c.parseDateOnly('2026-12-15T10:00:00Z')).toBeNull();
    expect(c.parseDateOnly('')).toBeNull();
    expect(c.parseDateOnly(null)).toBeNull();
  });

  it('treats end.date as exclusive', () => {
    // Google says a one-day event on the 15th ends on the 16th.
    const e = allDay('学会', '2026-12-15', '2026-12-16');
    expect(c.dayKey(c.startOf(e))).toBe('2026-12-15');
    expect(c.dayKey(c.endOf(e))).toBe('2026-12-15'); // not the 16th
  });

  it('keeps a genuinely multi-day event spanning its real days', () => {
    const e = allDay('出張', '2026-12-15', '2026-12-18');
    expect(c.dayKey(c.endOf(e))).toBe('2026-12-17');
    expect(c.onDay(c.normalize(e), '2026-12-15')).toBe(true);
    expect(c.onDay(c.normalize(e), '2026-12-17')).toBe(true);
    expect(c.onDay(c.normalize(e), '2026-12-18')).toBe(false);
  });

  it('knows an all-day event from a timed one', () => {
    expect(c.isAllDay(allDay('x', '2026-12-15', '2026-12-16'))).toBe(true);
    expect(c.isAllDay(timed('x', at(2026, 12, 15, 9, 0), at(2026, 12, 15, 10, 0)))).toBe(false);
    expect(c.isAllDay(null)).toBe(false);
  });
});

describe('dayKey / hhmm', () => {
  it('keys by the local day', () => {
    expect(c.dayKey(new Date(2026, 11, 5))).toBe('2026-12-05');
    expect(c.dayKey(new Date(2026, 0, 1))).toBe('2026-01-01');
  });

  it('zero-pads the clock', () => {
    expect(c.hhmm(new Date(2026, 11, 15, 8, 5))).toBe('08:05');
    expect(c.hhmm(new Date(2026, 11, 15, 18, 30))).toBe('18:30');
  });

  it('returns empty for an unparseable date rather than "NaN:NaN"', () => {
    expect(c.hhmm(new Date('nope'))).toBe('');
    expect(c.dayKey(new Date('nope'))).toBe('');
    expect(c.hhmm(null)).toBe('');
  });
});

describe('dayRange', () => {
  it('asks for local midnight to local midnight, as instants', () => {
    const r = c.dayRange(new Date(2026, 11, 15, 13, 45), 1);
    expect(new Date(r.timeMin).getTime()).toBe(new Date(2026, 11, 15).getTime());
    expect(new Date(r.timeMax).getTime()).toBe(new Date(2026, 11, 16).getTime());
    // RFC 3339 instants, not bare dates — a bare date would be read as UTC.
    expect(r.timeMin).toMatch(/T.*Z$/);
  });

  it('covers several days when asked', () => {
    const r = c.dayRange(new Date(2026, 11, 15), 7);
    expect(new Date(r.timeMax).getTime()).toBe(new Date(2026, 11, 22).getTime());
  });

  it('never asks for a zero-width window', () => {
    const r = c.dayRange(new Date(2026, 11, 15), 0);
    expect(new Date(r.timeMax) > new Date(r.timeMin)).toBe(true);
  });
});

describe('normalize', () => {
  it('shapes a timed event for the panel', () => {
    const e = c.normalize(timed('歯医者', at(2026, 12, 15, 14, 0), at(2026, 12, 15, 15, 0),
      { location: '熊本市', hangoutLink: 'https://meet.google.com/abc' }));
    expect(e.title).toBe('歯医者');
    expect(e.allDay).toBe(false);
    expect(e.time).toBe('14:00');
    expect(e.endTime).toBe('15:00');
    expect(e.location).toBe('熊本市');
    expect(e.meet).toBe('https://meet.google.com/abc');
  });

  it('gives an untitled event something to show', () => {
    expect(c.normalize({ start: { date: '2026-12-15' }, end: { date: '2026-12-16' } }).title)
      .toBe('(タイトルなし)');
  });

  it('leaves an all-day event without a clock time', () => {
    const e = c.normalize(allDay('学会', '2026-12-15', '2026-12-16'));
    expect(e.allDay).toBe(true);
    expect(e.time).toBe('');
  });
});

describe('groupByDay', () => {
  const from = new Date(2026, 11, 15);
  const events = [
    timed('夕方', at(2026, 12, 15, 18, 30), at(2026, 12, 15, 20, 0)),
    allDay('学会', '2026-12-15', '2026-12-17'),
    timed('朝', at(2026, 12, 15, 8, 30), at(2026, 12, 15, 9, 30)),
    timed('明日の用事', at(2026, 12, 16, 10, 0), at(2026, 12, 16, 11, 0)),
    { id: 'x', summary: '中止', status: 'cancelled', start: { dateTime: at(2026, 12, 15, 12, 0) }, end: { dateTime: at(2026, 12, 15, 13, 0) } },
  ];

  it('puts all-day first, then the rest in clock order', () => {
    const days = c.groupByDay(events, from, 1);
    expect(days[0].items.map((e) => e.title)).toEqual(['学会', '朝', '夕方']);
  });

  it('drops cancelled events', () => {
    const titles = c.groupByDay(events, from, 1)[0].items.map((e) => e.title);
    expect(titles).not.toContain('中止');
  });

  it('returns one column per day asked for, empty ones included', () => {
    const days = c.groupByDay(events, from, 3);
    expect(days.map((d) => d.key)).toEqual(['2026-12-15', '2026-12-16', '2026-12-17']);
    expect(days[1].items.map((e) => e.title)).toEqual(['学会', '明日の用事']);
    // '2026-12-15' to '2026-12-17' is exclusive at the end, so the event
    // covers the 15th and 16th. The 17th is genuinely empty.
    expect(days[2].items).toEqual([]);
  });

  it('skips events it cannot place instead of throwing', () => {
    const bad = [{ id: 'b', summary: 'broken', start: {}, end: {} }, { id: 'c' }, null];
    expect(() => c.groupByDay(bad, from, 1)).not.toThrow();
    expect(c.groupByDay(bad, from, 1)[0].items).toEqual([]);
  });

  it('handles no events at all', () => {
    expect(c.groupByDay([], from, 1)[0].items).toEqual([]);
    expect(c.groupByDay(null, from, 1)).toHaveLength(1);
  });

  it('orders same-time events by title, so the list never reshuffles', () => {
    const same = [
      timed('B', at(2026, 12, 15, 9, 0), at(2026, 12, 15, 10, 0)),
      timed('A', at(2026, 12, 15, 9, 0), at(2026, 12, 15, 10, 0)),
    ];
    expect(c.groupByDay(same, from, 1)[0].items.map((e) => e.title)).toEqual(['A', 'B']);
  });
});

describe('dayLabel / dayOffset', () => {
  it('reads as a Japanese date with its weekday', () => {
    expect(c.dayLabel(new Date(2026, 11, 15))).toBe('12月15日(火)');
  });

  it('counts whole days regardless of the clock', () => {
    const today = new Date(2026, 11, 15, 23, 59);
    expect(c.dayOffset(new Date(2026, 11, 15, 0, 1), today)).toBe(0);
    expect(c.dayOffset(new Date(2026, 11, 16, 0, 1), today)).toBe(1);
    expect(c.dayOffset(new Date(2026, 11, 14), today)).toBe(-1);
  });

  it('counts across a month boundary', () => {
    expect(c.dayOffset(new Date(2027, 0, 1), new Date(2026, 11, 31))).toBe(1);
  });
});
