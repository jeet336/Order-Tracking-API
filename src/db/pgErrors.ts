/** Postgres SQLSTATE codes we react to. */
export const PG_UNIQUE_VIOLATION = '23505';

interface PgError {
  code?: string;
  constraint?: string;
}

/** True if `err` is a unique-constraint violation on the named constraint. */
export function isUniqueViolation(err: unknown, constraint: string): boolean {
  const e = err as PgError | null;
  return e?.code === PG_UNIQUE_VIOLATION && e.constraint === constraint;
}
