import http from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { detectMediaType } from "@ai-sdk/provider-utils";
import { generateImage, isStepCount, streamText, tool } from "ai";
import { z } from "zod";
import { createStore } from "./store.mjs";
import { loadSkills } from "./skills.mjs";
import { connectLiteLLM, getLiteLLMModels, parseGatewayURL } from "./litellm.mjs";

process.umask(0o077);
const root = fileURLToPath(new URL("../../", import.meta.url));
const webDir = resolve(process.env.WE_FAMILY_WEB_DIR ?? join(root,"web/dist"));
const skills = await loadSkills(process.env.WE_FAMILY_SKILLS_DIR ?? join(root,"skills"));
const catalog = Array.from(skills.values(), ({slug, name, description}) => ({slug, name, description}));
const skillPrompt = [
  "有符合本轮需求的技能时，先用 load_skill 读取对应的说明；普通闲聊直接回答。",
  ...catalog.map(({slug, description}) => `${slug} — ${description}`),
].join("\n");
const skillTools = {
  load_skill: tool({
    description: "读取本轮技能目录中的一份创作指令。",
    inputSchema: z.object({slug:z.enum([...skills.keys()])}),
    execute: ({slug}) => {
      const {name, body} = skills.get(slug);
      return {name, instructions:body};
    },
  }),
};
const desktop = process.env.WE_FAMILY_DESKTOP === "1";
const secret = process.env.WE_FAMILY_TOKEN;
if (desktop && (!secret || secret.length < 24)) throw Error("桌面启动凭据无效");
const store = createStore(process.env.WE_FAMILY_DATA_DIR ?? join(homedir(),"Library","Application Support","we-family"));
const busy = new Set();
const imageTypes = new Set(["image/png","image/jpeg","image/webp"]);
const imageLimit = 30 * 1024 * 1024;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status=status; }
}
const textPart = z.object({type:z.literal("text"),text:z.string().min(1).max(100000)});
const userMessage = z.object({id:z.string().min(1).max(150),role:z.literal("user"),parts:z.array(textPart).min(1).max(100)});
const chatInput = z.object({
  id:z.uuid(), messages:z.array(z.unknown()).min(1), skill:z.string().min(1).nullable().optional(),
});
const settingsInput = z.object({
  baseURL:z.url().max(2048), chatModel:z.string().trim().max(180),
  imageModel:z.string().trim().max(180), apiKey:z.string().trim().max(4096).optional(),
});
const mediaTypes = {
  ".html":"text/html; charset=utf-8",".js":"text/javascript",".css":"text/css",
  ".png":"image/png",".svg":"image/svg+xml",".woff2":"font/woff2",".ico":"image/x-icon",
};
function json(res, status, value) {
  res.writeHead(status,{"Content-Type":"application/json; charset=utf-8"});
  res.end(JSON.stringify(value));
}
async function readBody(req, limit) {
  if (Number(req.headers["content-length"]) > limit) throw new HttpError(413,"请求过长");
  const chunks=[];
  let length=0;
  for await (const chunk of req) {
    length+=chunk.length;
    if (length>limit) throw new HttpError(413,"请求过长");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function payload(req) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    throw new HttpError(415,"请求需要 application/json");
  const bytes=await readBody(req,4*1024*1024);
  try { return JSON.parse(bytes.toString("utf8")); }
  catch { throw new HttpError(400,"JSON 格式无效"); }
}
function sameToken(token) {
  if (typeof token !== "string" || !secret) return false;
  const lhs=Buffer.from(token), rhs=Buffer.from(secret);
  return lhs.length===rhs.length && timingSafeEqual(lhs,rhs);
}
function publicSettings({apiKey,...rest}) { return {...rest,hasApiKey:Boolean(apiKey)}; }
function providerFor(settings, kind) {
  if (!settings[kind]) throw new HttpError(422,"请先选择对应的 LiteLLM 模型");
  return connectLiteLLM(settings);
}
function updateSettings(body) {
  const next=settingsInput.parse(body);
  let baseURL;
  try { baseURL=parseGatewayURL(next.baseURL); }
  catch (error) { throw new HttpError(400,error.message); }
  const old=store.getSettings();
  if (parseGatewayURL(old.baseURL)!==baseURL && old.apiKey && next.apiKey===undefined)
    throw new HttpError(400,"LiteLLM 地址已更换，请重新填写或清空网关密钥");
  return {...next,baseURL,apiKey:next.apiKey??old.apiKey};
}
function modelError(error) {
  if (error?.statusCode) return `LiteLLM 返回 HTTP ${error.statusCode}，请检查网关密钥、模型名称与网关日志。`;
  return "LiteLLM 未返回可用结果，请检查网关是否运行、网络和模型配置。";
}
function textOf(message) {
  return message.parts.filter(p=>p.type==="text").map(p=>p.text).join("\n");
}
async function chat(req,res,body) {
  const {id,messages,skill}=chatInput.parse(body);
  const thread=store.thread(id);
  if (!thread) throw new HttpError(404,"没有这个对话");
  const input=userMessage.parse(messages.at(-1));
  const text=textOf(input);
  if (!text.trim()) throw new HttpError(400,"消息为空");
  const selected=skill ? skills.get(skill) : undefined;
  const autoSkill=skill===undefined && catalog.length>0;
  if (skill && !selected) throw new HttpError(400,"没有这个技能");
  const settings=store.getSettings(), provider=providerFor(settings,"chatModel");
  if (busy.has(id)) throw new HttpError(409,"这个对话仍在生成回复");
  busy.add(id);
  const controller = new AbortController();
  res.once("close",()=>{ if (!res.writableFinished) controller.abort(); });
  try {
    const history=store.messages(id);
    const previous=history.find(m=>m.id===input.id);
    if (previous) {
      if (history.at(-1)?.id !== input.id || JSON.stringify(previous)!==JSON.stringify(input))
        throw new HttpError(409,"该条消息已经处理，请刷新对话");
    } else {
      store.saveMessage(id,input,history.length || thread.title!=="新对话" ? undefined : Array.from(text.trim()).slice(0,36).join(""));
      history.push(input);
    }
    const result=streamText({
      model:provider.chat(settings.chatModel),
      system:["你是 we-family 的创作助手，帮助用户交流、设计与完成作品。",
        autoSkill && skillPrompt,
        selected && `本轮选用技能「${selected.name}」。\n${selected.body}`].filter(Boolean).join("\n\n"),
      messages:history.map(m=>({role:m.role,content:textOf(m)})),
      ...(autoSkill ? {
        tools:skillTools,
        stopWhen:isStepCount(2),
        prepareStep:({stepNumber})=>stepNumber===0 ? undefined : {activeTools:[]},
      } : {}),
      abortSignal:controller.signal, timeout:120_000, maxRetries:0,
    });
    await result.pipeUIMessageStreamToResponse(res,{
      originalMessages:history, generateMessageId:randomUUID,
      sendReasoning:false,
      onError:modelError,
      onEnd:({responseMessage,outcome})=>{
        if (outcome.status==="completed" && !controller.signal.aborted && textOf(responseMessage))
          store.saveMessage(id,{...responseMessage,parts:responseMessage.parts.filter(part=>part.type==="text")});
      },
    });
  } finally { busy.delete(id); }
}

async function route(req,res) {
  res.setHeader("Cache-Control","no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  const host=req.headers.host;
  const trustedHost=`127.0.0.1:${server.address().port}`;
  if (host !== trustedHost) throw new HttpError(403,"无效的本地服务地址");
  const origin = req.headers.origin;
  if (origin && origin !== `http://${trustedHost}`) throw new HttpError(403,"请求来源无效");
  const url=new URL(req.url,`http://${trustedHost}`);
  const path=url.pathname, method=req.method;
  if (!path.startsWith("/api/")) {
    if (method!=="GET" && method!=="HEAD") throw new HttpError(405,"请求方式不支持");
    res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    let decoded;
    try { decoded=decodeURIComponent(path); } catch {throw new HttpError(400,"无效路径");}
    const target=resolve(webDir,"."+ (decoded==="/" ? "/index.html" : decoded));
    if (!target.startsWith(webDir+sep)) throw new HttpError(404,"文件不存在");
    let data;
    try { data=await readFile(target); } catch (e) {
      if (["ENOENT","EISDIR","ENOTDIR"].includes(e.code)) throw new HttpError(404,"文件不存在");
      throw e;
    }
    res.writeHead(200,{"Content-Type":mediaTypes[extname(target)] ?? "application/octet-stream"});
    res.end(method==="HEAD" ? undefined : data); return;
  }
  const cookie=(req.headers.cookie??"").split(";").map(s=>s.trim()).find(s=>s.startsWith("wf_desktop="));
  if (secret && !sameToken(cookie?.slice("wf_desktop=".length))) throw new HttpError(401,"桌面会话已失效");
  if (path==="/api/settings" && method==="GET") return json(res,200,publicSettings(store.getSettings()));
  if (path==="/api/settings" && method==="PUT") {
    const value=updateSettings(await payload(req));
    store.setSettings(value);
    return json(res,200,publicSettings(value));
  }
  if (path==="/api/settings/models" && method==="POST") {
    const settings=updateSettings(await payload(req));
    try { return json(res,200,{models:await getLiteLLMModels(settings)}); }
    catch (error) {
      const detail=error.message.startsWith("LiteLLM ") ? error.message : "无法读取 LiteLLM 模型目录，请检查网关地址和网络";
      throw new HttpError(502,detail);
    }
  }
  if (path==="/api/skills" && method==="GET")
    return json(res,200,catalog);
  if (path==="/api/threads" && method==="GET") return json(res,200,store.listThreads());
  if (path==="/api/threads" && method==="POST") {
    await payload(req); return json(res,201,store.createThread());
  }
  if (path==="/api/chat" && method==="POST") return chat(req,res,await payload(req));
  const threadRoute=path.match(/^\/api\/threads\/([a-f0-9-]+)(\/images(?:\/upload)?)?$/);
  if (threadRoute) {
    const [,id,action]=threadRoute, thread=store.thread(id);
    if (!thread) throw new HttpError(404,"没有这个对话");
    if (!action && method==="GET")
      return json(res,200,{...thread,messages:store.messages(id),images:store.images(id)});
    if (action==="/images/upload" && method==="POST") {
      if (!imageTypes.has(req.headers["content-type"]))
        throw new HttpError(415,"请选择 PNG、JPEG 或 WebP 图片");
      const name=z.string().trim().min(1).max(255).parse(url.searchParams.get("name"));
      const bytes=await readBody(req,imageLimit);
      const mediaType=detectMediaType({data:bytes,topLevelType:"image"});
      if (!imageTypes.has(mediaType) || mediaType!==req.headers["content-type"])
        throw new HttpError(415,"图片格式与文件内容不匹配");
      return json(res,201,store.saveImage(id,name,mediaType,bytes,[]));
    }
    if (action==="/images" && method==="POST") {
      const {prompt, referenceIds}=z.object({
        prompt:z.string().trim().min(1).max(16000),
        referenceIds:z.array(z.uuid()).max(4).default([]),
      }).parse(await payload(req));
      if (new Set(referenceIds).size !== referenceIds.length)
        throw new HttpError(400,"参考图不能重复");
      for (const [,number] of prompt.matchAll(/@图(\d+)/g)) {
        if (Number(number)<1 || Number(number)>referenceIds.length)
          throw new HttpError(400,`@图${number} 没有对应的参考图`);
      }
      const images=referenceIds.map(referenceId=>{
        const source=store.reference(id,referenceId);
        if (!source) throw new HttpError(400,"参考图不属于当前对话");
        return source.bytes;
      });
      const settings=store.getSettings(), provider=providerFor(settings,"imageModel");
      let image;
      try {
        ({image}=await generateImage({
          model:provider.image(settings.imageModel),
          prompt:images.length ? {text:prompt,images} : prompt,
          abortSignal:AbortSignal.timeout(180_000),
          maxRetries:0,
        }));
      } catch(error) { throw new HttpError(502,modelError(error)); }
      if (!imageTypes.has(image.mediaType) || !image.uint8Array.length)
        throw new HttpError(502,"模型没有返回支持的图片");
      if (image.uint8Array.length>imageLimit) throw new HttpError(413,"图片超过 30 MiB");
      return json(res,201,store.saveImage(id,prompt,image.mediaType,image.uint8Array,referenceIds));
    }
  }
  const imageId=path.match(/^\/api\/images\/([a-f0-9-]+)$/)?.[1];
  if (imageId && method==="GET") {
    const image=store.image(imageId);
    if (!image) throw new HttpError(404,"图片不存在");
    res.writeHead(200,{"Content-Type":image.mediaType});
    return res.end(image.bytes);
  }
  throw new HttpError(404,"没有这个入口");
}
const server=http.createServer((req,res)=>{
  route(req,res).catch(error=>{
    if (res.headersSent) { res.destroy(); return; }
    if (error instanceof z.ZodError) return json(res,400,{error:"提交的数据格式无效"});
    if (error instanceof HttpError) return json(res,error.status,{error:error.message});
    console.error("请求处理失败",error.name);
    json(res,500,{error:"本地服务操作失败"});
  });
});
server.listen(Number(process.env.PORT??0),"127.0.0.1",()=>{
  process.stdout.write(JSON.stringify({port:server.address().port})+"\n");
});
function stop() {
  server.close(()=>{store.close();process.exit(0);});
  server.closeAllConnections();
  setTimeout(()=>process.exit(0),1500).unref();
}
process.once("SIGTERM",stop);
process.once("SIGINT",stop);
if (desktop) { process.stdin.once("end",stop); process.stdin.resume(); }
