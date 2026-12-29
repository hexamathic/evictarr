/** Addresses, keys and small API helpers for the dev stack (docker-compose.dev.yml). */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const repoRoot = resolve(import.meta.dirname, '../../../..');
export const composeFile = join(repoRoot, 'docker-compose.dev.yml');
export const dataDir = join(repoRoot, '.dev-stack');

/** Fixed keys: the *arr ones are set through env vars in docker-compose.dev.yml. */
export const STACK = {
  plex: { url: 'http://127.0.0.1:7501' },
  tautulli: { url: 'http://127.0.0.1:7502', key: 'evictarrdevtautulli0000000000000' },
  sonarr: { url: 'http://127.0.0.1:7503', key: 'evictarrdevsonarr00000000000000a' },
  radarr: { url: 'http://127.0.0.1:7504', key: 'evictarrdevradarr00000000000000a' },
  'radarr-4k': { url: 'http://127.0.0.1:7505', key: 'evictarrdevradarr4k000000000000a' },
} as const;

/** The server's own token, written to Preferences.xml when it was claimed (PLEX_CLAIM). */
export function plexToken(): string {
  const token = plexClaimedToken();
  if (!token) throw new Error('Plex is not claimed yet (see docs/DEV-STACK.md)');
  return token;
}

export const plexPrefsFile = join(
  dataDir,
  'plex',
  'Library',
  'Application Support',
  'Plex Media Server',
  'Preferences.xml',
);

export function plexClaimedToken(): string | undefined {
  if (!existsSync(plexPrefsFile)) return undefined;
  return /PlexOnlineToken="([^"]+)"/.exec(readFileSync(plexPrefsFile, 'utf8'))?.[1];
}

export function compose(...args: string[]) {
  execFileSync('docker', ['compose', '-f', composeFile, ...args], { stdio: 'inherit' });
}

export async function plex<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${STACK.plex.url}${path}`, {
    ...init,
    headers: { 'X-Plex-Token': plexToken(), Accept: 'application/json', ...init?.headers },
  });
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} plex ${path}: ${res.status}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export async function tautulli<T = unknown>(
  cmd: string,
  params: Record<string, string> = {},
): Promise<T> {
  const q = new URLSearchParams({ apikey: STACK.tautulli.key, cmd, ...params });
  const res = await fetch(`${STACK.tautulli.url}/api/v2?${q}`);
  const body = (await res.json()) as { response: { result: string; message?: string; data: T } };
  if (body.response.result !== 'success')
    throw new Error(`tautulli ${cmd}: ${body.response.message}`);
  return body.response.data;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls `check` every 2 s; throws (never returns quietly) when it is still false at the timeout. */
export async function waitFor(name: string, check: () => Promise<boolean>, timeoutMs = 120_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await check().catch(() => false)) return;
    await sleep(2000);
  }
  throw new Error(`timed out waiting for ${name}`);
}
