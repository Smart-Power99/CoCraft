import { randomBytes } from "node:crypto";
import { closeSync, existsSync, openSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { hashPassword, nicknameParts, replacePassword } from "./auth.mjs";
import { readDataDir } from "./config.mjs";
import { openDatabase, transaction } from "./db.mjs";
import { fail } from "./http.mjs";
import { HttpError } from "../shared/http.mjs";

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

function backup(db, filename) {
  const target = resolve(filename);
  // VACUUM INTO accepts an empty file. Reserve the name exclusively so an
  // existing backup is never overwritten, even by a second command.
  closeSync(openSync(target, "wx", 0o600));
  try { db.prepare("VACUUM INTO ?").run(target); }
  catch (error) {
    unlinkSync(target);
    throw error;
  }
  console.log(`已备份到 ${target}`);
}

export async function runAdmin(args = process.argv.slice(3)) {
  const [action, value] = args;
  if (args.length !== 2 || !value || !["reset-password", "backup"].includes(action)) {
    console.error("用法：node index.mjs admin reset-password <昵称> 或 admin backup <文件>");
    process.exitCode = 1;
    return;
  }
  let db;
  try {
    process.umask(0o077);
    const directory = readDataDir();
    if (!existsSync(join(directory, "hosted.sqlite"))) fail("not_found", "没有找到 hosted.sqlite 数据文件");
    db = openDatabase(directory);
    if (action === "reset-password") await resetPassword(db, value);
    else backup(db, value);
  } catch (error) {
    if (error instanceof HttpError) console.error(error.message);
    else if (error.code === "EEXIST") console.error("备份文件已存在，请选择新文件名");
    else console.error("管理命令失败，请检查 WE_FAMILY_DATA_DIR、目标目录和文件权限");
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}
