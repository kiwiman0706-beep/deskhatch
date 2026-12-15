// Pure shaping of Google Calendar events for a narrow drawer. No DOM, no
// network — loaded as a plain <script> (window.SSGCal) and required by Vitest.
//
// Two things in the Calendar API catch people out, and both are handled here:
//
//   1. An event is either timed (`start.dateTime`, an RFC 3339 instant) or
//      all-day (`start.date`, a bare calendar date with no zone). Reading a
//      bare date with `new Date('2026-12-15')` parses it as UTC, which lands
//      on the previous day for anyone west of Greenwich. All-day dates are
//      therefore parsed field by field, in local time.
//   2. An all-day event's `end.date` is EXCLUSIVE. A one-day event on the 15th
//      ends on the 16th. Treating that as inclusive makes every all-day event
//      look a day longer than it is.
;(function (root) {
  'use strict';

  const pad2 = (n) => (n < 10 ? '0' + n : String(n));

  function isAllDay(ev) {
    return !!(ev && ev.start && ev.start.date && !ev.start.dateTime);
  }

  // Parse a bare 'YYYY-MM-DD' as local midnight, never as UTC.
  function parseDateOnly(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  function startOf(ev) {
    if (!ev || !ev.start) return null;
    if (ev.start.date) return parseDateOnly(ev.start.date);
    const d = new Date(ev.start.dateTime);
    return isNaN(d.getTime()) ? null : d;
  }

  function endOf(ev) {
    if (!ev || !ev.end) return null;
    if (ev.end.date) {
      // Exclusive: step back a day so the value means "the last day it covers".
      const d = parseDateOnly(ev.end.date);
      if (!d) return null;
      d.setDate(d.getDate() - 1);
      return d;
    }
    const d = new Date(ev.end.dateTime);
    return isNaN(d.getTime()) ? null : d;
  }

  // 'YYYY-MM-DD' in LOCAL time — the key a day column is grouped by.
  function dayKey(d) {
    if (!d || isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function hhmm(d) {
    if (!d || isNaN(d.getTime())) return '';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function addDays(d, n) {
    const out = new Date(d.getTime());
    out.setDate(out.getDate() + n);
    return out;
  }

  // The window to ask the API for: local midnight to local midnight, as the
  // instants the API wants. Sending a bare date would be read as UTC.
  function dayRange(d, days) {
    const from = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const to = addDays(from, Math.max(1, days == null ? 1 : days));
    return { timeMin: from.toISOString(), timeMax: to.toISOString() };
  }

  // Flatten one API event into what the panel draws.
  function normalize(ev, calendar) {
    const start = startOf(ev);
    const end = endOf(ev);
    const allDay = isAllDay(ev);
    return {
      id: (ev && ev.id) || '',
      title: (ev && ev.summary) || '(タイトルなし)',
      allDay,
      start,
      end,
      time: allDay ? '' : hhmm(start),
      endTime: allDay ? '' : hhmm(end),
      location: (ev && ev.location) || '',
      meet: (ev && ev.hangoutLink) || '',
      link: (ev && ev.htmlLink) || '',
      calendar: calendar || '',
      color: (ev && ev.__color) || '',
    };
  }

  // Does an (already normalized) event touch this day?
  function onDay(e, key) {
    if (!e || !e.start) return false;
    const from = dayKey(e.start);
    const to = e.end ? dayKey(e.end) : from;
    return key >= from && key <= to;
  }

  // Group into day columns, dropping cancelled events and anything unparseable.
  // Within a day: all-day first, then by start time, then by title, so the
  // order never depends on what the API happened to return first.
  function groupByDay(events, fromDate, days) {
    const list = [];
    for (const ev of events || []) {
      if (!ev || ev.status === 'cancelled') continue;
      const e = normalize(ev, ev.__calendar);
      if (!e.start) continue;
      list.push(e);
    }
    const out = [];
    const n = Math.max(1, days == null ? 1 : days);
    for (let i = 0; i < n; i++) {
      const d = addDays(new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate()), i);
      const key = dayKey(d);
      const items = list.filter((e) => onDay(e, key));
      items.sort((a, b) => {
        if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
        if (!a.allDay && !b.allDay) {
          const t = a.start - b.start;
          if (t) return t;
        }
        return String(a.title).localeCompare(String(b.title), 'ja');
      });
      out.push({ key, date: d, items });
    }
    return out;
  }

  // "12月15日(月)" — the heading a Japanese-locale user expects. `names` lets
  // the caller pass localized weekday letters.
  function dayLabel(d, names) {
    if (!d || isNaN(d.getTime())) return '';
    const wd = (names && names.length === 7) ? names : ['日', '月', '火', '水', '木', '金', '土'];
    return (d.getMonth() + 1) + '月' + d.getDate() + '日(' + wd[d.getDay()] + ')';
  }

  // 0 for the same day as `today`, 1 for tomorrow, -1 for yesterday.
  function dayOffset(d, today) {
    const a = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const b = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    return Math.round((a - b) / 86400000);
  }

  const api = {
    isAllDay, parseDateOnly, startOf, endOf, dayKey, hhmm, addDays, dayRange,
    normalize, onDay, groupByDay, dayLabel, dayOffset,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.SSGCal = api;
})(typeof window !== 'undefined' ? window : null);
