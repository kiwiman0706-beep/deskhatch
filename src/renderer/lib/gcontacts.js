// Pure shaping and searching of Google People API contacts. No DOM, no
// network — loaded as a plain <script> (window.SSGContacts) and by Vitest.
//
// Contacts barely change, so the panel syncs the whole address book once and
// searches it locally. That makes typing instant, costs one API call instead
// of one per keystroke, and means the panel still works offline.
//
// Searching Japanese contacts has two wrinkles worth getting right:
//   - A name stored in kanji is usually typed in kana. People API carries
//     `phoneticFullName` / `phoneticFamilyName` when the contact has them, so
//     those are searched alongside the display name.
//   - Phone numbers are stored and typed with wildly different punctuation
//     (090-1234-5678, 09012345678, +81 90 1234 5678). Digits are compared.
;(function (root) {
  'use strict';

  const str = (v) => (v == null ? '' : String(v));
  const digits = (v) => str(v).replace(/\D+/g, '');

  // Fold a haystack/needle to something comparable: lower case, and full-width
  // ASCII to half-width, since Japanese input produces ９０９０ as often as 9090.
  function fold(v) {
    return str(v)
      .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
      .toLowerCase()
      .trim();
  }

  // Katakana and hiragana are the same sound; a contact filed with one should
  // be found by typing the other.
  function kanaFold(v) {
    return fold(v).replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  }

  // One API person -> what the panel draws and searches.
  function normalizePerson(p) {
    const name = (p && p.names && p.names[0]) || {};
    const org = (p && p.organizations && p.organizations[0]) || {};
    const photo = ((p && p.photos) || []).find((x) => x && x.url && !x.default);
    return {
      id: str(p && p.resourceName),
      name: str(name.displayName) || str(name.unstructuredName) || '',
      phonetic: [name.phoneticFullName, name.phoneticFamilyName, name.phoneticGivenName]
        .filter(Boolean).map(str).join(' '),
      org: [org.name, org.title].filter(Boolean).map(str).join(' / '),
      phones: ((p && p.phoneNumbers) || [])
        .filter((x) => x && x.value)
        .map((x) => ({ label: str(x.formattedType || x.type), value: str(x.value) })),
      emails: ((p && p.emailAddresses) || [])
        .filter((x) => x && x.value)
        .map((x) => ({ label: str(x.formattedType || x.type), value: str(x.value) })),
      photo: photo ? str(photo.url) : '',
    };
  }

  // Drop entries with nothing to show or reach — People returns contacts that
  // are only a photo or an empty shell, and they are noise in a search list.
  function usable(c) {
    return !!(c && (c.name || c.phones.length || c.emails.length));
  }

  function normalizeAll(connections) {
    return (connections || []).map(normalizePerson).filter(usable);
  }

  // Everything about a contact that a query could match, pre-folded once at
  // sync time so a keystroke does not re-fold the whole address book.
  function indexOf(c) {
    return {
      name: kanaFold(c.name),
      phonetic: kanaFold(c.phonetic),
      org: fold(c.org),
      emails: c.emails.map((e) => fold(e.value)),
      phones: c.phones.map((p) => digits(p.value)),
    };
  }

  function withIndex(list) {
    return (list || []).map((c) => ({ ...c, _ix: indexOf(c) }));
  }

  // Rank: a name that starts with the query beats one that merely contains it,
  // which beats a match on something else. Within a rank, by name, so the list
  // never reshuffles between identical searches.
  function score(c, q, qDigits) {
    const ix = c._ix || indexOf(c);
    if (qDigits && qDigits.length >= 3) {
      for (const p of ix.phones) {
        if (p.startsWith(qDigits)) return 1;
        if (p.includes(qDigits)) return 2;
      }
    }
    if (!q) return 0;
    if (ix.name.startsWith(q) || ix.phonetic.startsWith(q)) return 1;
    if (ix.name.includes(q) || ix.phonetic.includes(q)) return 2;
    if (ix.emails.some((e) => e.startsWith(q))) return 3;
    if (ix.emails.some((e) => e.includes(q)) || ix.org.includes(q)) return 4;
    return 0;
  }

  // An empty query lists everyone, so the panel is browsable, not only
  // searchable.
  function search(list, query, limit) {
    const q = kanaFold(query);
    const qd = digits(query);
    const cap = limit == null ? 100 : limit;
    const all = list || [];
    if (!q && !qd) {
      return all.slice().sort(byName).slice(0, cap);
    }
    const hits = [];
    for (const c of all) {
      const s = score(c, q, qd);
      if (s) hits.push({ c, s });
    }
    hits.sort((a, b) => (a.s - b.s) || byName(a.c, b.c));
    return hits.slice(0, cap).map((h) => h.c);
  }

  function byName(a, b) {
    return String(a.name || '').localeCompare(String(b.name || ''), 'ja');
  }

  // The fields to ask People for. Kept narrow: every extra field is more data
  // leaving Google for no gain.
  const PERSON_FIELDS = 'names,emailAddresses,phoneNumbers,organizations,photos';

  const api = {
    fold, kanaFold, digits, normalizePerson, normalizeAll, usable,
    indexOf, withIndex, score, search, byName, PERSON_FIELDS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.SSGContacts = api;
})(typeof window !== 'undefined' ? window : null);
