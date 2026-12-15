// Rail and Work (db7b126, f643c91, b82720f, a074fb2, 3b5276d): the rail is Home, Boxes, Settings, with a quieter Work below Boxes; Work is a temporary drawer with Pinned, Projects,
// No Project; schedules show on the chat or Space they wake; Boxes lists its boxes on its own page.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const base=process.env.CUE_UI_BASE??'http://127.0.0.1:31475/', dir=process.cwd()+'/.amp/in/orb-backup/cue-ui-rail';fs.mkdirSync(dir,{recursive:true});
const ab=(...a)=>{const r=JSON.parse(execFileSync('agent-browser',['--namespace','cue-m2','--session','cue-rail',...a,'--json'],{encoding:'utf8',timeout:30000}));if(!r.success)throw Error(JSON.stringify(r));return r.data;};
const ev=c=>ab('eval',`(async()=>{${c}})()`).result;const wait=c=>ab('wait','--fn',c,'--timeout','15000');
const ck=(x,n)=>{assert.ok(x,n);console.log('PASS '+n);};
const shot=n=>{ev('await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));');ab('screenshot',dir+'/'+n+'.png');};
// The drawer slides out over 150 ms (f643c91), so a closed check waits for it to leave the page.
const open=()=>ev('for(let i=0;i<20&&document.querySelector("#work.drawer");i++)await new Promise(r=>setTimeout(r,50));return !!document.querySelector("#work.drawer")');
const opened=()=>!!ev('return !!document.querySelector("#work.drawer")');
const expanded=()=>ev('return document.querySelector(".deck .work-toggle").getAttribute("aria-expanded")');
const rowsIn=g=>ev(`const h=[...document.querySelectorAll("#work .group-toggle")].find(b=>b.textContent.trim()===${JSON.stringify(g)}).closest(".group-head");const out=[];for(let e=h.nextElementSibling;e&&!e.classList.contains("group-head");e=e.nextElementSibling)out.push(...[...e.querySelectorAll(".row.item")].map(r=>r.querySelector(".label")?.textContent.trim()??r.textContent.trim()));return out;`);
try{
  ab('open',base);ab('set','viewport','1280','900','2');ab('open',base);wait('!!document.querySelector(".hero")');
  ck(JSON.stringify(ev('return [...document.querySelectorAll("nav.rail [data-rail]")].map(b=>b.dataset.rail)'))==='["home","boxes","settings"]','rail is Home, Boxes, Settings');
  ck(!open() && expanded()==='false','Work starts closed: no docked sidebar');
  ck(ev('return !document.querySelector("nav.rail .dot") && document.querySelector("[data-rail=home]").getAttribute("aria-label")==="Home"'),'Home carries no unread dot');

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
  // f643c91: a card that slides in, 8px from the window's top and bottom, with rounded corners. Wait for the slide to end.
  ev('await new Promise(r=>setTimeout(r,400));');
  ck(ev('const w=document.querySelector("#work"),d=w.getBoundingClientRect(),r=document.querySelector("nav.rail").getBoundingClientRect(),cs=getComputedStyle(w);return cs.position==="fixed" && Math.abs(d.left-r.right)<1 && Math.abs(d.top-8)<1 && Math.abs(innerHeight-d.bottom-8)<1 && parseFloat(cs.borderTopLeftRadius)>0 && cs.transform==="none"'),'the drawer is a card over the page beside the rail, inset top and bottom, at rest');
  shot('work-drawer');
  ab('click','.hero');ck(!open() && expanded()==='false','a click outside closes Work');

  // Keyboard: Enter on the Work button moves focus in; Escape closes and returns focus to the button.
  ev('document.querySelector(".deck .work-toggle").focus()');ab('press','Enter');wait('!!document.querySelector("#work.drawer")');
  ck(ev('return document.querySelector("#work").contains(document.activeElement)'),'opening Work from the keyboard moves focus into it');
  ab('press','Escape');ck(!open() && ev('return document.activeElement===document.querySelector(".deck .work-toggle")'),'Escape closes Work and returns focus to the Work button');
  ab('press','Meta+b');wait('!!document.querySelector("#work.drawer")');ck(opened(),'Cmd+B opens Work');
  ab('press','Meta+b');ck(!open(),'Cmd+B again closes Work');
  ab('press','Meta+,');wait('new URLSearchParams(location.search).get("settings")==="1" && !!document.querySelector("#updates-heading, #appearance-heading")');
  ck(ev('return !!document.querySelector("#voice-heading")'),'Cmd+, opens Settings with Voice');
  ev('history.back()');wait('!!document.querySelector(".deck .work-toggle")');
  // The rail's Work (below Boxes): a toggle for the drawer, never a current section.
  const railWork=()=>ev('const b=document.querySelector("nav.rail .work");return [b.getAttribute("aria-expanded"),b.hasAttribute("aria-current")]');
  ab('click','nav.rail .work');wait('!!document.querySelector("#work.drawer")');ck(JSON.stringify(railWork())==='["true",false]','the rail\'s Work opens Work, expanded and never current');
  ck(ev('return !document.querySelector("nav.rail .work .tip")'),'its tooltip hides while Work is open');
  ab('click','nav.rail .work');ck(!open(),'the rail\'s Work again closes Work');
  ev('document.querySelector("nav.rail .work").focus()');ab('press','Enter');wait('!!document.querySelector("#work.drawer")');
  ab('press','Escape');ck(!open() && ev('return document.activeElement===document.querySelector("nav.rail .work")'),'Escape returns focus to the rail\'s Work after a keyboard open');

  // A pick opens the chat and closes the drawer; the chat's header carries its schedules.
  ab('click','.deck .work-toggle');wait('!!document.querySelector("#work.drawer")');
  ev('[...document.querySelectorAll("#work .children .row.item")].find(r=>r.textContent.includes("Reading layout evidence")).click()');
  wait('new URL(location).searchParams.get("chat")==="T-preview-client"');
  ck(!open(),'choosing a chat in Work opens it and closes the drawer');
  wait('!!document.querySelector("header .chip")');
  ck(ev('return document.querySelector("header .chip").getAttribute("aria-label")==="Schedules: 2 schedules, last run failed"'),'the chat header shows its two schedules and the failed last run');
  // Schedules open in the content area in place of the transcript (599cf05), not as a header dialog.
  ab('click','header .chip');wait('!!document.querySelector(".sv li")');
  ck(ev('const t=document.querySelector(".sv").textContent;return document.querySelector("header .chip").getAttribute("aria-pressed")==="true" && new URL(location).searchParams.get("view")==="schedules" && t.includes("Morning work digest") && t.includes("Recheck the export") && t.includes("Paused") && !t.includes("Interview recruiting")'),'the schedules view lists this chat\'s schedules only, with the paused one marked');
  shot('chat-schedules');ab('click','header .chip');wait('!document.querySelector(".sv")');

  // A chat's header carries a quiet Work button (b82720f); the drawer reports itself on that button too.
  ab('click','header .work-toggle');wait('!!document.querySelector("#work.drawer")');
  ck(ev('return document.querySelector("header .work-toggle").getAttribute("aria-expanded")==="true"'),'the chat header\'s Work button opens Work');
  ab('click','header .work-toggle');ck(!open(),'the chat header\'s Work button closes Work again');

  // A Space (a074fb2): its name heads the thread list and opens its conversation, with no label of its own.
  ab('open',base+'?space=T-preview-welcome');wait('!!document.querySelector(".space .head .row.main")');
  ck(ev('const h=document.querySelector(".space .head");return h.querySelector(".row.main.selected .label").textContent.trim()==="Cloud preview" && !!h.querySelector(".work-toggle") && document.querySelector("section.chat h1").textContent.trim()==="Cloud preview" && !document.querySelector(".space").textContent.match(/Main Conversation|\\bPosts\\b|\\bChats\\b/)'),'a Space\'s list is headed by its name, which is its conversation, with a Work button');
  shot('space');
  ab('click','.space .head .work-toggle');wait('!!document.querySelector("#work.drawer")');ck(opened(),'the Space list\'s Work button opens Work');ab('press','Escape');ck(!open(),'Escape closes it');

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
