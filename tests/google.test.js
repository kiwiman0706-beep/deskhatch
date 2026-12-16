import { describe, it, expect } from 'vitest';
import crypto from 'crypto';
import g from '../src/main/google.js';

describe('pkce', () => {
  it('produces a verifier RFC 7636 accepts', () => {
    const { verifier } = g.pkce();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(verifier.length).toBeLessThanOrEqual(128);
    // Only the unreserved set; a '+' or '/' would be rejected by Google.
    expect(verifier).toMatch(/^[A-Za-z0-9\-._~]+$/);
  });

  it('derives the challenge as base64url(sha256(verifier))', () => {
    const { verifier, challenge } = g.pkce();
    const want = crypto.createHash('sha256').update(verifier).digest('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(challenge).toBe(want);
  });

  it('is different every time', () => {
    expect(g.pkce().verifier).not.toBe(g.pkce().verifier);
    expect(g.randomState()).not.toBe(g.randomState());
  });
});

describe('authUrl', () => {
  const url = () => new URL(g.authUrl('cid.apps.googleusercontent.com',
    'http://127.0.0.1:5123/callback', g.SCOPES.calendar, 'st8', 'chal'));

  it('asks Google for a code with S256 PKCE', () => {
    const u = url();
    expect(u.origin + u.pathname).toBe(g.AUTH_HOST);
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('code_challenge')).toBe('chal');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('state')).toBe('st8');
  });

  it('asks for offline access, or a restart would mean signing in again', () => {
    expect(url().searchParams.get('access_type')).toBe('offline');
    expect(url().searchParams.get('prompt')).toBe('consent');
  });

  it('sends the scopes space-separated, as the spec requires', () => {
    const u = new URL(g.authUrl('c', 'http://127.0.0.1:1/callback',
      ['https://a/x', 'https://a/y'], 's', 'ch'));
    expect(u.searchParams.get('scope')).toBe('https://a/x https://a/y');
  });

  it('starts read-only: no scope grants writing', () => {
    const all = [...g.SCOPES.calendar, ...g.SCOPES.contacts, ...g.SCOPES.gmail];
    expect(all.every((s) => s.endsWith('.readonly'))).toBe(true);
  });
});

describe('parseCallback', () => {
  it('accepts the redirect it is waiting for', () => {
    expect(g.parseCallback('/callback?code=abc&state=s1', 's1')).toEqual({ code: 'abc' });
  });

  it('refuses a code whose state does not match', () => {
    // Another local process racing the loopback port, or a forged redirect:
    // exchanging this code would bind someone else's account.
    expect(g.parseCallback('/callback?code=abc&state=other', 's1')).toEqual({ error: 'state_mismatch' });
    expect(g.parseCallback('/callback?code=abc', 's1')).toEqual({ error: 'state_mismatch' });
  });

  it('passes through Google\'s own error', () => {
    expect(g.parseCallback('/callback?error=access_denied&state=s1', 's1')).toEqual({ error: 'access_denied' });
  });

  it('reports a callback with neither code nor error', () => {
    expect(g.parseCallback('/callback?state=s1', 's1')).toEqual({ error: 'no_code' });
  });

  it('ignores anything that is not the callback path', () => {
    expect(g.parseCallback('/', 's1')).toBeNull();
    expect(g.parseCallback('/favicon.ico', 's1')).toBeNull();
    expect(g.parseCallback('/callbackish?code=x&state=s1', 's1')).toBeNull();
    expect(g.parseCallback(null, 's1')).toBeNull();
  });
});

describe('isExpired / expiresAtFrom', () => {
  it('treats a missing or unknown expiry as expired', () => {
    expect(g.isExpired(null, 1000)).toBe(true);
    expect(g.isExpired({}, 1000)).toBe(true);
  });

  it('refreshes a little early so a request never races the expiry', () => {
    const tok = { expiresAt: 100000 };
    expect(g.isExpired(tok, 100000 - 61000)).toBe(false);
    expect(g.isExpired(tok, 100000 - 59000)).toBe(true);  // inside the skew
    expect(g.isExpired(tok, 100001)).toBe(true);
  });

  it('turns expires_in seconds into an absolute moment', () => {
    expect(g.expiresAtFrom(3600, 1000)).toBe(1000 + 3600000);
    expect(g.expiresAtFrom('3600', 1000)).toBe(1000 + 3600000);
  });

  it('reports an unusable expires_in as 0, which reads as expired', () => {
    expect(g.expiresAtFrom(undefined, 1000)).toBe(0);
    expect(g.expiresAtFrom(-5, 1000)).toBe(0);
    expect(g.expiresAtFrom('soon', 1000)).toBe(0);
    expect(g.isExpired({ expiresAt: 0 }, 1000)).toBe(true);
  });
});

describe('apiUrl', () => {
  it('builds a URL under the service it names', () => {
    expect(g.apiUrl('calendar', '/calendars/primary/events', { maxResults: 10 }))
      .toBe('https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=10');
    expect(g.apiUrl('people', '/people:searchContacts'))
      .toBe('https://people.googleapis.com/v1/people:searchContacts');
  });

  it('refuses a service it does not know', () => {
    expect(g.apiUrl('drive', '/files')).toBeNull();
    expect(g.apiUrl('', '/x')).toBeNull();
  });

  it('refuses a path that tries to leave the service', () => {
    // A panel asks for a path, never a URL. None of these may become a fetch.
    expect(g.apiUrl('calendar', 'https://evil.example/x')).toBeNull();
    expect(g.apiUrl('calendar', '//evil.example/x')).toBeNull();
    expect(g.apiUrl('calendar', '/../../evil')).toBeNull();
    expect(g.apiUrl('calendar', 'file:///etc/passwd')).toBeNull();
    expect(g.apiUrl('calendar', 'events')).toBeNull();   // must be rooted
    expect(g.apiUrl('calendar', '')).toBeNull();
  });

  it('percent-encodes parameters rather than letting them add their own', () => {
    const u = g.apiUrl('calendar', '/x', { q: 'a&b=c', timeMin: '2026-01-01T00:00:00Z' });
    expect(u).toContain('q=a%26b%3Dc');
    expect(new URL(u).searchParams.get('q')).toBe('a&b=c');
  });
});

describe('friendlyError', () => {
  it('surfaces Google\'s own message', () => {
    expect(g.friendlyError(403, '{"error":{"message":"Calendar usage limits exceeded."}}'))
      .toBe('Calendar usage limits exceeded.');
  });

  it('falls back to something meaningful per status', () => {
    expect(g.friendlyError(401, 'not json')).toBe('unauthorized');
    expect(g.friendlyError(429, '')).toBe('rate limited');
    expect(g.friendlyError(500, '')).toBe('HTTP 500');
  });

  it('never returns a non-string, whatever the body is', () => {
    for (const body of ['{"error":{"message":{"nested":1}}}', '{"error":123}', null, undefined, '[]']) {
      expect(typeof g.friendlyError(400, body)).toBe('string');
    }
  });
});

describe('scopesFor', () => {
  it('takes one name or several', () => {
    expect(g.scopesFor('calendar')).toEqual(g.SCOPES.calendar);
    expect(g.scopesFor(['calendar', 'contacts']))
      .toEqual([...g.SCOPES.calendar, ...g.SCOPES.contacts]);
  });

  it('de-duplicates, so a repeated name does not repeat the scope', () => {
    expect(g.scopesFor(['calendar', 'calendar'])).toEqual(g.SCOPES.calendar);
  });

  it('ignores a name it does not know rather than asking for nothing', () => {
    expect(g.scopesFor(['calendar', 'nope'])).toEqual(g.SCOPES.calendar);
    expect(g.scopesFor('nope')).toEqual(g.SCOPES.calendar);
    expect(g.scopesFor([])).toEqual(g.SCOPES.calendar);
  });
});
