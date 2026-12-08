// Automatic catch-up on the fixture preview: scripted reader in place of Puck, production producer, store and service.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
const base=process.env.CUE_UI_BASE??'http://127.0.0.1:31475/', dir=process.cwd()+'/.amp/in/orb-backup/cue-ui-producer';fs.mkdirSync(dir,{recursive:true});
const ab=(...a)=>{const r=JSON.parse(execFileSync('agent-browser',['--namespace','cue-m2','--session','cue-prod',...a,'--json'],{encoding:'utf8',timeout:30000}));if(!r.success)throw Error(JSON.stringify(r));return r.data;};
const ev=c=>ab('eval',`(async()=>{${c}})()`).result;const wait=c=>ab('wait','--fn',c,'--timeout','15000');
const ck=(x,n)=>{assert.ok(x,n);console.log('PASS '+n);};
const shot=n=>{ev('await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));');ab('screenshot',dir+'/'+n+'.png');};
const post=p=>new Promise((ok,no)=>{const r=http.request(base+p,{method:'POST',agent:false,headers:{'Content-Type':'application/json','Content-Length':2}},res=>{res.resume();res.on('end',()=>ok(res.statusCode))});r.on('error',no);r.end('{}');});
const asks=()=>JSON.parse(execFileSync('curl',['-s',base+'api/cue'],{encoding:'utf8'})).record.asks;
try{
  ab('open',base);ab('set','viewport','1280','900','2');ev('localStorage.removeItem("compose:cue:home")');ab('open',base);wait('!!document.querySelector(".hero")');
  ev('await new Promise(r=>setTimeout(r,2500))');
  const t=ev('return document.querySelector("section.cue").innerText');
  ck(!/Catch Me Up|Read New Reports|Cue record|Partial account|conversations loaded/.test(t),'Home shows no button, no store vocabulary and no meta lines');
  ck(asks().length===4,'first arrival reads the fixture threads automatically; none asks anything, so no ask is added');
  ev('const t=document.querySelector("#cue-home");t.value="draft kept";t.dispatchEvent(new Event("input",{bubbles:true}))');
  ck(await post('api/cue-preview/finish')===200,'a work thread finishes while the person is away');
  ab('open',base);wait('!!document.querySelector(".hero")');
  wait('/^1 new ask from your work\./.test(document.querySelector(".toast")?.textContent??"")');
  wait('document.querySelector(".stage").textContent.includes("Show EU prices with VAT included?")');
  ck(ev('return document.querySelector("#cue-home").value==="draft kept"'),'on return, the new ask appears by itself and the Home draft is kept');
  shot('home-after-return');
  const a=asks().find(a=>a.question==='Show EU prices with VAT included?');
  ck(a&&a.sources[0].thread==='T-preview-billing'&&a.sources[0].message==='M-preview-billing-report'&&a.blocking===null&&a.dueAt===null,'saved ask cites the exact finished reply and claims no blocker or due date');
  ab('open',base);wait('!!document.querySelector(".hero")');ev('await new Promise(r=>setTimeout(r,2500))');
  ck(asks().length===5 && !/new ask/.test(ev('return document.querySelector(".toast")?.textContent??""')),'returning again with nothing new adds nothing');
  console.log('ALL PASS');
}finally{try{ab('close')}catch{}}
