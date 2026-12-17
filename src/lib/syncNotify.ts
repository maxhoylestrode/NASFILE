import { EventEmitter } from 'events';
import { Client } from 'pg';
import { config } from '../config';
import { logger } from '../logger';

/**
 * Wakes long-polling sync clients the moment something changes. The
 * change-feed triggers (migration 009) call pg_notify('sync_changes',
 * owner_id); one dedicated LISTEN connection per server process fans that
 * out to waiting requests. If the connection drops it reconnects with
 * backoff, and waiters still time out normally, so a lost notification
 * costs at most one poll interval, never correctness: clients always
 * re-read the feed from their cursor.
 */
const bus = new EventEmitter();
bus.setMaxListeners(0); // one listener per waiting request

let client: Client | null = null;
let starting = false;
let retryMs = 1000;
let stopped = false;

async function connect() {
  if (client || starting || stopped) return;
  starting = true;
  const c = new Client({ connectionString: config.DATABASE_URL });
  try {
    await c.connect();
    c.on('notification', (msg) => {
      if (msg.channel === 'sync_changes' && msg.payload) bus.emit(msg.payload);
    });
    const reset = (err?: Error) => {
      if (err) logger.warn({ err }, 'sync notify connection lost, reconnecting');
      if (client === c) client = null;
      if (stopped) return;
      c.removeAllListeners();
      c.end().catch(() => undefined);
      setTimeout(() => void connect(), retryMs);
      retryMs = Math.min(retryMs * 2, 30_000);
    };
    c.on('error', reset);
    c.on('end', () => reset());
    await c.query('LISTEN sync_changes');
    client = c;
    retryMs = 1000;
  } catch (err) {
    logger.warn({ err }, 'sync notify connect failed, retrying');
    c.end().catch(() => undefined);
    setTimeout(() => void connect(), retryMs);
    retryMs = Math.min(retryMs * 2, 30_000);
  } finally {
    starting = false;
  }
}

/** Resolves when `ownerId` has a change, or after `ms`, whichever is first. */
export function waitForChange(ownerId: string, ms: number, signal?: { aborted: boolean; onAbort: (fn: () => void) => void }): Promise<void> {
  void connect();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      bus.off(ownerId, finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    bus.on(ownerId, finish);
    signal?.onAbort(finish);
  });
}

/** For tests/shutdown. */
export async function closeSyncNotify() {
  stopped = true;
  const c = client;
  client = null;
  if (c) {
    c.removeAllListeners();
    await c.end().catch(() => undefined);
  }
}
