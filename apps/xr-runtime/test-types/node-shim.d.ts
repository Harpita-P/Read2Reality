// Test-typecheck only (see tsconfig.test.json). @types/node is not installed
// and no new dependencies are allowed, so declare just what tests use.
declare module 'node:fs' {
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string): {
    subarray(start: number, end: number): { toString(encoding: string): string };
  };
}
declare module 'node:path' {
  export function resolve(...segments: string[]): string;
}
declare const __dirname: string;
