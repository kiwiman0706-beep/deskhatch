import { describe, it, expect } from 'vitest';
import gc from '../src/renderer/lib/gcontacts.js';

const person = (over) => ({
  resourceName: 'people/1',
  names: [{ displayName: '山田 太郎', phoneticFullName: 'ヤマダ タロウ' }],
  phoneNumbers: [{ value: '090-1234-5678', formattedType: '携帯' }],
  emailAddresses: [{ value: 'yamada@example.com', formattedType: '仕事' }],
  ...over,
});

describe('normalizePerson', () => {
  it('pulls out what the panel shows', () => {
    const c = gc.normalizePerson(person());
    expect(c.name).toBe('山田 太郎');
    expect(c.phonetic).toBe('ヤマダ タロウ');
    expect(c.phones).toEqual([{ label: '携帯', value: '090-1234-5678' }]);
    expect(c.emails).toEqual([{ label: '仕事', value: 'yamada@example.com' }]);
  });

  it('falls back to the unstructured name', () => {
    expect(gc.normalizePerson({ names: [{ unstructuredName: 'Acme Corp' }] }).name).toBe('Acme Corp');
  });

  it('ignores the default silhouette photo', () => {
    expect(gc.normalizePerson({ photos: [{ url: 'u', default: true }] }).photo).toBe('');
    expect(gc.normalizePerson({ photos: [{ url: 'u' }] }).photo).toBe('u');
  });

  it('survives a person with nothing in it', () => {
    const c = gc.normalizePerson({});
    expect(c.name).toBe('');
    expect(c.phones).toEqual([]);
    expect(() => gc.normalizePerson(null)).not.toThrow();
  });

  it('drops phone/email entries that carry no value', () => {
    const c = gc.normalizePerson({ phoneNumbers: [{ formattedType: '携帯' }, { value: '03-1111' }] });
    expect(c.phones).toEqual([{ label: '', value: '03-1111' }]);
  });
});

describe('normalizeAll / usable', () => {
  it('drops contacts with nothing to show or reach', () => {
    // People returns shells that are only a photo; they are noise in a list.
    const list = gc.normalizeAll([person(), { resourceName: 'people/2' }, { photos: [{ url: 'u' }] }]);
    expect(list).toHaveLength(1);
  });
});

describe('fold / kanaFold', () => {
  it('folds full-width ASCII to half-width', () => {
    expect(gc.fold('ＡＢＣ１２３')).toBe('abc123');
  });

  it('treats katakana and hiragana as the same sound', () => {
    // A contact filed as ヤマダ must be found by typing やまだ.
    expect(gc.kanaFold('ヤマダ')).toBe(gc.kanaFold('やまだ'));
  });

  it('keeps kanji alone', () => {
    expect(gc.kanaFold('山田')).toBe('山田');
  });
});

describe('search', () => {
  const raw = [
    person(),
    person({
      resourceName: 'people/2',
      names: [{ displayName: '鈴木 花子', phoneticFullName: 'スズキ ハナコ' }],
      phoneNumbers: [{ value: '+81 3 9876 5432' }],
      emailAddresses: [{ value: 'suzuki@example.jp' }],
    }),
    person({
      resourceName: 'people/3',
      names: [{ displayName: 'Acme Corp' }],
      organizations: [{ name: 'Acme', title: '営業' }],
      phoneNumbers: [],
      emailAddresses: [{ value: 'info@acme.test' }],
    }),
  ];
  const list = gc.withIndex(gc.normalizeAll(raw));
  const names = (q) => gc.search(list, q).map((c) => c.name);

  it('lists everyone for an empty query, so it is browsable', () => {
    expect(names('')).toHaveLength(3);
    expect(names('   ')).toHaveLength(3);
  });

  it('finds a kanji name', () => {
    expect(names('山田')).toEqual(['山田 太郎']);
  });

  it('finds a kanji-filed contact by typing kana', () => {
    // The whole point of carrying phoneticFullName.
    expect(names('やまだ')).toEqual(['山田 太郎']);
    expect(names('ヤマダ')).toEqual(['山田 太郎']);
  });

  it('finds a contact by phone, however the number is punctuated', () => {
    expect(names('09012345678')).toEqual(['山田 太郎']);
    expect(names('090-1234')).toEqual(['山田 太郎']);
    expect(names('9876')).toEqual(['鈴木 花子']);   // matches mid-number
  });

  it('does not treat one or two digits as a phone search', () => {
    // Otherwise typing "1" would drag in every number containing a 1.
    expect(names('09')).toEqual([]);
  });

  it('finds by email and by organisation', () => {
    expect(names('suzuki@')).toEqual(['鈴木 花子']);
    expect(names('acme')).toContain('Acme Corp');
  });

  it('ranks a prefix match above a mid-string one', () => {
    const l = gc.withIndex(gc.normalizeAll([
      person({ resourceName: 'a', names: [{ displayName: '田中 一郎' }] }),
      person({ resourceName: 'b', names: [{ displayName: '山田 太郎' }] }),
    ]));
    // '田' starts 田中 and sits inside 山田, so 田中 comes first.
    expect(gc.search(l, '田').map((c) => c.name)).toEqual(['田中 一郎', '山田 太郎']);
  });

  it('orders equal matches by name, so the list never reshuffles', () => {
    const l = gc.withIndex(gc.normalizeAll([
      person({ resourceName: 'b', names: [{ displayName: 'Bravo' }] }),
      person({ resourceName: 'a', names: [{ displayName: 'Alpha' }] }),
    ]));
    expect(gc.search(l, '').map((c) => c.name)).toEqual(['Alpha', 'Bravo']);
  });

  it('returns nothing for a query that matches nothing', () => {
    expect(names('ぜんぜんいない')).toEqual([]);
  });

  it('caps the result list', () => {
    const many = gc.withIndex(gc.normalizeAll(
      Array.from({ length: 50 }, (_, i) => person({ resourceName: 'p' + i, names: [{ displayName: 'N' + i }] }))
    ));
    expect(gc.search(many, '', 10)).toHaveLength(10);
    expect(gc.search(many, 'N', 5)).toHaveLength(5);
  });

  it('handles an empty or missing address book', () => {
    expect(gc.search([], 'x')).toEqual([]);
    expect(gc.search(null, 'x')).toEqual([]);
    expect(gc.search(null, '')).toEqual([]);
  });

  it('works on contacts that were never indexed', () => {
    // score() falls back to indexing on the fly, so a cache written by an
    // older build still searches rather than silently matching nothing.
    const bare = gc.normalizeAll(raw);
    expect(gc.search(bare, '山田').map((c) => c.name)).toEqual(['山田 太郎']);
  });
});
