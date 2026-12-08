// Rail and Work (db7b126, 3b5276d): the rail is Home, Boxes, Settings; Work is a temporary drawer with Pinned, Projects,
// No Project; schedules show on the chat or Space they wake; Boxes lists its boxes on its own page.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const base=process.env.CUE_UI_BASE??'http://127.0.0.1:31475/', dir=process.cwd()+'/.amp/in/orb-backup/cue-ui-rail';fs.mkdirSync(dir,{recursive:true});
const ab=(...a)=>{const r=JSON.parse(execFileSync('agent-browser',['--namespace','cue-m2','--session','cue-rail',...a,'--json'],{encoding:'utf8',timeout:30000}));if(!r.success)throw Error(JSON.stringify(r));return r.data;};
const ev=c=>ab('eval',`(async()=>{${c}})()`).result;const wait=c=>ab('wait','--fn',c,'--timeout','15000');
const ck=(x,n)=>{assert.ok(x,n);console.log('PASS '+n);};
const shot=n=>{ev('await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));');ab('screenshot',dir+'/'+n+'.png');};
const open=()=>ev('return !!document.querySelector("#work.drawer")');
const expanded=()=>ev('return document.querySelector(".deck .work-toggle").getAttribute("aria-expanded")');
const rowsIn=g=>ev(`const h=[...document.querySelectorAll("#work .group-toggle")].find(b=>b.textContent.trim()===${JSON.stringify(g)}).closest(".group-head");const out=[];for(let e=h.nextElementSibling;e&&!e.classList.contains("group-head");e=e.nextElementSibling)out.push(...[...e.querySelectorAll(".row.item")].map(r=>r.querySelector(".label")?.textContent.trim()??r.textContent.trim()));return out;`);
try{
  ab('open',base);ab('set','viewport','1280','900','2');ab('open',base);wait('!!document.querySelector(".hero")');
  ck(JSON.stringify(ev('return [...document.querySelectorAll("nav.rail [data-rail]")].map(b=>b.dataset.rail)'))==='["home","boxes","settings"]','rail is Home, Boxes, Settings');
  ck(!open() && expanded()==='false','Work starts closed: no docked sidebar');

  // Pointer: the Work button opens the drawer; a click outside closes it.
  ab('click','.deck .work-toggle');wait('!!document.querySelector("#work.drawer .group-head")');
  ck(expanded()==='true','the Work button opens the drawer and reports it expanded');
  ck(JSON.stringify(ev('return [...document.querySelectorAll("#work .group-toggle")].map(b=>b.textContent.trim())'))==='["Pinned","Projects","No Project"]','Work lists Pinned, Projects and No Project, without Recent, Spaces or Scheduled');
  ck(JSON.stringify(rowsIn('Pinned'))==='["Cloud preview"]','Pinned holds the pinned chat');
  const loose=rowsIn('No Project');
  ck(loose.includes('Research connection error') && !loose.includes('Cloud preview') && !loose.includes('Reading layout evidence') && !loose.includes('Buyer research'),'No Project holds chats outside a project, not pinned or project chats');
  ck(ev('return [...document.querySelectorAll("#work .phead")].map(b=>b.textContent.trim()).join("|")==="Product|Marketing|Studio|Field Notes" && [...document.querySelectorAll("#work .children .row.item")].some(r=>r.textContent.includes("Reading layout evidence"))'),'Projects nest their chats');
  ck(ev('return !document.querySelector("#work").textContent.match(/\\bPuck\\b|New Chat/)'),'Puck and New Chat are not in Work');
  ck(ev('const rows=[...document.querySelectorAll("#work .row.item")];const of=t=>rows.filter(r=>r.textContent.includes(t)),has=t=>of(t).length>0&&of(t).every(r=>r.querySelector(".sched[aria-label=Scheduled]"));return has("Reading layout evidence") && has("Buyer research") && of("Cloud preview").length>0 && of("Cloud preview").every(r=>!r.querySelector(".sched"))'),'a chat with a schedule carries a clock in Work, and only that chat');
  ck(ev('const d=document.querySelector("#work").getBoundingClientRect(),r=document.querySelector("nav.rail").getBoundingClientRect();return getComputedStyle(document.querySelector("#work")).position==="fixed" && Math.abs(d.left-r.right)<1 && d.top===0 && Math.abs(d.bottom-innerHeight)<1'),'the drawer sits over the page, top to bottom beside the rail');
  shot('work-drawer');
  ab('click','.hero');ck(!open() && expanded()==='false','a click outside closes Work');

  // Keyboard: Enter on the Work button moves focus in; Escape closes and returns focus to the button.
  ev('document.querySelector(".deck .work-toggle").focus()');ab('press','Enter');wait('!!document.querySelector("#work.drawer")');
  ck(ev('return document.querySelector("#work").contains(document.activeElement)'),'opening Work from the keyboard moves focus into it');
  ab('press','Escape');ck(!open() && ev('return document.activeElement===document.querySelector(".deck .work-toggle")'),'Escape closes Work and returns focus to the Work button');
  ab('press','Meta+b');wait('!!document.querySelector("#work.drawer")');ck(open(),'Cmd+B opens Work');
  ab('press','Meta+b');ck(!open(),'Cmd+B again closes Work');

  // A pick opens the chat and closes the drawer; the chat's header carries its schedules.
  ab('click','.deck .work-toggle');wait('!!document.querySelector("#work.drawer")');
  ev('[...document.querySelectorAll("#work .children .row.item")].find(r=>r.textContent.includes("Reading layout evidence")).click()');
  wait('new URL(location).searchParams.get("chat")==="T-preview-client"');
  ck(!open(),'choosing a chat in Work opens it and closes the drawer');
  wait('!!document.querySelector("header .chip")');
  ck(ev('return document.querySelector("header .chip").getAttribute("aria-label")==="Schedules: 2 schedules, last run failed"'),'the chat header shows its two schedules and the failed last run');
  ab('click','header .chip');wait('!!document.querySelector("[role=dialog][aria-label=Schedules]")');
  ck(ev('const t=document.querySelector("[role=dialog][aria-label=Schedules]").textContent;return t.includes("Morning work digest") && t.includes("Recheck the export") && t.includes("Paused") && !t.includes("Interview recruiting")'),'the schedules panel lists this chat\'s schedules only, with the paused one marked');
  shot('chat-schedules');ab('press','Escape');

  ab('open',base+'?rail=scheduled&item=A-preview-digest');wait('!!document.querySelector(".hero")');
  ck(ev('return document.querySelector("[data-rail=home]").getAttribute("aria-current")==="page"'),'an old ?rail=scheduled link opens Home');

  // Boxes: the empty state, then a mocked list, on its own page.
  ab('click','[data-rail=boxes]');wait('!!document.querySelector(".rail-main h2")');
  ck(ev('return new URL(location).searchParams.get("rail")==="boxes" && document.querySelector("[data-rail=boxes]").getAttribute("aria-current")==="page" && document.querySelector(".rail-main h2").textContent==="No boxes" && !document.querySelector("#work")'),'Boxes opens its own page and says when there are no boxes');
  ab('network','route','**/api/boxes','--body',JSON.stringify([{id:'b1',name:'site',namespace:'fixture'},{id:'b2',name:'tools',namespace:'fixture'}]));
  ab('open',base+'?rail=boxes');wait('document.querySelectorAll(".rail-main .boxes .row").length===2');
  ck(ev('return [...document.querySelectorAll(".rail-main .boxes .row")].map(r=>r.textContent.trim()).join("|")==="fixture/site|fixture/tools"'),'Boxes lists its boxes');shot('boxes');
  ab('click','.rail-main .boxes .row');wait('document.querySelector(".rail-main h1").textContent==="fixture/site"');
  ck(ev('return !!document.querySelector(".rail-main a[href=\'https://ampcode.com/boxes\']") && !document.querySelector(".rail-main .boxes")'),'a box opens its own page with Open in Amp');
  ab('click','.rail-main .link');wait('document.querySelector(".rail-main h1").textContent==="Boxes"');ck(ev('return document.querySelectorAll(".rail-main .boxes .row").length===2'),'‹ All Boxes returns to the list');
  ab('network','unroute');
  console.log('ALL PASS');
}finally{try{ab('close')}catch{}}
