export enum LogLevel {
  error = 0,
  warn = 1,
  info = 2,
  debug = 3,
}

const configuredLevel = (process.env.NEXT_PUBLIC_LOG_LEVEL || 'info').toLowerCase();
const currentLevel =
  configuredLevel in LogLevel ? LogLevel[configuredLevel as keyof typeof LogLevel] : LogLevel.info;

function formatMessage(level: string, message: string, metadata?: Record<string, unknown>): string {
  const timestamp = new Date().toISOString();

  let metadataStr = '';
  if (metadata) {
    try {
      metadataStr = ` ${JSON.stringify(metadata, (_, v) => (typeof v === 'bigint' ? v.toString() : v))}`;
    } catch {
      metadataStr = ' [Metadata serialization failed]';
    }
  }

  return `${timestamp} [${level.toUpperCase()}]: ${message}${metadataStr}`;
}

export const logger = {
  error: (message: string, metadata?: Record<string, unknown>) => {
    if (currentLevel >= LogLevel.error) {
      console.error(formatMessage('error', message, metadata));
    }
  },
  warn: (message: string, metadata?: Record<string, unknown>) => {
    if (currentLevel >= LogLevel.warn) {
      console.warn(formatMessage('warn', message, metadata));
    }
  },
  info: (message: string, metadata?: Record<string, unknown>) => {
    if (currentLevel >= LogLevel.info) {
      console.log(formatMessage('info', message, metadata));
    }
  },
  debug: (message: string, metadata?: Record<string, unknown>) => {
    if (currentLevel >= LogLevel.debug) {
      console.debug(formatMessage('debug', message, metadata));
    }
  },
};

export default logger;
