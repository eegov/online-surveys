export type AttemptLimitChoice =
  { mode: 'once' } | { mode: 'custom'; text: string } | { mode: 'unlimited' };

export function attemptLimitChoice(limit: number | null): AttemptLimitChoice {
  if (limit === null) return { mode: 'unlimited' };
  if (limit === 1) return { mode: 'once' };
  return { mode: 'custom', text: String(limit) };
}

/** null снимает ограничение. undefined означает, что форму пока нельзя отправлять. */
export function readAttemptLimit(choice: AttemptLimitChoice): number | null | undefined {
  if (choice.mode === 'unlimited') return null;
  if (choice.mode === 'once') return 1;
  if (!/^[0-9]+$/.test(choice.text)) return undefined;
  const count = Number(choice.text);
  return count >= 1 && count <= 2_147_483_647 ? count : undefined;
}
