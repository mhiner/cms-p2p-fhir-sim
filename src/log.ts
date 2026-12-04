export type LogValue = string | number | boolean | undefined;

export interface LogFields {
  [key: string]: LogValue;
}

export interface Logger {
  info(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

export interface LogEntry {
  ts: string;
  level: "info" | "error";
  message: string;
  fields: LogFields;
}

function line(
  level: LogEntry["level"],
  message: string,
  fields: LogFields,
): string {
  return JSON.stringify({
    ts: new Date().toISOString(),
    level,
    message,
    ...stripUndefined(fields),
  });
}

function stripUndefined(fields: LogFields): LogFields {
  const out: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export function createMemoryLogger(): Logger & { entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  const write = (
    level: LogEntry["level"],
    message: string,
    fields: LogFields = {},
  ) => {
    entries.push({
      ts: new Date().toISOString(),
      level,
      message,
      fields: { ...fields },
    });
  };
  return {
    entries,
    info: (message, fields) => write("info", message, fields),
    error: (message, fields) => write("error", message, fields),
  };
}

export async function createFileLogger(path: string): Promise<Logger> {
  const parent = path.slice(0, path.lastIndexOf("/"));
  if (parent) await Deno.mkdir(parent, { recursive: true });
  const handle = await Deno.open(path, {
    create: true,
    append: true,
    write: true,
  });
  const encoder = new TextEncoder();
  const write = (
    level: LogEntry["level"],
    message: string,
    fields: LogFields = {},
  ) => {
    const encoded = encoder.encode(line(level, message, fields) + "\n");
    console.log(line(level, message, fields));
    handle.writeSync(encoded);
  };
  return {
    info: (message, fields) => write("info", message, fields),
    error: (message, fields) => write("error", message, fields),
  };
}
