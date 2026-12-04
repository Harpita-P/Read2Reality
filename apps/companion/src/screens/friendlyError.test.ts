import { describe, expect, it } from 'vitest';
import { friendlyError } from './friendlyError';
describe('friendlyError', () => {
  it('maps API error kinds to short messages without leaking technical text', () => {
    expect(friendlyError({ kind: 'unavailable', status: 503, message: 'PAGE_READER_UNAVAILABLE key missing' })).toMatchObject({ canRetry: false, suggestText: true });
    expect(friendlyError({ kind: 'rejected', status: 422 })).toMatchObject({ canRetry: true, suggestText: true });
    expect(friendlyError({ status: 413 })).toMatchObject({ canRetry: false });
    const net = friendlyError({ kind: 'network', status: 0, message: 'ECONNREFUSED 127.0.0.1' });
    expect(net.title + net.body).not.toMatch(/ECONN|127/);
    expect(friendlyError(new Error('boom stack')).body).toBe('Please try again.');
    expect(friendlyError(undefined).canRetry).toBe(true);
  });
});
