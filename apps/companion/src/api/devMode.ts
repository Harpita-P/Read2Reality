// Tracks whether the dev-only mock API is active. The mock itself (api/mock.ts) is only ever imported
// behind `import.meta.env.DEV`, so it is not part of production builds.
let active = false;
export const isMockActive = (): boolean => active;
export const setMockActive = (v: boolean): void => { active = v; };
