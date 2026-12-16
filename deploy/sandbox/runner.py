"""One length-bounded JSON request per systemd socket connection."""
import json
import os
import re
import subprocess
import sys
import uuid

# All user input travels through stdin. No user-controlled Docker flags or host paths.
worker = """
const fs=require("node:fs"), {spawnSync}=require("node:child_process");
const {command,files}=JSON.parse(fs.readFileSync(0,"utf8"));
for(const [name,content] of Object.entries(files)) fs.writeFileSync(name,content,{flag:"wx"});
const p=spawnSync("/bin/bash",["--noprofile","--norc","-c",command],{
 timeout:8000,killSignal:"SIGKILL",maxBuffer:131072,encoding:"utf8",
 env:{HOME:"/work",TMPDIR:"/work",PATH:"/usr/local/bin:/usr/bin:/bin",LANG:"C.UTF-8"}
});
const out=p.stdout||"",err=p.stderr||"";
process.stdout.write(JSON.stringify({
 stdout:out.slice(0,16000),stderr:p.error?"执行超时或超过输出限制":err.slice(0,4000),
 exitCode:p.status??1,truncated:!!p.error||out.length>16000||err.length>4000
}));
"""

def run():
    line = sys.stdin.buffer.readline(13_000_001)
    if len(line) > 13_000_000:
        raise ValueError()
    request = json.loads(line)
    command, files = request["command"], request["files"]
    if not isinstance(command, str) or not 0 < len(command) <= 4096:
        raise ValueError()
    if not isinstance(files, dict) or len(files) > 64:
        raise ValueError()
    for path, text in files.items():
        if not re.fullmatch(r"/work/[^/\\\x00]+", path) or os.path.basename(path) in (".", "..") or not isinstance(text, str):
            raise ValueError()
    if sum(len(s.encode()) for s in files.values()) > 2 * 1024 * 1024:
        raise ValueError()
    image = os.environ["SANDBOX_IMAGE"]
    if not re.fullmatch("sha256:[0-9a-f]{64}", image):
        raise ValueError()
    name = "cocraft-job-" + uuid.uuid4().hex
    docker = "/usr/bin/docker"
    args = [docker, "run", "--pull=never", "--name", name, "--rm", "-i",
            "--network=none", "--user=1000:1000", "--cap-drop=ALL",
            "--security-opt=no-new-privileges", "--read-only", "--log-driver=none",
            "--pids-limit=48", "--memory=192m", "--memory-swap=192m", "--cpus=0.75",
            "--ulimit=nofile=128:128", "--tmpfs=/work:rw,noexec,nosuid,nodev,size=32m,uid=1000,gid=1000,mode=0700",
            "--workdir=/work", "--entrypoint=/usr/local/bin/node", image, "-e", worker]
    try:
        result = subprocess.run(args, input=line, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                timeout=12, check=True)
        data = json.loads(result.stdout)
        if not isinstance(data["exitCode"], int):
            raise ValueError()
        return data
    except subprocess.TimeoutExpired:
        subprocess.run([docker, "rm", "-f", name], timeout=4, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        raise

try:
    print(json.dumps(run(), ensure_ascii=False))
except Exception:
    print(json.dumps({"error": "sandbox_failed"}))
