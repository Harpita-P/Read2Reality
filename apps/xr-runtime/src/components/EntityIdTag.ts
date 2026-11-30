import { createComponent, Types } from '@iwsdk/core';

/**
 * Stores the registry-assigned entityId (from EntityRegistry) on the ECS entity.
 */
export const EntityIdTag = createComponent('EntityIdTag', {
  value: { type: Types.String, default: '' },
});
