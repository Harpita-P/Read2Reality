/**
 * EntityRegistry — slug-to-entityId mapping for WonderPages XR interactive objects.
 *
 * # Three distinct identity concepts
 *
 * - **Slug** (`SceneEntity.slug`): a stable semantic identifier for a logical entity,
 *   e.g. `"dragon"`. Two scene entities with slug `"dragon"` represent the *same*
 *   logical entity and cannot be simultaneously active. The registry operates on slugs.
 *
 * - **Label** (`SceneEntity.label`): a human-readable display name, e.g. `"The Dragon"`.
 *   Multiple distinct entities may share the same label (e.g. `"dragon-small"` and
 *   `"dragon-large"` can both display as `"Dragon"`). Labels are never passed to
 *   `resolve()` — the registry never sees them.
 *
 * - **Asset URL** (`SceneEntity.assetUrl`): the 3D model file. Entirely independent of
 *   entity identity; not used by EntityRegistry.
 *
 * # Guarantees
 *
 * - **Stability**: the same slug always resolves to the same entityId across the lifetime
 *   of a session, even after deactivate/activate cycles.
 * - **Uniqueness**: no two simultaneously-active entities share an entityId. When two
 *   distinct slugs sanitize to the same canonical key, the second receives a numeric
 *   suffix (`-2`, `-3`, …).
 * - **Safety**: once an ID is assigned, it stays reserved forever in `reservedIds`. A
 *   deactivated entity's ID is never recycled to a different slug.
 */

// ---------------------------------------------------------------------------
// Public interface
// ---------------------------------------------------------------------------

export interface EntityRegistry {
  /** Returns the entityId for a slug, creating it on first call. */
  resolve(slug: string): string;
  /** Returns all entityIds currently active in the scene. */
  activeIds(): ReadonlySet<string>;
  /** Mark an entity as removed from the scene (preserves slug→id mapping). */
  deactivate(slug: string): void;
  /** Re-activate a previously deactivated entity (returns same entityId). */
  activate(slug: string): void;
}

// ---------------------------------------------------------------------------
// Slug sanitisation
// ---------------------------------------------------------------------------

/**
 * Converts an arbitrary slug string to a canonical lowercase kebab-case key.
 *
 * Algorithm:
 * 1. Lowercase.
 * 2. Replace one or more consecutive non-alphanumeric characters with a single `-`.
 * 3. Strip leading and trailing `-`.
 * 4. If the result is empty, use the fallback `"entity"`.
 *
 * Examples:
 *   `"Dragon"`   → `"dragon"`
 *   `"Red Apple"` → `"red-apple"`
 *   `"  !!  "`  → `"entity"`
 */
function canonicalize(slug: string): string {
  const result = slug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return result.length === 0 ? 'entity' : result;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Creates an isolated EntityRegistry instance. Use `entityRegistry` for the
 * shared singleton; use `createEntityRegistry()` in unit tests for isolation.
 */
export function createEntityRegistry(): EntityRegistry {
  /**
   * Permanent map: originalSlug → assignedId.
   * Never cleared; guarantees stability after deactivate/activate cycles.
   */
  const activationRecord = new Map<string, string>();

  /**
   * IDs of entities currently present in the scene.
   * Manipulated by activate() and deactivate().
   */
  const activeKeys = new Set<string>();

  /**
   * All IDs ever assigned (superset of activeKeys).
   * Prevents a deactivated entity's ID from being claimed by a different slug.
   */
  const reservedIds = new Set<string>();

  function resolve(slug: string): string {
    // Stability: return the previously assigned ID immediately.
    const existing = activationRecord.get(slug);
    if (existing !== undefined) {
      return existing;
    }

    // Derive a collision-free candidate from the canonical key.
    const canonical = canonicalize(slug);
    let candidate = canonical;
    let suffix = 2;
    while (reservedIds.has(candidate)) {
      candidate = `${canonical}-${suffix}`;
      suffix++;
    }

    // Record the assignment permanently and mark the entity as active.
    activationRecord.set(slug, candidate);
    reservedIds.add(candidate);
    activeKeys.add(candidate);

    return candidate;
  }

  function activeIds(): ReadonlySet<string> {
    // Return a snapshot so callers cannot mutate internal state.
    return new Set(activeKeys) as ReadonlySet<string>;
  }

  function deactivate(slug: string): void {
    const id = activationRecord.get(slug);
    if (id !== undefined) {
      activeKeys.delete(id);
    }
    // activationRecord and reservedIds are never touched.
  }

  function activate(slug: string): void {
    const id = activationRecord.get(slug);
    if (id !== undefined) {
      activeKeys.add(id);
    }
    // No-op if the slug has never been resolved (caller should use resolve first).
  }

  return { resolve, activeIds, deactivate, activate };
}

// ---------------------------------------------------------------------------
// Singleton export
// ---------------------------------------------------------------------------

/** Shared singleton instance. Use createEntityRegistry() in tests for isolation. */
export const entityRegistry: EntityRegistry = createEntityRegistry();
