import { getLogFilePath, logMessage, type BackendLogLevel } from "./backend";

export type LogLevel = BackendLogLevel;

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  error: 1,
  warning: 2,
  info: 3,
  debug: 4,
};

export function getDefaultMinLogLevel(isProd: boolean = Boolean(import.meta.env?.PROD)): LogLevel {
  return isProd ? "info" : "debug";
}

export function shouldLog(level: LogLevel, minLevel: LogLevel): boolean {
  return LEVEL_PRIORITY[level] <= LEVEL_PRIORITY[minLevel];
}

export interface LogWriter {
  write: (level: LogLevel, source: string, message: string, details?: string) => Promise<void> | void;
  consoleLog?: (level: LogLevel, formatted: string, details?: string) => void;
}

export interface AppLogger {
  getMinLevel: () => LogLevel;
  error: (source: string, message: string, details?: unknown) => void;
  warn: (source: string, message: string, details?: unknown) => void;
  info: (source: string, message: string, details?: unknown) => void;
  debug: (source: string, message: string, details?: unknown) => void;
  getLogFilePath: () => Promise<string | null>;
  installGlobalErrorHandlers: () => void;
}

function formatDetails(details: unknown): string | undefined {
  if (details === undefined || details === null) {
    return undefined;
  }
  if (details instanceof Error) {
    return details.stack ? `${details.message} | ${details.stack}` : details.message;
  }
  if (typeof details === "string") {
    return details;
  }
  try {
    return JSON.stringify(details);
  } catch {
    return String(details);
  }
}

function defaultConsoleLog(level: LogLevel, formatted: string, details?: string): void {
  const full = details ? `${formatted} | ${details}` : formatted;
  switch (level) {
    case "error":
      console.error(full);
      break;
    case "warning":
      console.warn(full);
      break;
    case "info":
      console.info(full);
      break;
    case "debug":
      console.debug(full);
      break;
  }
}

export function createLogger(options?: {
  minLevel?: LogLevel;
  writer?: LogWriter;
}): AppLogger {
  const minLevel = options?.minLevel ?? getDefaultMinLogLevel();
  const writer: LogWriter = options?.writer ?? {
    write: (level, source, message, details) => logMessage(level, source, message, details),
    consoleLog: defaultConsoleLog,
  };

  let globalHandlersInstalled = false;

  const emit = (level: LogLevel, source: string, message: string, rawDetails?: unknown): void => {
    if (!shouldLog(level, minLevel)) {
      return;
    }
    const details = formatDetails(rawDetails);
    const formatted = `[PhysPy] [${level.toUpperCase()}] [${source}] ${message}`;
    writer.consoleLog?.(level, formatted, details);
    Promise.resolve(writer.write(level, source, message, details)).catch(() => {
      // Never throw from logging
    });
  };

  return {
    getMinLevel: () => minLevel,
    error: (source, message, details) => emit("error", source, message, details),
    warn: (source, message, details) => emit("warning", source, message, details),
    info: (source, message, details) => emit("info", source, message, details),
    debug: (source, message, details) => emit("debug", source, message, details),
    getLogFilePath: () => getLogFilePath(),
    installGlobalErrorHandlers: () => {
      if (globalHandlersInstalled || typeof window === "undefined") {
        return;
      }
      globalHandlersInstalled = true;
      window.addEventListener("error", (event) => {
        emit(
          "error",
          "window",
          event.message || "Uncaught error",
          event.error ?? `${event.filename}:${event.lineno}:${event.colno}`,
        );
      });
      window.addEventListener("unhandledrejection", (event) => {
        emit("error", "window", "Unhandled promise rejection", event.reason);
      });
    },
  };
}

export const logger: AppLogger = createLogger();
