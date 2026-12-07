import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

const token = "isolated-desktop-test-credential";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+c0xcAAAAASUVORK5CYII=", "base64");

for (const chatHarness of ["0", "1"]) test(`桌面服务 HTTP、技能、回复与图像（本地聊天开关 ${chatHarness}）`, {timeout:15_000}, async t => {
  const dir = await mkdtemp(join(tmpdir(), "cocraft-test-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,"skills/compose"),{recursive:true});
  await writeFile(join(dir,"skills/compose/SKILL.md"), "---\nname: compose\ndescription: 制定计划\nmetadata:\n  display-name: 企划整理\n---\n保留成员的原话。\n");
  await writeFile(join(dir,"index.html"),"<title>cocraft</title>");
  const received=[];
  let upstreamDisconnected;
  let stopRequests = 0;
  const disconnected=new Promise(resolve=>{ upstreamDisconnected=resolve; });
  const upstream = createServer(async (req,res) => {
    if (req.url==="/v1/models") {
      const authorized=req.headers.authorization==="Bearer local-test-key";
      res.writeHead(authorized ? 200 : 401,{"Content-Type":"application/json"});
      res.end(JSON.stringify({data:[{id:"chat"},{id:"studio-image"}]}));
      return;
    }
    if (req.url==="/v1/images/edits") {
      const form = await new Response(req, {headers:{"Content-Type":req.headers["content-type"]}}).formData();
      const files = [...form.values()].filter(item=>typeof item !== "string");
      assert.equal(files.length,1);
      assert.deepEqual(Buffer.from(await files[0].arrayBuffer()),png);
      assert.equal(form.get("prompt"),"保留@图1的构图");
      res.writeHead(200,{"Content-Type":"application/json"});
      res.end(JSON.stringify({created:1,data:[{b64_json:png.toString("base64")}]}));return;
    }
    let raw="";
    for await (const chunk of req) raw+=chunk;
    assert.equal(req.headers.authorization,"Bearer local-test-key");
    const body=JSON.parse(raw);
    received.push(body);
    if (body.model==="broken") {
      res.writeHead(401,{"Content-Type":"application/json"});res.end(JSON.stringify({error:{message:"refused"}}));return;
    }
    if (req.url==="/v1/images/generations") {
      assert.equal(body.model,"studio-image");
      assert.equal(body.response_format,"b64_json");
      assert.equal(body.drop_params,true);
      res.writeHead(200,{"Content-Type":"application/json"});
      res.end(JSON.stringify({created:1,data:[{b64_json:png.toString("base64")}]}));return;
    }
    assert.equal(req.url,"/v1/chat/completions");
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    const last=body.messages.at(-1);
    const lastText = typeof last.content === "string" ? last.content
      : last.content?.filter(part => part.type === "text").map(part => part.text).join("");
    if (lastText==="等待停止" && ++stopRequests === 1) {
      res.once("close",upstreamDisconnected);
      const delta={role:"assistant",content:"尚未结束"};
      res.write("data: "+JSON.stringify({id:"chatcmpl-test",created:1,model:"chat",choices:[{index:0,delta,finish_reason:null}]})+"\n\n");
      return;
    }
    if (body.tools?.length && body.messages.some(message => message.role === "user" && message.content === "比较活动方案")) {
      assert.doesNotMatch(JSON.stringify(body.messages),/保留成员的原话/);
      const delta={role:"assistant",tool_calls:[{index:0,id:"call-skill",type:"function",
        function:{name:"load_skill",arguments:'{"slug":"compose"}'}}]};
      for (const [part, finish] of [[delta,null],[{},"tool_calls"]]) {
        res.write("data: "+JSON.stringify({id:"chatcmpl-test",created:1,model:"chat",choices:[{index:0,delta:part,finish_reason:finish}]})+"\n\n");
      }
      res.end("data: [DONE]\n\n");
      return;
    }
    for(const [delta,reason] of [[{role:"assistant",content:"共同"},null],[{content:"完成。"},null],[{},"stop"]]) {
      res.write("data: "+JSON.stringify({id:"chatcmpl-test",created:1,model:"chat",choices:[{index:0,delta,finish_reason:reason}]})+"\n\n");
    }
    res.end("data: [DONE]\n\n");
  });
  upstream.listen(0,"127.0.0.1");
  await once(upstream,"listening");
  t.after(()=>new Promise(resolve=>upstream.close(resolve)));
  let subprocess, base, exit;
  const shutdown = async () => {
    if (!subprocess) return;
    subprocess.stdin.end();
    await exit;
    subprocess=undefined;
  };
  t.after(shutdown);
  async function start(flag = chatHarness) {
    subprocess=spawn(process.execPath, [new URL("../src/index.mjs",import.meta.url).pathname], {
      stdio:["pipe","pipe","pipe"], env:{...process.env,HARNESS_ENABLED:"0",COCRAFT_HARNESS_LOCAL_CHAT:flag,PORT:"0",COCRAFT_TOKEN:token,
        COCRAFT_DESKTOP:"1",COCRAFT_SKILLS_DIR:join(dir,"skills"),COCRAFT_WEB_DIR:dir,COCRAFT_DATA_DIR:join(dir,"data")},
    });
    exit=once(subprocess,"exit");
    const lines=createInterface({input:subprocess.stdout});
    let stderr="";
    subprocess.stderr.on("data",chunk=>{stderr+=chunk});
    const port=await Promise.race([
      once(lines,"line").then(([line])=>JSON.parse(line).port),
      exit.then(code=>{throw Error(`服务退出 ${code} ${stderr}`)}),
    ]);
    base=`http://127.0.0.1:${port}`;
  }
  await start();
  const call=(path, method="GET", body, headers={})=>fetch(base+path,{
    method,headers:{cookie:`wf_desktop=${token}`,"Content-Type":"application/json",...headers},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  assert.equal((await fetch(base+"/api/threads")).status,401);
  assert.equal((await call("/api/settings","PUT",{}, {origin:"http://untrusted.example"})).status,403);
  assert.match(await (await fetch(base+"/")).text(),/cocraft/);
  const config={baseURL:`http://127.0.0.1:${upstream.address().port}/v1`,chatModel:"chat",imageModel:"studio-image",apiKey:"local-test-key"};
  const models=await call("/api/settings/models","POST",{...config,baseURL:config.baseURL.slice(0,-3)});
  assert.deepEqual(await models.json(),{models:["chat","studio-image"]});
  assert.equal((await call("/api/settings/models","POST",{...config,apiKey:"wrong"})).status,502);
  const settings=await call("/api/settings","PUT",config);
  assert.equal(settings.status,200);
  assert.equal((await settings.json()).baseURL,config.baseURL);
  assert.doesNotMatch(await (await call("/api/settings")).text(),/local-test-key/);
  assert.equal((await call("/api/settings","PUT",{...config,apiKey:undefined,baseURL:"https://elsewhere.example/v1"})).status,400);
  const {id}=await (await call("/api/threads","POST",{})).json();
  const [skill]=await (await call("/api/skills")).json();
  assert.equal(skill.name,"企划整理");
  const input={id,skill:skill.slug,messages:[{role:"user",id:"m1",parts:[{type:"text",text:"整理活动计划"}]}]};
  const stream=await call("/api/chat","POST",input);
  assert.equal(stream.headers.get("x-vercel-ai-ui-message-stream"),"v1");
  const data=await stream.text();
  assert.match(data,/共同/);
  assert.match(data,/\[DONE\]/);
  assert.match(JSON.stringify(received[0].messages),/保留成员的原话/);
  assert.equal((await call("/api/chat","POST",input)).status,409);
  const image=await call(`/api/threads/${id}/images`,"POST",{prompt:"一张海报装饰图"});
  assert.equal(image.status,201,await image.clone().text());
  const asset=await image.json();
  assert.equal(asset.mediaType,"image/png");
  assert.equal((await fetch(base+asset.url)).status,401);
  assert.deepEqual(Buffer.from(await (await call(asset.url)).arrayBuffer()),png);
  const edit={prompt:"保留@图1的构图",referenceIds:[asset.id]};
  const edited=await call(`/api/threads/${id}/images`,"POST",edit);
  assert.equal(edited.status,201,await edited.clone().text());
  assert.deepEqual((await edited.json()).referenceIds,[asset.id]);
  const other=await (await call("/api/threads","POST",{})).json();
  assert.equal((await call(`/api/threads/${other.id}/images`,"POST",edit)).status,400);
  assert.equal((await call(`/api/threads/${id}/images`,"POST",{...edit,prompt:"@图2"})).status,400);
  assert.equal((await call(`/api/threads/${id}/images`,"POST",{...edit,referenceIds:Array(5).fill(asset.id)})).status,400);
  const upload=(type,body)=>fetch(base+`/api/threads/${other.id}/images/upload?name=poster.png`,{
    method:"POST", headers:{cookie:`wf_desktop=${token}`,"Content-Type":type}, body,
  });
  assert.equal((await upload("image/png","text")).status,415);
  assert.equal((await upload("image/svg+xml","<svg/>")).status,415);
  const uploaded=await upload("image/png",png);
  assert.equal(uploaded.status,201);
  const reference=await uploaded.json();
  assert.equal(reference.mediaType,"image/png");
  assert.equal((await call(`/api/threads/${other.id}/images`,"POST",{...edit,referenceIds:[reference.id]})).status,201);
  const automatic=await call("/api/chat","POST",{id:other.id,messages:[{role:"user",id:"auto-1",parts:[{type:"text",text:"比较活动方案"}]}]});
  const automaticStream=await automatic.text();
  if (chatHarness === "1") assert.doesNotMatch(automaticStream,/load_skill|保留成员的原话/);
  else assert.match(automaticStream,/load_skill/);
  assert.match(automaticStream,/完成/);
  const toolResult=received.at(-1).messages.find(message=>message.role==="tool");
  assert.ok(toolResult, JSON.stringify(received.at(-1)));
  assert.match(JSON.stringify(toolResult),/保留成员的原话/);
  const daily=await call("/api/chat","POST",{id:other.id,skill:null,messages:[{role:"user",id:"daily-1",parts:[{type:"text",text:"早上好"}]}]});
  assert.match(await daily.text(),/完成/);
  assert.equal(received.at(-1).tools,undefined);
  assert.doesNotMatch(JSON.stringify(received.at(-1).messages),/保留成员的原话/);
  const stopInput = {id:other.id,skill:null,messages:[{role:"user",id:"stop-1",parts:[{type:"text",text:"等待停止"}]}]};
  const stopped=await call("/api/chat","POST",stopInput);
  const reader=stopped.body.getReader();
  let partial="";
  while (!partial.includes("尚未结束")) {
    const item=await reader.read();
    assert.equal(item.done,false);
    partial+=Buffer.from(item.value).toString("utf8");
  }
  await reader.cancel();
  await disconnected;
  await shutdown();
  await start();
  const saved=await (await call(`/api/threads/${id}`)).json();
  assert.equal(saved.images[0].id,asset.id);
  assert.equal(saved.images[0].mediaType,"image/png");
  assert.deepEqual(saved.images[1].referenceIds,[asset.id]);
  assert.equal(saved.messages.length,2);
  assert.equal(saved.messages[1].parts.find(p=>p.type==="text").text,"共同完成。");
  assert.equal(saved.title,"整理活动计划");
  const afterStop=await (await call(`/api/threads/${other.id}`)).json();
  assert.equal(afterStop.messages.at(-1).role,"user");
  assert.equal(afterStop.messages.at(-1).id,"stop-1");
  if (chatHarness === "1") {
    assert.equal(stopRequests, 1);
    const explicitRetry = await call("/api/chat","POST",stopInput);
    assert.match(await explicitRetry.text(),/共同完成/);
    assert.equal(stopRequests, 2);
    assert.equal((await (await call(`/api/threads/${other.id}`)).json()).messages.filter(message => message.id === "stop-1").length, 1);
  }
  assert.equal((await stat(join(dir,"data/workspace.sqlite"))).mode & 0o077,0);
  await call("/api/settings","PUT",{...config,chatModel:"broken"});
  const failed=await call("/api/chat","POST",{id,messages:[{role:"user",id:"m2",parts:[{type:"text",text:"继续"}]}]});
  assert.match(await failed.text(),chatHarness === "1" ? /认证|凭据|身份验证/ : /HTTP 401/);
  if (chatHarness === "1") {
    const db = new DatabaseSync(join(dir,"data/workspace.sqlite"));
    try {
      const runs = db.prepare("SELECT status,data FROM agent_runs ORDER BY rowid").all();
      assert.deepEqual(runs.map(row => row.status), ["COMPLETED", "COMPLETED", "COMPLETED", "CANCELLED", "COMPLETED", "FAILED"]);
      assert.equal(JSON.parse(runs[4].data).retryOfRunId, JSON.parse(runs[3].data).id);
      assert.equal(JSON.parse(runs.at(-1).data).error.code, "model_authentication");
      assert.doesNotMatch(JSON.stringify(runs), /local-test-key/);
    } finally { db.close(); }
    await shutdown(); await start("0");
    assert.equal((await (await call(`/api/threads/${id}`)).json()).messages[1].parts[0].text, "共同完成。");
  }
});
