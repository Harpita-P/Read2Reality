import { useSyncExternalStore } from 'react';
import { pairing } from './client';
export const usePairing = () => useSyncExternalStore(pairing.subscribe, pairing.getState);
