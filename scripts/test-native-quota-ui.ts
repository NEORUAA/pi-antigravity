import assert from "node:assert/strict";
import {spawn,execFileSync} from "node:child_process";
import {writeFileSync,mkdirSync,mkdtempSync,readFileSync} from "node:fs";
import {resolve,join} from "node:path";
import {createInterface} from "node:readline";
const root=process.cwd();mkdirSync(resolve(".cache"),{recursive:true});const temp=mkdtempSync(resolve(".cache/native-quota-"));
mkdirSync(temp,{recursive:true});const home=join(temp,"home");mkdirSync(home,{recursive:true});
const authPath=join(temp,"plugin-auth.json"),calls=join(temp,"calls.jsonl");
writeFileSync(authPath,JSON.stringify(Object.fromEntries(["A","B","C"].map(t=>[t==="A"?"pi-antigravity":"pi-antigravity#"+t,{type:"oauth",access:"fixture-"+t,refresh:"fixture-"+t+"-refresh",expires:Date.now()+3600000}]))));
const syntheticEnv={...Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith("ANTIGRAVITY_")&&!k.startsWith("NOAGY_"))),ANTIGRAVITY_CLIENT_ID:"fixture-client.apps.googleusercontent.com",ANTIGRAVITY_CLIENT_SECRET:"fixture-public-client"};
const bun=execFileSync("bun",["-p","process.execPath"],{encoding:"utf8"}).trim();
function start(){
 const child=spawn(bun,["--preload",resolve("scripts/native-quota-preload.mjs"),resolve("scripts/fixtures/magpie-host/host.js")],{cwd:root,env:{...syntheticEnv,NODE_OPTIONS:"",HOME:home,PI_CODING_AGENT_DIR:join(home,"pi"),ANTIGRAVITY_COMPAT_PROFILE:"codex",NOAGY_COMPAT_PROFILE:"codex",MAGPIE_FIXTURE_CALLS:calls,MAGPIE_FIXTURE_RECOVER:join(temp,"recover-T")},stdio:["pipe","pipe","pipe"]});
 const pending=new Map<number,{resolve:(x:any)=>void;reject:(e:Error)=>void;events:any[];abortOnChunk?:boolean}>();let id=0,err="";
 child.stderr.on("data",b=>{err+=String(b)});
 createInterface({input:child.stdout}).on("line",line=>{const m=JSON.parse(line),p=pending.get(m.id);if(!p)return;if(m.event){p.events.push(m);if(m.event==="chunk"&&p.abortOnChunk){child.stdin.write(JSON.stringify({method:"abort",params:{id:m.id}})+"\n");pending.delete(m.id);p.resolve({events:p.events,aborted:true});}return;}if(m.error){pending.delete(m.id);if(p.events.length)p.resolve({events:p.events,error:m.error.message});else p.reject(new Error(m.error.message+"; host stderr: "+err));}else if("result" in m){pending.delete(m.id);p.resolve(p.events.length?{events:p.events,result:m.result}:m.result);}});
 child.on("exit",code=>{for(const p of pending.values())p.reject(new Error("host exited "+code+": "+err));});
 const call=(method:string,params:unknown,abortOnChunk=false)=>new Promise<any>((res,rej)=>{const n=++id;const timer=setTimeout(()=>{pending.delete(n);rej(new Error("host RPC timeout: "+method+" "+err));},20000);pending.set(n,{events:[],abortOnChunk,resolve:x=>{clearTimeout(timer);res(x)},reject:e=>{clearTimeout(timer);rej(e)}});child.stdin.write(JSON.stringify({id:n,method,params})+"\n");});
 return{child,call,async init(){const r=await call("init",{authPath,directory:temp,piPath:resolve("scripts/fixtures/magpie-host/pi.js"),plugins:[{spec:"fixture-installed-root",target:root}]});assert(!r.plugins[0].error,JSON.stringify(r));},async close(){if(child.exitCode!==null||child.signalCode!==null)return;await new Promise<void>(resolve=>{const timer=setTimeout(()=>{child.kill();resolve()},2000);child.once("exit",()=>{clearTimeout(timer);resolve();});child.stdin.end();});}};
}

import {createHash}from "node:crypto";
import {runInNewContext}from "node:vm";
import {normalizeQuotaModels} from "../src/auth/quota-snapshot.js";
import {_internal} from "../src/magpie.js";
const ui=readFileSync("scripts/fixtures/magpie-host/ui-quota.js","utf8"),provenance=JSON.parse(readFileSync("scripts/fixtures/magpie-host/ui-provenance.json","utf8"));assert.equal(createHash("sha256").update(ui).digest("hex"),provenance.extractSHA256);
const el=(tag,cls="",text="")=>({tag,cls,text,children:[],style:{},classList:{add(){}},append(...v){this.children.push(...v)}});
const sandbox={el,t:(text,vars={})=>text.replace(/\{(\w+)\}/g,(_,k)=>vars[k]??k),quotaLeft:true,quotaCount:()=>"",capMark:()=>{},intlLang:()=>"en",resetText:()=>"",resetInText:()=>"",runsOutText:()=>"",shortWindow:x=>x,quotaError:x=>x};
const render=runInNewContext(ui+"\n({accountQuota,familyWindows})",sandbox);
const visible=(node)=>[node?.text??"",...(node?.children??[]).flatMap(visible)].filter(Boolean);
const host=start();try{await host.init();const output:any={};for(const tag of ["A","B","C"]){const result=await host.call("check",{provider:"pi-antigravity",...(tag==="A"?{}:{account:"pi-antigravity#"+tag})});output[tag]=result;assert(!result.usage.error);const card=render.accountQuota({account:result.usage},"account");const words=visible(card);const rendered=words.join(" | ");assert(rendered.includes("Gemini Models"),tag+": Gemini Models");assert(rendered.includes("Claude and GPT models"),tag+": Claude and GPT models");assert(!rendered.includes("Reported quota"));assert(!rendered.includes("Gemini Argon Models"));const windows=render.familyWindows(result.usage.windows);assert.equal(windows.filter(w=>w.window==="5 hours").length,2,tag+": two 5h windows");assert.equal(windows.filter(w=>w.window==="1 week").length,2,tag+": two weekly windows");assert.equal(words.filter(w=>w==="5 hours").length,2);assert.equal(words.filter(w=>w==="1 week").length,2);assert.equal(new Set(windows.map(w=>w.pool)).size,2);assert(result.usage.windows.every(w=>!w.pool||w.pool==="Gemini Models"||w.pool==="Claude and GPT models"));}
 const bad=render.accountQuota({a:{windows:[],error:"Synthetic quota unavailable"}},"a");assert(visible(bad).join().includes("Synthetic quota unavailable"));
 console.log("PASS actual Magpie host→compact UI: three accounts show Gemini Models + Claude and GPT models, no Reported quota");
}finally{await host.close();}

const now=Date.now();
const retained=normalizeQuotaModels({models:{"gemini-3.7-flash-tiered":{quotaInfo:{remainingFraction:0.8}},"claude-sonnet-4-6":{quotaInfo:{remainingFraction:0.4}},"gpt-oss-120b-medium":{quotaInfo:{remainingFraction:0.3}}}},now);
retained.groupsObserved=false;
retained.groups=[{displayName:"Gemini Models",description:"",buckets:[{bucketId:"gemini-5h",window:"5h",remainingFraction:0.8,fractionPresent:true,resetTime:new Date(now+3600000).toISOString(),observedAt:now,observationSeq:1,ttlSeconds:7200},{bucketId:"gemini-week",window:"weekly",remainingFraction:0.7,fractionPresent:true,resetTime:new Date(now+86400000).toISOString(),observedAt:now,observationSeq:1,ttlSeconds:7200}]},{displayName:"Claude and GPT Models",description:"",buckets:[{bucketId:"3p-5h",window:"5h",remainingFraction:0.25,fractionPresent:true,resetTime:new Date(now+3600000).toISOString(),observedAt:now,observationSeq:1,ttlSeconds:7200},{bucketId:"3p-weekly",window:"weekly",remainingFraction:0.5,fractionPresent:true,resetTime:new Date(now+86400000).toISOString(),observedAt:now,observationSeq:1,ttlSeconds:7200}]}];
const retainedView=_internal.usageView({type:"oauth",access:"fixture",refresh:"fixture",expires:now+3600000,email:"retained@example.invalid",quota:retained} as any);
const retainedCard=visible(render.accountQuota({account:retainedView},"account")).join(" | ");
assert(retainedCard.includes("Gemini Models"));
assert(retainedCard.includes("Claude and GPT models"));
assert(!retainedCard.includes("Reported quota"));
assert.equal(retainedView.windows.filter(w=>w.pool&&!w.family).length,4);
console.log("PASS groupsObserved=false still projects retained official summary groups");

const empty=normalizeQuotaModels({models:{"gemini-3.7-flash-tiered":{quotaInfo:{remainingFraction:0.8}}}},now);
empty.groupsObserved=false;
empty.groups=[];
empty.aiCredits=9;
empty.aiCreditsObserved=true;
const emptyView=_internal.usageView({type:"oauth",access:"fixture",refresh:"fixture",expires:now+3600000,email:"empty@example.invalid",quota:empty} as any);
assert.equal(emptyView.windows.length,0);
assert.equal(emptyView.balance,"9 AI credits");
assert(!emptyView.error);
console.log("PASS no summary groups does not invent official pools");

const withSwarm=normalizeQuotaModels({models:{"gemini-3.7-flash-tiered":{quotaInfo:{remainingFraction:1}},"gemini-pro-orchestrator":{quotaInfo:{remainingFraction:1}},"gemini-flash-worker-agy":{quotaInfo:{remainingFraction:1}}}},now);
const listed=Object.keys(_internal.modelView({type:"oauth",access:"fixture",refresh:"fixture",expires:now+3600000,quota:withSwarm} as any));
assert(!listed.some(id=>/orchestrat|flash-worker/i.test(id)));
const {accountSupportsModel,accountModelIds,projectAccountModelIds}=await import("../src/compat/account-catalog.js");
assert(accountSupportsModel(withSwarm,"gemini-pro-orchestrator"));
assert(accountSupportsModel(withSwarm,"gemini-flash-worker-agy"));
assert(projectAccountModelIds(["gemini-pro-orchestrator","gemini-flash-worker-agy"]).some(id=>/orchestrat|flash-worker/i.test(id)));
assert(accountModelIds(withSwarm).some(id=>/orchestrat|flash-worker/i.test(id)));
console.log("PASS orchestrator hidden from modelView but remains accountSupportsModel-true");

const argonOnly=normalizeQuotaModels({models:{"gemini-3.7-flash-tiered":{quotaInfo:{remainingFraction:0.9}},"gemini-4-argon-high":{displayName:"Gemini 4 Argon (High)",quotaInfo:{remainingFraction:0.816}}}},now);
argonOnly.groupsObserved=true;
argonOnly.groups=[{displayName:"Gemini Argon Models",description:"",buckets:[{bucketId:"gemini-argon-weekly",window:"weekly",remainingFraction:0.9,fractionPresent:true,resetTime:new Date(now+86400000).toISOString(),observedAt:now,observationSeq:1,ttlSeconds:7200}]}];
const argonView=_internal.usageView({type:"oauth",access:"fixture",refresh:"fixture",expires:now+3600000,email:"argon@example.invalid",quota:argonOnly} as any);
assert(argonView.windows.some(w=>w.pool==="Gemini Models"&&w.span===604800&&Math.abs(w.used-10)<0.001));
assert(!argonView.windows.some(w=>/argon/i.test(String(w.pool??""))));
console.log("PASS Argon-only summary group displays under Gemini Models with real bucket values");

// Acquisition → card: an earlier summary host that answers 200 without buckets
// must not hide the official groups a later host returns.
{
  const { fetchQuotaSnapshot } = await import("../src/auth/quota-snapshot.js");
  const { SANDBOX } = await import("../src/compat/profile.js");
  const saved = globalThis.fetch;
  const reset5h = new Date(now + 3600000).toISOString(), resetWeek = new Date(now + 86400000).toISOString();
  const official = [
    { displayName: "Gemini Models", buckets: [{ bucketId: "gemini-5h", window: "5h", remainingFraction: 0.8, resetTime: reset5h }, { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.7, resetTime: resetWeek }] },
    { displayName: "Claude and GPT models", buckets: [{ bucketId: "3p-5h", window: "5h", remainingFraction: 0.25, resetTime: reset5h }, { bucketId: "3p-weekly", window: "weekly", remainingFraction: 0.5, resetTime: resetWeek }] },
  ];
  const models = { models: { "gemini-3.7-flash-tiered": { quotaInfo: { remainingFraction: 0.8 } }, "claude-sonnet-4-6": { quotaInfo: { remainingFraction: 0.4 } }, "gpt-oss-120b-medium": { quotaInfo: { remainingFraction: 0.3 } } } };
  const serve = (summary: (origin: string) => unknown) => {
    globalThis.fetch = (async (url: string | URL) => {
      const address = String(url);
      if (address.endsWith("fetchAvailableModels")) return Response.json(models);
      if (address.endsWith("retrieveUserQuotaSummary")) return Response.json(summary(new URL(address).origin));
      return Response.json({ paidTier: { availableCredits: [{ creditAmount: "7" }] } });
    }) as typeof fetch;
  };
  const cred = (quota: unknown) => ({ type: "oauth", access: "fixture", refresh: "fixture", expires: now + 3600000, email: "fallback@example.invalid", quota }) as any;
  try {
    serve((origin) => (origin === SANDBOX ? { groups: [] } : { groups: official }));
    const fresh = await fetchQuotaSnapshot("fixture", "project");
    const freshView = _internal.usageView(cred(fresh));
    const freshCard = visible(render.accountQuota({ account: freshView }, "account")).join(" | ");
    assert(freshCard.includes("Gemini Models"), "fallback card: Gemini Models");
    assert(freshCard.includes("Claude and GPT models"), "fallback card: Claude and GPT models");
    assert.equal(new Set(freshView.windows.filter((w: any) => w.pool && !w.family).map((w: any) => w.pool)).size, 2);
    assert.equal(freshView.windows.filter((w: any) => w.pool && !w.family).length, 4);
    console.log("PASS sandbox empty-success summary falls through to later host with both official groups");

    serve(() => ({ groups: [] }));
    const retainedAfterEmpty = await fetchQuotaSnapshot("fixture", "project", { previous: fresh });
    const retainedCard2 = visible(render.accountQuota({ account: _internal.usageView(cred(retainedAfterEmpty)) }, "account")).join(" | ");
    assert(retainedCard2.includes("Gemini Models") && retainedCard2.includes("Claude and GPT models"));
    console.log("PASS all-host empty-success summaries keep retained official groups on the card");

    const never = await fetchQuotaSnapshot("fixture", "project");
    const neverView = _internal.usageView(cred(never));
    assert.deepEqual(never.groups, []);
    assert.equal(neverView.windows.length, 0);
    assert.equal(neverView.balance, "7 AI credits");
    const neverCard = visible(render.accountQuota({ account: neverView }, "account")).join(" | ");
    assert(!neverCard.includes("Gemini Models") && !neverCard.includes("Claude and GPT models"));
    console.log("PASS no summary groups anywhere and none retained: credits only, no invented official pools");
  } finally {
    globalThis.fetch = saved;
  }
}
