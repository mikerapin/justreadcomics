import pino from 'pino';

// JSON lines everywhere except local development, so hosts and the failure log can parse them.
const logger = pino({
  level: process.env.PINO_LOG_LEVEL || 'info',
  redact: { paths: ['authorization', 'req.headers.authorization'], censor: '[redacted]' },
  timestamp: pino.stdTimeFunctions.isoTime,
  ...(process.env.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {})
});

export const logFatal = (data: unknown, msg?: string) => logger.fatal(data, msg);
export const logError = (data: unknown, msg?: string) => logger.error(data, msg);
export const logWarn = (data: unknown, msg?: string) => logger.warn(data, msg);
export const logInfo = (data: unknown, msg?: string) => logger.info(data, msg);
