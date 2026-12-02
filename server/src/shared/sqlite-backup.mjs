import { closeSync, openSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

export async function backupDatabase(source, filename) {
  // Never open through the application store: that would migrate before backup.
  const db = new DatabaseSync(resolve(source), { readOnly: true });
  const target = resolve(filename);
  try {
    // Reserve exclusively; neither an existing backup nor the source is replaced.
    closeSync(openSync(target, "wx", 0o600));
    try { await backup(db, target); }
    catch (error) {
      unlinkSync(target);
      throw error;
    }
    return target;
  } finally {
    db.close();
  }
}
