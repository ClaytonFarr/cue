import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const root=process.cwd(), session='cue-check', base=process.env.CUE_UI_BASE??'http://127.0.0.1:31475/';
const dir=root+'/.amp/in/orb-backup/cue-ui-check'; fs.mkdirSync(dir,{recursive:true});
const ab=(...args)=>{const r=JSON.parse(execFileSync('agent-browser',['--namespace','cue-m2','--session',session,...args,'--json'],{encoding:'utf8',timeout:30000}));if(!r.success)throw Error(JSON.stringify(r));return r.data;};
const ev=body=>ab('eval',`(async()=>{${body}})()`).result;
const wait=code=>ab('wait','--fn',code,'--timeout','15000');
const role=name=>ab('find','role','button','click','--name',name,'--exact');
const settled=()=>ev('await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));');
const screenshot=name=>{settled();ab('screenshot',`${dir}/${name}.png`);};
// Settings > Appearance owns theme and mode (b2d97bb); Home then reloads with them.
const setTheme=(id,mode)=>{ab('open',base+'?settings=1');wait('!!document.querySelector("select#theme")');ab('select','select#theme',id);ab('click',`.seg label:has(input[value="${mode}"])`);
  ab('open',base);wait('!!document.querySelector(".stage .home") && !!document.querySelector(".dock .composer")');const t=ev('return JSON.parse(localStorage.getItem("amc-cue-appearance:/"))');assert.equal(`${t.id}/${t.appearance}`,`${id}/${mode}`);ev('await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));');};
const checks=[];
const check=(value,name)=>{assert.ok(value,name);checks.push(name);console.log('PASS '+name);};
const draft=()=>ev(`const e=document.querySelector('#cue-draft'),s=document.querySelector('.subject-scroll');return {text:e.value,start:e.selectionStart,end:e.selectionEnd,direction:e.selectionDirection,scroll:s.scrollTop,focus:document.activeElement===e};`);
const noOverflow=()=>ev(`return document.documentElement.scrollWidth<=innerWidth && [...document.querySelectorAll('.cue .home,.cue .subject-scroll,.cue .side,.cue .overview')].filter(e=>e.getClientRects().length).every(e=>e.scrollWidth<=e.clientWidth+1);`);
try {
  ab('open',base);ab('set','viewport','1280','900','2');wait("document.querySelectorAll('.ask-card').length===2");
  check(ev('return document.title==="Cue" && !location.search && document.querySelectorAll(".ask-row").length===2'),'root is Cue with two pressing asks and two nonpressing rows');
  for(const id of ['spotlight','swiss','editorial','terminal','brutal','bento','agenda'])for(const mode of ['light','dark']){
    setTheme(id,mode);settled();
    check(noOverflow(),`${id}/${mode} Home does not overflow`);screenshot(`${id}-${mode}-home`);
    ab('click','.ask-card[data-ask="ask-pricing"]');wait('!!document.querySelector("#cue-draft")');
    ab('fill','#cue-draft','Wait for the tax check; keep the copy unpublished.');
    check(noOverflow(),`${id}/${mode} subject does not overflow`);screenshot(`${id}-${mode}-subject`);
    role("What's in Play");ev('await Promise.all(document.querySelector(".side.over").getAnimations().map(a=>a.finished));');check(noOverflow(),`${id}/${mode} overview fits`);check(ev('const e=document.querySelector(".side.over");return getComputedStyle(e).opacity==="1" && document.activeElement?.closest(".side.over")!==null'),`${id}/${mode} overview is opaque and holds focus`);screenshot(`${id}-${mode}-overview`);role('Close');
    role('Details');wait("document.querySelector('.side .column')?.dataset.complete==='1'");
    check(ev('return document.querySelectorAll(".side textarea").length===0 && document.querySelector("#cue-draft").value==="Wait for the tax check; keep the copy unpublished."'),'evidence is read-only and retains the named draft');
    check(noOverflow(),`${id}/${mode} evidence fits`);screenshot(`${id}-${mode}-evidence`);role('Close');role('‹ Home');
  }
  setTheme('spotlight','light');
  ab('click','.ask-card[data-ask="ask-pricing"]');ab('fill','#cue-draft','Keep the annual price unchanged until tax is verified.');
  ev('const e=document.querySelector("#cue-draft");e.focus();e.setSelectionRange(9,25,"backward");');
  const before=draft();
  ev('const r=await fetch("/api/cue-preview/incoming",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});if(!r.ok)throw Error(await r.text());');
  wait('!!document.querySelector(".hold")');
  const after=draft();check(JSON.stringify(before)===JSON.stringify(after),'incoming evidence retains text, selection, scroll and focus');
  check(ev('return document.querySelector(".subject h1").textContent==="Change checkout before the launch?"'),'incoming evidence does not silently replace the active question');
  check(ev('return ![...document.querySelectorAll(".actions button")].some(b=>b.innerText.trim()==="Already Handled")'),'Already Handled is not offered while new evidence waits for review');screenshot('incoming-held');
  role('Details');role('Open the whole chat');wait('!!document.querySelector(".work-view .composer textarea")');
  ab('fill','.work-view .composer textarea','A separate Work follow-up, not the Cue direction.');
  role('← Back to Annual Pricing');
  check(JSON.stringify(draft())===JSON.stringify(after),'Open the whole chat has a separate draft and returns to the Cue selection and focus');
  role('Decide Later');wait('document.querySelector(".reason")?.parentElement.textContent.includes("Parked until")');role('‹ Home');
  check(ev('return ![...document.querySelectorAll(".ask-card")].some(e=>e.textContent.includes("Annual Pricing"))'),'indefinitely parked ask leaves Needs You, not unresolved history');
  role("What's in Play");ab('click','.overview-row[data-ask="ask-pricing"]');wait('!!document.querySelector("#cue-draft")');
  check(ev('return document.querySelector("#cue-draft").value==="Keep the annual price unchanged until tax is verified."'),'parked subject recovers its own draft');
  role('Bring Back Now');role('‹ Home');
  ab('set','viewport','390','844','2');settled();check(noOverflow(),'390px Home has no horizontal overflow');screenshot('narrow-home');
  ab('click','.ask-card[data-ask="ask-pricing"]');role('Details');
  check(ev('return document.activeElement?.textContent.includes("Back to Annual Pricing") && !!document.querySelector(".primary[inert]")'),'narrow evidence moves keyboard focus to named return and inerts the primary surface');
  check(noOverflow(),'390px evidence has no horizontal overflow');screenshot('narrow-evidence');ab('press','Escape');
  check(ev('return !document.querySelector(".side") && document.activeElement.textContent==="Details"'),'Escape restores focus to the Details opener');
  ev('localStorage.setItem("amc-cue-appearance:/", "null")');ab('open',base);wait('!!document.querySelector(".hero")');check(true,'malformed appearance preference cannot prevent startup');
  fs.writeFileSync(`${dir}/results.json`,JSON.stringify({checks},null,2));
  console.log(`${checks.length} UI assertions passed; screenshots: ${dir}`);
} finally {ab('close');}
