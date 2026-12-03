import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hashPassword, nicknameParts, replacePassword } from "./auth.mjs";
import { readDataDir } from "./config.mjs";
import { openDatabase, transaction } from "./db.mjs";
import { fail } from "./http.mjs";
import { HttpError } from "../shared/http.mjs";
import { compactRunHistory } from "./run-retention.mjs";
import { backupDatabase } from "../shared/sqlite-backup.mjs";

async function resetPassword(db, nickname) {
  const { nicknameKey } = nicknameParts(nickname);
  const password = randomBytes(24).toString("base64url");
  const passwordHash = await hashPassword(password);
  const current = transaction(db, () => {
    const user = db.prepare("SELECT id, nickname FROM users WHERE nickname_key = ?").get(nicknameKey);
    if (!user) fail("not_found", "没有找到这个昵称");
    replacePassword(db, user.id, passwordHash);
    return user.nickname;
  });
  console.log(`已重置「${current}」的密码并注销会话。新密码：${password}`);
}

export async function runAdmin(args = process.argv.slice(3)) {
  const [action, value] = args;
  if (args.length !== 2 || !value || !["reset-password", "backup", "compact-run-events"].includes(action)) {
    console.error("用法：node index.mjs admin reset-password <昵称> 、admin backup <文件> 或 admin compact-run-events <新备份文件>");
    process.exitCode = 1;
    return;
  }
  let db;
  try {
    process.umask(0o077);
    const directory = readDataDir();
    if (!existsSync(join(directory, "hosted.sqlite"))) fail("not_found", "没有找到 hosted.sqlite 数据文件");
    if (action === "backup") console.log(`已备份到 ${await backupDatabase(join(directory, "hosted.sqlite"), value)}`);
    else if (action === "compact-run-events") {
      const file = join(directory, "hosted.sqlite");
      // Always require a new backup before deleting historical event payloads.
      console.log(`已备份到 ${await backupDatabase(file, value)}`);
      db = new DatabaseSync(file);
      db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON");
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='agent_checkpoints'").get()) fail("not_found", "没有可压缩的 Harness 历史");
      const before = new Date(Date.now() - 30 * 86_400_000).toISOString();
      console.log(JSON.stringify(compactRunHistory(db, { before })));
    } else {
      db = openDatabase(directory);
      await resetPassword(db, value);
    }
  } catch (error) {
    if (error instanceof HttpError) console.error(error.message);
    else if (error.code === "EEXIST") console.error("备份文件已存在，请选择新文件名");
    else console.error("管理命令失败，请检查 COCRAFT_DATA_DIR、目标目录和文件权限");
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}
