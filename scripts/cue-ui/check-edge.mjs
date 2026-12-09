import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
const root=process.cwd(), base=process.env.CUE_UI_BASE??'http://127.0.0.1:31475/', dir=root+'/.amp/in/orb-backup/cue-ui-edge';
fs.mkdirSync(dir,{recursive:true});
const ab=(...args)=>{const r=JSON.parse(execFileSync('agent-browser',['--namespace','cue-m2','--session','cue-edge',...args,'--json'],{encoding:'utf8',timeout:30000}));if(!r.success)throw Error(JSON.stringify(r));return r.data;};
const ev=code=>ab('eval',`(async()=>{${code}})()`).result;
const wait=code=>ab('wait','--fn',code,'--timeout','15000');
const role=name=>ab('find','role','button','click','--name',name,'--exact');
// One connection per request: the loopback harness closes idle keep-alive sockets, which fetch would otherwise reuse.
const req=(method,body)=>new Promise((ok,no)=>{const r=http.request(base+'api/cue',{method,agent:false,headers:body?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}:{}},res=>{let t='';res.setEncoding('utf8');res.on('data',c=>t+=c);res.on('end',()=>ok({status:res.statusCode,text:t}));});r.on('error',no);r.end(body);});
const get=async()=>JSON.parse((await req('GET')).text);
const change=async change=>{const s=await get(),r=await req('POST',JSON.stringify({generation:s.generation,revision:s.record.revision,change}));assert.ok(r.status>=200&&r.status<300,r.text);};
const home=()=>{ab('open',base);wait('!!document.querySelector(".hero")');};
const capture=name=>{ev('await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));');ab('screenshot',dir+'/'+name+'.png');};
const fits=()=>ev('return document.documentElement.scrollWidth<=innerWidth && [...document.querySelectorAll("main")].every(m=>m.scrollLeft===0) && [...document.querySelectorAll(".home,.subject-scroll,.side")].filter(e=>e.getClientRects().length).every(e=>e.scrollWidth<=e.clientWidth+1);');
// Settings > Appearance owns theme and mode (b2d97bb); Home then reloads with them.
const setTheme=(id,mode)=>{ab('open',base+'?settings=1');wait('!!document.querySelector("select#theme")');ab('select','select#theme',id);ab('click',`.seg label:has(input[value="${mode}"])`);
  ab('open',base);wait('!!document.querySelector(".stage .home") && !!document.querySelector(".dock .composer")');const t=ev('return JSON.parse(localStorage.getItem("amc-cue-appearance:/"))');assert.equal(`${t.id}/${t.appearance}`,`${id}/${mode}`);ev('await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));');};
const results=[];const ck=(x,name)=>{assert.ok(x,name);results.push(name);console.log('PASS '+name);};
try {
  for(const a of (await get()).record.asks)if(a.state==='parked')await change({kind:'resume',id:a.id});
  ab('open',base);ab('set','viewport','1280','900','2');wait('!!document.querySelector(".hero")');
  await change({kind:'park',id:'ask-research',until:null});home();
  ck(ev('const a=document.querySelector(".ask-card"),p=document.querySelector(".pressing");return document.querySelectorAll(".ask-card").length===1 && Math.abs(a.getBoundingClientRect().width-p.clientWidth)<2'),'one pressing ask spans the available card surface');capture('one-pressing');
  for(const a of (await get()).record.asks)await change({kind:'park',id:a.id,until:null});home();
  ck(ev('return document.querySelectorAll(".ask-card,.ask-row").length===0 && document.querySelector(".stage").textContent.includes("You\'re all set")'),'with every ask parked, Home is all set and What\'s in Play keeps them');capture('empty');
  role("What's in Play");ck(ev('return document.querySelectorAll(".overview-row").length===4 && document.querySelector(".overview").textContent.includes("Parked · Unresolved")'),'all four parked asks remain recoverable');
  ck(ev('const e=document.querySelector(".overview");e.scrollTop=e.scrollHeight;const c=[...e.querySelectorAll(".detail")].find(d=>d.textContent.includes("Partial account view"));if(!c)return false;const r=c.getBoundingClientRect(),b=e.getBoundingClientRect();return r.top>=b.top-1 && r.bottom<=b.bottom+1'),'overview reaches its bounded coverage label');capture('overview-bottom');
  for(const a of (await get()).record.asks)await change({kind:'resume',id:a.id});
  const source=(await get()).record.asks.find(a=>a.id==='ask-pricing');
  for(let i=0;i<2;i++) {
    await change({kind:'subject',subject:{id:'edge-'+i,title:i?'Long report '.repeat(20):'Contract Review',project:{id:'edge-project-'+i,name:i?'Studio / Evidence Review':'Operations'}}});
    await change({kind:'ask',id:'ask-edge-'+i,subject:'edge-'+i,content:{question:i?'Review the exact constraints before release? '.repeat(30):'Approve the amended review boundaries?',summary:i?'Constraint evidence remains separate from direction. '.repeat(170):'A fixture-only boundary review.',blocking:'The external review depends on this answer',dueAt:null,sources:source.sources}});
  }
  home();ck(ev('return document.querySelectorAll(".ask-card").length===3 && document.querySelectorAll(".ask-row").length===3 && (()=>{const o=document.querySelector(".also"),r=document.querySelector(".ask-rows");return o&&r&&o.textContent.includes("1 more for now")&&(o.compareDocumentPosition(r)&Node.DOCUMENT_POSITION_FOLLOWING)&&r.querySelector(".ask-row").textContent.length>0})()'),'four pressing asks yield three cards plus an explicitly labelled leading overflow row');capture('overflow');
  for(const theme of ['spotlight','swiss','editorial','terminal','brutal','bento','agenda'])for(const appearance of ['light','dark']) {
    setTheme(theme,appearance);ab('set','viewport','390','844','2');
    ck(fits(),theme+'/'+appearance+' long overflow Home fits at 390px');ck(ev('return [...document.querySelectorAll(".tc-q,.ar .t")].every(e=>e.getBoundingClientRect().width>=150)'),theme+'/'+appearance+' card questions and row titles keep a readable width at 390px');capture(theme+'-'+appearance+'-narrow');
  }
  ab('set','viewport','1280','900','2');setTheme('spotlight','light');
  ev('document.querySelector(".ask-row:first-of-type").focus();');ck(ev('const r=document.querySelector(".ask-row:first-of-type").getBoundingClientRect(),d=document.querySelector(".dock .composer").getBoundingClientRect();return r.top<d.top && r.top>=0'),'keyboard focus scrolls a covered ask row above the dock');
  ck(ev('return [...document.querySelectorAll(".tc-w")].every(e=>e.scrollWidth<=e.clientWidth||getComputedStyle(e).textOverflow==="ellipsis"&&e.clientWidth>0&&e.getBoundingClientRect().right<=e.closest(".tc").getBoundingClientRect().right+1)'),'long card wait reasons end with an ellipsis inside the card');
  ev('document.querySelector(".ask-row:first-of-type").scrollIntoView({block:"center"});');ab('click','.ask-row:first-of-type');wait('!!document.querySelector("#cue-draft")');
  ck(ev('return document.querySelector(".summary").textContent.length>8000'),'the long source-grounded fixture readout is rendered, not truncated');
  ev('const e=document.querySelector("#cue-draft");e.value="Keep this unsent while inspecting the evidence.";e.dispatchEvent(new Event("input",{bubbles:true}));e.focus();e.setSelectionRange(4,18,"backward");const s=document.querySelector(".subject-scroll");s.scrollTop=s.scrollHeight;');
  const state=()=>ev('const e=document.querySelector("#cue-draft"),s=document.querySelector(".subject-scroll");return {text:e.value,start:e.selectionStart,end:e.selectionEnd,direction:e.selectionDirection,scroll:s.scrollTop};');
  const before=state();ck(before.scroll>0,'long subject exercises nonzero scroll and a backward selection');
  role('See Evidence');wait('!!document.querySelector(".ev-summary .ev-source")');ab('click','.ev-summary .ev-source');wait("document.querySelector('.side .column')?.dataset.complete==='1'");role('Close');
  ck(JSON.stringify(before)===JSON.stringify(state()),'evidence Close preserves the long subject draft, backward selection and nonzero scroll');
  capture('long-subject-return');role('‹ Home');
  ab('click','.deck .work-toggle');wait('!!document.querySelector("#work.drawer")');role('Project actions for Product');ab('find','role','menuitem','click','--name','Rename','--exact');
  ab('fill','input.rename','Product Planning');ab('press','Enter');
  wait('!![...document.querySelectorAll("#work .phead")].find(e=>e.textContent.includes("Product Planning"))');
  ck(JSON.parse(await new Promise((ok,no)=>http.get(base+'api/projects',{agent:false},res=>{let t='';res.on('data',c=>t+=c);res.on('end',()=>ok(t));}).on('error',no))).some(p=>p.name==='Product Planning'),'project rename in the Work drawer goes through the retained projects API');capture('work-renamed');
  ev('document.querySelector("#work .group-toggle").focus()');ab('press','Escape');
  // Work was opened with the pointer, so Escape drops focus rather than ringing the Work button (f643c91). The drawer
  // slides out over 150 ms first.
  ev('for(let i=0;i<20&&document.querySelector("#work");i++)await new Promise(r=>setTimeout(r,50));');
  ck(ev('return !document.querySelector("#work") && (document.activeElement===document.body || !document.activeElement) && !document.querySelector(":focus-visible")'),'Escape closes Work after the rename and leaves no focus ring after a pointer open');
  home();
  ab('network','route',base+'api/cue','--abort');ab('open',base);wait('!!document.querySelector(".boot.now[role=alert]")');
  ck(ev('const b=document.querySelector(".boot.now");return b.textContent.includes("Couldn\'t Load Home") && b.textContent.includes("Cue couldn\'t open what it keeps") && [...b.querySelectorAll("button")].some(x=>x.textContent==="Try Again") && !document.querySelector(".quiet-h") && !document.querySelector(".ask-card")'),'network failure is visible, not an empty-success arrival');capture('network-error');ab('network','unroute');home();
  ck(ev('return !!document.querySelector(".home") && !document.querySelector(".error")'),'fresh read recovers from the transport failure');
  fs.writeFileSync(dir+'/results.json',JSON.stringify(results,null,2));console.log(results.length+' edge assertions passed');
} finally {ab('close');}
