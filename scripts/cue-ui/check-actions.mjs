// Chat menu actions that go through the Amp CLI (docs/amp-routes.md): Work shows each change at once, before the
// preview answers (about 0.4 s, like the CLI), and a refusal undoes it with a message. "Research connection error" is
// the fixture chat the preview refuses to change (server/preview.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const base=process.env.CUE_UI_BASE??'http://127.0.0.1:31475/', dir=process.cwd()+'/.amp/in/orb-backup/cue-ui-actions';fs.mkdirSync(dir,{recursive:true});
const ab=(...a)=>{const r=JSON.parse(execFileSync('agent-browser',['--namespace','cue-m2','--session','cue-actions',...a,'--json'],{encoding:'utf8',timeout:30000}));if(!r.success)throw Error(JSON.stringify(r));return r.data;};
const ev=c=>ab('eval',`(async()=>{${c}})()`).result;const wait=c=>ab('wait','--fn',c,'--timeout','15000');
const ck=(x,n)=>{assert.ok(x,n);console.log('PASS '+n);};
const shot=n=>{ev('await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));');ab('screenshot',dir+'/'+n+'.png');};
const S=JSON.stringify;
const row=t=>`[...document.querySelectorAll("#work .row.item")].find(r=>r.querySelector(".label")?.textContent.trim()===${S(t)})`;
const has=t=>ev(`return !!${row(t)}`);
const openWork=()=>{if(!ev('return !!document.querySelector("#work.drawer")')){ab('click','.deck .work-toggle');wait('!!document.querySelector("#work.drawer .group-head")');}};
// Right-click the row, then pick the menu item; returns how long after the click the check ran.
const pick=(t,item)=>{ev(`${row(t)}.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:200,clientY:200}))`);wait('!!document.querySelector(".menu[role=menu]")');
  ev(`[...document.querySelectorAll(".menu [role=menuitem]")].find(b=>b.textContent.trim().startsWith(${S(item)})).click()`);};
// True when the change shows within 150 ms of the click, before the preview's 0.4 s answer.
const soon=c=>ev(`const t=performance.now();while(performance.now()-t<150){if(${c})return true;await new Promise(r=>setTimeout(r,10));}return false`);
try{
  ab('open',base);ab('set','viewport','1280','900','2');ab('open',base);wait('!!document.querySelector(".hero")');
  openWork();
  ck(has('Older scope question') && has('Research connection error'),'Work lists both fixture chats');

  // Archive: gone at once, and still gone after a reload, once the preview did it.
  pick('Older scope question','Archive');
  ck(soon(`!${row('Older scope question')}`),'Archive hides the chat within 150 ms, before the CLI answers');
  ev('await new Promise(r=>setTimeout(r,900))');ab('open',base);wait('!!document.querySelector(".hero")');openWork();
  ck(!has('Older scope question'),'after a reload the archived chat stays out of Work');

  // A refusal: hidden at once, back with a message once the preview refuses.
  pick('Research connection error','Archive');
  ck(soon(`!${row('Research connection error')}`),'Archive hides a chat at once even when Amp will refuse');
  wait(`!!${row('Research connection error')} && !!document.querySelector(".toast")`);
  ck(ev('return document.querySelector(".toast").textContent.includes("Couldn\'t archive “Research connection error”. It\'s back where it was.")'),'a refused archive brings the chat back and says so');
  shot('archive-refused');
  ev('document.querySelector(".toast button")?.click()');

  // Rename: the new title shows at once and stays after a reload; a refused rename puts the old title back with a message.
  const rename=(t,to)=>{pick(t,'Rename');wait('!!document.querySelector("#work input.rename")');
    ev(`const i=document.querySelector("#work input.rename");i.value=${S(to)};i.dispatchEvent(new Event("input",{bubbles:true}));i.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))`);};
  rename('Buyer research','Buyer interviews');
  ck(soon(`!!${row('Buyer interviews')}`),'Rename shows the new title within 150 ms');
  ev('await new Promise(r=>setTimeout(r,900))');ab('open',base);wait('!!document.querySelector(".hero")');openWork();
  ck(has('Buyer interviews') && !has('Buyer research'),'after a reload Work shows the new title');
  rename('Research connection error','Renamed by mistake');
  ck(soon(`!!${row('Renamed by mistake')}`),'a rename shows at once even when Amp will refuse');
  wait(`!!${row('Research connection error')} && !!document.querySelector(".toast")`);
  ck(ev('return document.querySelector(".toast").textContent.includes("Couldn\'t rename “Research connection error”.") && !document.querySelector("#work").textContent.includes("Renamed by mistake")'),'a refused rename puts the old title back and says so');
  shot('rename-refused');
  ev('document.querySelector(".toast button")?.click()');

  // Unarchive in Settings > Archived: shown as restored at once, and the chat is back in Work.
  ab('open',base+'?settings=1');wait('!!document.querySelector("#tab-archived")');ab('click','#tab-archived');
  wait('[...document.querySelectorAll(".archived li")].some(l=>l.textContent.includes("Older scope question"))');
  ev('[...document.querySelectorAll(".archived li")].find(l=>l.textContent.includes("Older scope question")).querySelector("button").click()');
  ck(soon('[...document.querySelectorAll(".archived li")].find(l=>l.textContent.includes("Older scope question"))?.querySelector("button")?.textContent.trim()==="Open"'),'Restore shows Open within 150 ms');
  shot('unarchive');
  ev('await new Promise(r=>setTimeout(r,900))');ab('open',base);wait('!!document.querySelector(".hero")');openWork();
  ck(has('Older scope question'),'the unarchived chat is back in Work');
  shot('work-after');

  // Delete, after the confirmation: gone at once and after a reload; a refused delete comes back with a message.
  const del=t=>{pick(t,'Delete');wait('!!document.querySelector(".actions button.danger")');ev('document.querySelector(".actions button.danger").click()');};
  del('Older scope question');
  ck(soon(`!${row('Older scope question')}`),'Delete hides the chat within 150 ms of confirming');
  ev('await new Promise(r=>setTimeout(r,900))');ab('open',base);wait('!!document.querySelector(".hero")');openWork();
  ck(!has('Older scope question'),'after a reload the deleted chat stays gone');
  del('Research connection error');
  ck(soon(`!${row('Research connection error')}`),'Delete hides a chat at once even when Amp will refuse');
  wait(`!!${row('Research connection error')} && !!document.querySelector(".toast")`);
  ck(ev('return document.querySelector(".toast").textContent.includes("Couldn\'t delete “Research connection error”. It\'s back where it was.")'),'a refused delete brings the chat back and says so');
  shot('delete-refused');
  console.log('actions: all passed');
}finally{try{ab('close');}catch{}}
