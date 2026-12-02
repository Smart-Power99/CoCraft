import { backupDatabase } from "../server/src/shared/sqlite-backup.mjs";

const args = process.argv.slice(2);
if (args.length !== 2 || args.some(value => !value)) {
  console.error("用法：node scripts/backup-database.mjs <源数据库> <新备份文件>");
  process.exitCode = 1;
} else {
  try {
    console.log(`已备份到 ${await backupDatabase(...args)}`);
  } catch (error) {
    console.error(error.code === "EEXIST" ? "备份文件已存在，请选择新文件名"
      : "备份失败，请检查源数据库、目标目录和文件权限");
    process.exitCode = 1;
  }
}
