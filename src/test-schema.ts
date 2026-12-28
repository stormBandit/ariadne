import schema from '../schema.sql?raw';

// Builds the test database from the real schema.sql, so tests can't drift from
// the tables the app actually uses. Comments are stripped before splitting
// because some of them contain semicolons.
export async function applySchema(db: D1Database) {
  const statements = schema
    .replace(/--.*$/gm, '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const statement of statements) {
    await db.prepare(statement).run();
  }
}
