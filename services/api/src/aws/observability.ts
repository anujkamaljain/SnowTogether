/**
 * Powertools adapters for the game's Logger / Metrics ports.
 * Logs: structured JSON with Lambda context. Metrics: CloudWatch EMF in the
 * `SnowTogether` namespace with two fixed, low-cardinality dimensions
 * (service, stage), flushed once at the end of every invocation.
 */
import { Logger as PowertoolsLogger } from '@aws-lambda-powertools/logger';
import { MetricUnit, Metrics as PowertoolsMetrics } from '@aws-lambda-powertools/metrics';
import type { Logger, MetricName, Metrics } from '@snowtogether/game';
import type { Context } from 'aws-lambda';
import { stageFromEnv } from './config';
import { METRICS } from './schema';

export class PowertoolsLoggerAdapter implements Logger {
  constructor(readonly logger: PowertoolsLogger) {}
  debug(msg: string, data?: Record<string, unknown>): void {
    if (data) this.logger.debug(msg, data);
    else this.logger.debug(msg);
  }
  info(msg: string, data?: Record<string, unknown>): void {
    if (data) this.logger.info(msg, data);
    else this.logger.info(msg);
  }
  warn(msg: string, data?: Record<string, unknown>): void {
    if (data) this.logger.warn(msg, data);
    else this.logger.warn(msg);
  }
  error(msg: string, data?: Record<string, unknown>): void {
    if (data) this.logger.error(msg, data);
    else this.logger.error(msg);
  }
}

export class PowertoolsMetricsAdapter implements Metrics {
  constructor(readonly metrics: PowertoolsMetrics) {}
  count(name: MetricName, value = 1): void {
    this.metrics.addMetric(name, MetricUnit.Count, value);
  }
}

export interface Observability {
  log: PowertoolsLoggerAdapter;
  metrics: PowertoolsMetricsAdapter;
}

/** One per container (module scope); `fn` labels the Lambda in log lines, never in metric dimensions. */
export function createObservability(fn: 'http' | 'ws' | 'timer' | 'festival', stage = stageFromEnv()): Observability {
  const logger = new PowertoolsLogger({ serviceName: METRICS.service, persistentKeys: { stage, fn } });
  const metrics = new PowertoolsMetrics({
    namespace: METRICS.namespace,
    serviceName: METRICS.service,
    defaultDimensions: { stage },
  });
  return { log: new PowertoolsLoggerAdapter(logger), metrics: new PowertoolsMetricsAdapter(metrics) };
}

/** Publish whatever the invocation recorded (no-op, and no "empty metrics" warning, when nothing was). */
export function flushMetrics(obs: Observability): void {
  if (obs.metrics.metrics.hasStoredMetrics()) obs.metrics.metrics.publishStoredMetrics();
}

/** Wrap one invocation: Lambda context + per-invocation keys on every log line, metrics flushed at the end. */
export async function instrument<T>(
  obs: Observability,
  context: Context | undefined,
  keys: Record<string, string | number | boolean | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  if (context) obs.log.logger.addContext(context);
  const defined = Object.fromEntries(Object.entries(keys).filter(([, v]) => v !== undefined));
  obs.log.logger.appendKeys(defined);
  try {
    return await fn();
  } finally {
    try {
      flushMetrics(obs);
    } catch (err) {
      obs.log.warn('metrics flush failed', { err: String(err) });
    }
    obs.log.logger.resetKeys();
  }
}
