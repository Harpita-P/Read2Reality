import { describe, expect, it } from 'vitest';
import { createEntityRegistry } from './EntityRegistry';

describe('EntityRegistry', () => {
  it('resolve returns a non-empty string for ordinary and degenerate slugs', () => {
    const registry = createEntityRegistry();
    for (const slug of ['dragon', 'Red Apple', '', '   ', '!!!']) {
      const id = registry.resolve(slug);
      expect(typeof id).toBe('string');
      expect(id.length).toBeGreaterThan(0);
    }
  });

  it('degenerate slugs fall back to "entity" and stay distinct', () => {
    const registry = createEntityRegistry();
    expect(registry.resolve('')).toBe('entity');
    expect(registry.resolve('   ')).toBe('entity-2');
    expect(registry.resolve('!!!')).toBe('entity-3');
  });

  it('resolve returns the same value on repeated calls with the same slug', () => {
    const registry = createEntityRegistry();
    const first = registry.resolve('Dragon');
    expect(registry.resolve('Dragon')).toBe(first);
    expect(registry.resolve('Dragon')).toBe(first);
  });

  it('preserves the assigned ID across deactivate/activate round-trips', () => {
    const registry = createEntityRegistry();
    const id = registry.resolve('dragon');
    registry.deactivate('dragon');
    expect(registry.resolve('dragon')).toBe(id);
    registry.activate('dragon');
    expect(registry.resolve('dragon')).toBe(id);
    expect(registry.activeIds().has(id)).toBe(true);
  });

  it('activeIds reflects only currently active entities', () => {
    const registry = createEntityRegistry();
    expect(registry.activeIds().size).toBe(0);
    const a = registry.resolve('apple');
    const b = registry.resolve('banana');
    expect([...registry.activeIds()].sort()).toEqual([a, b].sort());
    registry.deactivate('apple');
    expect([...registry.activeIds()]).toEqual([b]);
    registry.activate('apple');
    expect([...registry.activeIds()].sort()).toEqual([a, b].sort());
  });

  it('activeIds returns a snapshot that cannot mutate the registry', () => {
    const registry = createEntityRegistry();
    const id = registry.resolve('apple');
    const snapshot = registry.activeIds() as Set<string>;
    snapshot.delete(id);
    snapshot.add('intruder');
    expect([...registry.activeIds()]).toEqual([id]);

    registry.deactivate('apple');
    expect(snapshot.has('intruder')).toBe(true);
    expect(registry.activeIds().size).toBe(0);
  });

  it('never reuses a deactivated entity ID for a different slug', () => {
    const registry = createEntityRegistry();
    const first = registry.resolve('Dragon');
    expect(first).toBe('dragon');
    registry.deactivate('Dragon');

    const second = registry.resolve('dragon');
    expect(second).toBe('dragon-2');

    registry.activate('Dragon');
    expect(registry.resolve('Dragon')).toBe('dragon');
    const active = registry.activeIds();
    expect(active.has('dragon')).toBe(true);
    expect(active.has('dragon-2')).toBe(true);
    expect(active.size).toBe(2);
  });

  it('assigns numeric suffixes when different slugs sanitize to the same key', () => {
    const registry = createEntityRegistry();
    const ids = ['Red Apple', 'red-apple', 'RED  APPLE'].map((s) => registry.resolve(s));
    expect(ids).toEqual(['red-apple', 'red-apple-2', 'red-apple-3']);
    expect(new Set(ids).size).toBe(3);
  });

  it('gives distinct IDs to entities that share a display label', () => {
    const registry = createEntityRegistry();
    const entities = [
      { slug: 'dragon-small', label: 'Dragon' },
      { slug: 'dragon-large', label: 'Dragon' },
    ];
    // Resolve by slug only; labels are never passed to the registry.
    const ids = entities.map((e) => registry.resolve(e.slug));
    expect(new Set(ids).size).toBe(2);
    expect(ids).toEqual(['dragon-small', 'dragon-large']);
  });

  it('deactivate/activate on an unknown slug are no-ops and create no ID', () => {
    const registry = createEntityRegistry();
    expect(() => registry.deactivate('ghost')).not.toThrow();
    expect(() => registry.activate('ghost')).not.toThrow();
    expect(registry.activeIds().size).toBe(0);
    // No ID was reserved: first real resolve gets the unsuffixed key.
    expect(registry.resolve('ghost')).toBe('ghost');
  });

  it('independent registry instances do not share state', () => {
    const a = createEntityRegistry();
    const b = createEntityRegistry();
    a.resolve('dragon');
    expect(b.activeIds().size).toBe(0);
    expect(b.resolve('dragon')).toBe('dragon');
    a.deactivate('dragon');
    expect(b.activeIds().has('dragon')).toBe(true);
  });
});
