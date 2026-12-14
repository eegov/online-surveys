import { responseError, unexpectedResponse } from './errors';

export interface HealthStatus {
  status: 'UP' | 'DOWN';
  database: string;
}

/** Запрашивает состояние сервера. Ответ 503 тоже содержит тело со статусом DOWN. */
export async function fetchHealth(): Promise<HealthStatus> {
  const response = await fetch('/api/health');
  if (response.status !== 200 && response.status !== 503) {
    throw await responseError(response);
  }

  const body = await response.json().catch(() => null);
  const expected = response.status === 200 ? 'UP' : 'DOWN';
  if (body?.status === expected && typeof body.database === 'string' && body.database.trim()) {
    return { status: expected, database: body.database };
  }
  if (response.status === 503) throw await responseError(response);
  throw unexpectedResponse(response.status);
}
