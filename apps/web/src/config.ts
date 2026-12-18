/**
 * Runtime configuration. Precedence:
 *   1. /config.json written by the CDK deployment (no rebuild needed)
 *   2. VITE_HTTP_URL / VITE_WS_URL build-time env (e.g. Amplify Hosting)
 *   3. same-origin defaults (/api + /ws) — the local dev proxy
 */
export interface RumConfig {
  applicationId: string;
  identityPoolId: string;
  guestRoleArn: string;
  region: string;
  endpoint: string;
}

export interface RuntimeConfig {
  httpUrl: string;
  wsUrl: string;
  stage: string;
  region?: string;
  rum?: RumConfig;
}

function defaults(): RuntimeConfig {
  const env = import.meta.env;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return {
    httpUrl: (env.VITE_HTTP_URL as string | undefined)?.replace(/\/$/, '') || '/api',
    wsUrl: (env.VITE_WS_URL as string | undefined) || `${proto}//${location.host}/ws`,
    stage: (env.VITE_STAGE as string | undefined) || (env.DEV ? 'local' : 'web'),
  };
}

export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  const base = defaults();
  try {
    const res = await fetch('/config.json', { cache: 'no-store' });
    if (res.ok && (res.headers.get('content-type') ?? '').includes('json')) {
      const j = (await res.json()) as Partial<RuntimeConfig>;
      if (j.httpUrl && j.wsUrl) return { ...base, ...j, httpUrl: j.httpUrl.replace(/\/$/, '') };
    }
  } catch {
    /* fall through to defaults */
  }
  return base;
}

/** Optional CloudWatch RUM (real-user performance + error monitoring), loaded lazily. */
export async function startRum(cfg: RuntimeConfig): Promise<void> {
  if (!cfg.rum) return;
  try {
    const { AwsRum } = await import('aws-rum-web');
    new AwsRum(cfg.rum.applicationId, '1.0.0', cfg.rum.region, {
      sessionSampleRate: 1,
      identityPoolId: cfg.rum.identityPoolId,
      guestRoleArn: cfg.rum.guestRoleArn,
      endpoint: cfg.rum.endpoint,
      telemetries: ['performance', 'errors', 'http'],
      allowCookies: false,
      enableXRay: false,
    });
  } catch (err) {
    console.warn('RUM disabled', err);
  }
}
