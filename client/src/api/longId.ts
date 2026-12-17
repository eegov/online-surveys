export function isLongId(id: unknown): id is number | string {
  if (typeof id === 'number') return Number.isSafeInteger(id) && id > 0;
  return typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n;
}

// JSON.parse передаёт исходную запись числа до округления в Number.
// Без неё небезопасное число отклонит isLongId.
export function exactId(key: string, value: unknown, context?: { source?: string }): unknown {
  if (key !== 'id' || typeof value !== 'number') return value;
  if (context?.source && !isLongId(context.source)) return null;
  return Number.isSafeInteger(value) ? value : context?.source;
}
