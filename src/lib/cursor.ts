import { z } from 'zod';

/**
 * Keyset pagination cursor: the (created_at, id) of the last row on the page,
 * as an opaque base64url string so clients don't build or depend on its contents.
 *
 * created_at is carried as TEXT with MICROSECONDS, straight from Postgres.
 * A JS Date only holds milliseconds: round-tripping through Date would turn
 * 12:00:00.123456 into 12:00:00.123000, and `(created_at, id) < cursor` would then
 * skip rows created in the same millisecond. See LEARNING_NOTES.md, Phase 4.
 */
export interface Cursor {
  createdAt: string; // e.g. 2026-12-08T06:52:00.123456Z
  id: string;
}

const CursorSchema = z.strictObject({
  t: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  id: z.uuid(),
});

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify({ t: cursor.createdAt, id: cursor.id })).toString('base64url');
}

/** Returns null for anything that isn't a cursor this API produced. */
export function decodeCursor(raw: string): Cursor | null {
  try {
    const parsed = CursorSchema.safeParse(
      JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')),
    );
    return parsed.success ? { createdAt: parsed.data.t, id: parsed.data.id } : null;
  } catch {
    return null; // not base64 / not JSON
  }
}
