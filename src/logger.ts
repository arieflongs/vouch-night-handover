export type LogLevel = 'info' | 'warn' | 'error';

export function logStructured(
  entry: Record<string, unknown>,
  level: LogLevel = 'info',
): void {
  const payload = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    ...entry,
  });

  if (level === 'error') {
    console.error(payload);
  } else if (level === 'warn') {
    console.warn(payload);
  } else {
    console.log(payload);
  }
}
