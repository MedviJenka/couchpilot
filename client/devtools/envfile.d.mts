// Types for envfile.mjs (the Vite config has no @types/node, so the helper is plain JavaScript).
export function validateSupabase(url: unknown, key: unknown): { url: string; key: string };
export function setKeys(path: string, values: Record<string, string>): void;
export function envMiddleware(envPath: string): (req: unknown, res: unknown) => void;
