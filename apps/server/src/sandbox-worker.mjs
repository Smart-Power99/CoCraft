// Run only via sandbox.ts. The shell gets an ephemeral memory FS and no host environment.
import { stdin, stdout } from "node:process";
const { Bash } = await import(process.argv[2]);
let input = "";
stdin.setEncoding("utf8");
for await (const part of stdin) input += part;
const { command, files } = JSON.parse(input);
const bash = new Bash({
  cwd: "/work",
  files,
  env: {},
  python: false,
  javascript: false,
  commands: [
    "cat",
    "ls",
    "find",
    "grep",
    "wc",
    "sort",
    "uniq",
    "cut",
    "head",
    "tail",
    "tr",
    "sed",
    "awk",
    "jq",
    "diff",
    "pwd",
    "printf",
    "echo",
    "date",
    "basename",
    "dirname",
    "tee",
    "mkdir",
    "cp",
    "mv",
    "touch",
  ],
  executionLimitProfile: "hardened",
  executionLimits: {
    maxExecutionTimeMs: 3000,
    maxLoopIterations: 5000,
    maxCommandCount: 256,
    maxOutputSize: 32768,
    maxFileSystemBytes: 8388608,
    maxStringLength: 2097152,
    maxLiveBytes: 33554432,
  },
});
const { stdout: out, stderr, exitCode } = await bash.exec(command);
stdout.write(
  JSON.stringify({
    stdout: out.slice(0, 16000),
    stderr: stderr.slice(0, 4000),
    exitCode,
    truncated: out.length > 16000 || stderr.length > 4000,
  }),
);
