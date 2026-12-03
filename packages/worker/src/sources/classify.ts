import { createHash } from 'node:crypto';

import type { CheckRecord, FailureType } from '@justreadcomics/shared-node/dist/model/catalog.js';

import { ItemTimeoutError } from '../browser.js';

const isNamed = (err: unknown, ...names: string[]) =>
  err instanceof Error && names.includes(err.name);

/** Sorts an error into the failure log's types. First match wins. */
export const failureTypeOf = (err: unknown): FailureType => {
  const typed = (err as { failureType?: FailureType })?.failureType;
  if (typed) return typed;
  if (err instanceof ItemTimeoutError || isNamed(err, 'TimeoutError', 'AbortError'))
    return 'timeout';
  const message = String((err as Error)?.message ?? err);
  // A protocol timeout is Chrome no longer answering: in practice a renderer killed for memory.
  if (
    isNamed(err, 'ProtocolError') ||
    /Target closed|Session closed|Protocol error|protocolTimeout|Page crashed|Failed to launch|Browser closed|Navigating frame was detached/i.test(
      message
    )
  ) {
    return 'browser_crash';
  }
  if (/waiting for selector|No element found|failed to find element/i.test(message))
    return 'missing_element';
  return 'other';
};

/**
 * Groups repeats of one failure: same service, step, type, and message once the parts that vary
 * per page (URLs, IDs, numbers) are blanked out.
 */
export const signatureOf = (
  service: string,
  step: CheckRecord['step'],
  failureType: FailureType,
  message: string
) => {
  const normalized = message
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<id>')
    .replace(/\d+/g, '<n>')
    .slice(0, 300);
  return createHash('sha1')
    .update(`${service}|${step}|${failureType}|${normalized}`)
    .digest('hex')
    .slice(0, 12);
};
