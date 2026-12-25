import Dexie, { type Table } from 'dexie';
import type { TelemetryPoint } from '../shared/types';

export interface QueuedTelemetryChunk {
  id?: number;
  survey_id: string;
  road_code: string;
  points: TelemetryPoint[];
  created_at: string;
  retries: number;
  last_error?: string;
}

class MotoSurveyOfflineDb extends Dexie {
  telemetryQueue!: Table<QueuedTelemetryChunk, number>;

  constructor() {
    super('MotoSurveyDRDA_Offline');
    this.version(1).stores({
      telemetryQueue: '++id, survey_id, created_at',
    });
  }
}

export const offlineDb = new MotoSurveyOfflineDb();

export async function enqueueTelemetryChunk(
  surveyId: string,
  roadCode: string,
  points: TelemetryPoint[]
): Promise<number> {
  return offlineDb.telemetryQueue.add({
    survey_id: surveyId,
    road_code: roadCode,
    points,
    created_at: new Date().toISOString(),
    retries: 0,
  });
}

export async function getQueuedChunks(): Promise<QueuedTelemetryChunk[]> {
  return offlineDb.telemetryQueue.orderBy('created_at').toArray();
}

export async function flushTelemetryQueue(
  token: string | null
): Promise<{ synced: number; failed: number }> {
  if (!navigator.onLine || !token) return { synced: 0, failed: 0 };
  const pending = await getQueuedChunks();
  let synced = 0;
  let failed = 0;

  for (const chunk of pending) {
    try {
      const res = await fetch(`/api/surveys/${encodeURIComponent(chunk.survey_id)}/telemetry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ points: chunk.points }),
      });
      if (res.ok && chunk.id != null) {
        await offlineDb.telemetryQueue.delete(chunk.id);
        synced += 1;
      } else {
        failed += 1;
        if (chunk.id != null) {
          const msg = await res.text().catch(() => 'Sync failed');
          await offlineDb.telemetryQueue.update(chunk.id, {
            retries: chunk.retries + 1,
            last_error: msg.slice(0, 120),
          });
        }
      }
    } catch (err) {
      failed += 1;
      if (chunk.id != null) {
        await offlineDb.telemetryQueue.update(chunk.id, {
          retries: chunk.retries + 1,
          last_error: err instanceof Error ? err.message : 'Network error',
        });
      }
    }
  }
  return { synced, failed };
}
