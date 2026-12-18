import type { GameDeps } from '@snowtogether/game';

/** Everything the HTTP/WebSocket handlers need on top of the game ports. */
export interface ApiDeps extends GameDeps {
  /** HMAC signing key for access tokens (Secrets Manager in AWS). */
  secret: string;
  stage: string;
  /** Exact allowed browser origins for WebSocket $connect; '*' disables the check (local dev). */
  allowedOrigins: string[] | '*';
}

export function originAllowed(deps: Pick<ApiDeps, 'allowedOrigins'>, origin: string | undefined): boolean {
  if (deps.allowedOrigins === '*') return true;
  if (!origin) return false;
  return deps.allowedOrigins.includes(origin.replace(/\/$/, ''));
}
