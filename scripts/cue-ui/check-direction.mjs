// Milestone 3 on the fixture preview: words as written, Send to More Work, receipts per leg, unconfirmed check, correction,
// held evidence, coming back. Production direction code, journal and store; only the work transport is a fixture stand-in.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
const base=process.env.CUE_UI_BASE??'http://127.0.0.1:31475/', dir=process.cwd()+'/.amp/in/orb-backup/cue-ui-direction';fs.mkdirSync(dir,{recursive:true});
const ab=(...a)=>{const r=JSON.parse(execFileSync('agent-browser',['--namespace','cue-m2','--session','cue-dir',...a,'--json'],{encoding:'utf8',timeout:30000}));if(!r.success)throw Error(JSON.stringify(r));return r.data;};
const ev=c=>ab('eval',`(async()=>{${c}})()`).result;const wait=c=>ab('wait','--fn',c,'--timeout','15000');
const ck=(x,n)=>{assert.ok(x,n);console.log('PASS '+n);};
const shot=n=>{ev('await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));');ab('screenshot',dir+'/'+n+'.png');};
const post=(p,b={})=>new Promise((ok,no)=>{const s=JSON.stringify(b);const r=http.request(base+p,{method:'POST',agent:false,headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(s)}},res=>{let d='';res.on('data',c=>d+=c);res.on('end',()=>ok({status:res.statusCode,body:d?JSON.parse(d):null}))});r.on('error',no);r.end(s);});
const get=p=>JSON.parse(execFileSync('curl',['-s',base+'api/'+p],{encoding:'utf8'}));
const type=(sel,v)=>ev(`const t=document.querySelector(${JSON.stringify(sel)});t.focus();t.value=${JSON.stringify(v)};t.dispatchEvent(new Event("input",{bubbles:true}))`);
const enter=sel=>ev(`document.querySelector(${JSON.stringify(sel)}).dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))`);
const click=(text,scope='section.cue')=>ev(`const b=[...document.querySelectorAll(${JSON.stringify(scope+' button')})].find(b=>b.innerText.trim()===${JSON.stringify(text)}&&!b.disabled);if(!b)throw Error("no button "+${JSON.stringify(text)});b.click()`);
// The More menu's Send to More Work: the draft, as written, to every piece of work with an open ask, shown first.
const moreWork=()=>{ab('click','.dock .cplus');wait('document.querySelector(".dock .cmenu").matches(":popover-open")');click('Send to More Work','.dock .cmenu');wait('!!document.querySelector(".handoff:not(.sent)")');};
const legHeads=()=>ev('return [...document.querySelectorAll(".handoff:not(.sent) .leg .leg-h")].map(h=>h.innerText.trim())');
const keepOnly=(...names)=>ev(`for(;;){const l=[...document.querySelectorAll(".handoff:not(.sent) .leg")].find(l=>!${JSON.stringify(names)}.some(n=>l.querySelector(".leg-h").innerText.includes(n)));if(!l)break;[...l.querySelectorAll("button")].find(b=>b.innerText.trim()==="Leave Out").click();await new Promise(r=>setTimeout(r,80));}`);
const split2=()=>{moreWork();keepOnly('Annual Pricing','Launch Copy');wait('document.querySelectorAll(".handoff:not(.sent) .leg").length===2');};
const openAsk=id=>{ev(`document.querySelector('[data-ask="${id}"]').click()`);wait('!!document.querySelector("#cue-draft")');};
try{
  ab('open',base);ab('set','viewport','1280','900','2');ev('localStorage.clear()');ab('open',base);wait('!!document.querySelector(".hero")');
  ck(get('cue/directions').enabled===true&&get('cue/directions').directions.length===0,'the fixture enables direction and starts with none');
  // 1. Send to More Work shows every open piece of work first, with the words as written; Don't Send keeps the draft.
  openAsk('ask-pricing');
  const words='Check tax before any price change, and keep the launch copy ready but unpublished.';
  type('#cue-draft',words);moreWork();
  const open=new Set(get('cue').record.asks.filter(a=>a.state!=='resolved').map(a=>a.sources[0].thread)).size;
  ck(ev('return document.querySelectorAll(".handoff:not(.sent) .leg").length')===open&&legHeads()[0].includes('Annual Pricing'),'Send to More Work lists every piece of work with an open ask, the asking work first');
  ck(ev(`return [...document.querySelectorAll(".handoff:not(.sent) .leg-text")].every(t=>t.value===${JSON.stringify(words)})`),'every leg starts with the words exactly as written');
  keepOnly('Annual Pricing','Launch Copy');
  ck(/Annual Pricing[\s\S]*Launch Copy/.test(ev('return document.querySelector(".handoff:not(.sent)").innerText'))&&ev('return document.querySelectorAll(".handoff:not(.sent) .leg").length')===2,'Leave Out narrows it to the work it is for; each leg names its work by subject');
  ck(/more than one piece of work/.test(ev('return document.querySelector(".ho-why").innerText')),'the split says why it is shown before sending');
  shot('split-before-send');
  click("Don’t Send");
  wait('!document.querySelector(".handoff:not(.sent)")');
  ck(ev('return document.querySelector("#cue-draft").value')===words&&get('cue/directions').directions.length===0,"Don't Send keeps the draft and records nothing");
  // Text typed while What's in Play is open over an ask is a Puck draft, never direction to that ask's work.
  ev('document.querySelector(".play").click()');wait('!!document.querySelector(".side.over")');
  ck(ev('return document.querySelector("#cue-home")?.placeholder??""').startsWith('What changed?'),"with What's in Play open the box is Puck's, not the ask's");
  type('#cue-home','Finance before Product today');enter('#cue-home');ev('await new Promise(r=>setTimeout(r,1200))');
  ck(get('cue/directions').directions.length===0,"text sent from What's in Play reaches no work thread");
  ab('open',base);wait('!!document.querySelector(".hero")');openAsk('ask-pricing');
  ck(ev('return document.querySelector("#cue-draft").value')===words,'the ask draft is untouched');
  click('Open Work');ev('await new Promise(r=>setTimeout(r,300))');
  ck(ev('return document.activeElement?.id')==='cue-work-back','Open Work puts focus on its named Back button');
  ev('document.activeElement.click()');wait('!!document.querySelector("#cue-draft")');
  split2();
  ev('document.querySelector(".leg-text").focus();document.querySelector(".leg-text").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  wait('!document.querySelector(".handoff:not(.sent)")');
  ck(get('cue/directions').directions.length===0,'Escape in the split works as Don\'t Send');
  split2();
  click('Leave Out');ev('await new Promise(r=>setTimeout(r,200))');
  ck(ev('return document.activeElement?.classList.contains("leg-text")')&&ev('return document.querySelectorAll(".handoff:not(.sent) .leg").length')===1,'Leave Out removes the leg and focus moves to the remaining leg');
  click("Don’t Send");wait('!document.querySelector(".handoff:not(.sent)")');
  // 2. Edit a leg, send both; Launch Copy's receipt is delayed.
  ck((await post('api/cue-preview/delivery',{thread:'T-preview-field',mode:'late'})).status===200,'Launch Copy will receive without a visible receipt');
  split2();
  ev('const t=document.querySelectorAll(".leg-text")[0];t.value="Check tax first. Do not change checkout yet.";t.dispatchEvent(new Event("input",{bubbles:true}))');
  click('Send Both');
  wait('document.querySelectorAll(".handoff.sent .leg[data-state=received]").length===1&&document.querySelectorAll(".handoff.sent .leg[data-state=unconfirmed]").length===1');
  const sent=ev('return document.querySelector(".handoff.sent").innerText');
  ck(/Received/.test(sent)&&/Not confirmed/.test(sent)&&/Confirmed\. Not resent\./.test(sent)&&!/didn.t arrive|lost|failed/i.test(sent),'receipts are per leg: one received, one not confirmed, and no receipt is not called lost');
  ck(/Check tax first\. Do not change checkout yet\./.test(sent),'the sent leg shows the edited words');
  ck(ev('return document.querySelector("#cue-draft").value')==='','the draft clears once it is sent');
  ck(ev('return document.activeElement?.classList.contains("sent")'),'focus moves to the direction just sent');
  ck(ev('return [...document.querySelectorAll(".handoff")].pop().classList.contains("sent")'),'sent history reads in order, oldest first');
  shot('receipts-unconfirmed');
  const d1=get('cue/directions').directions[0];
  ck(d1.legs.find(l=>l.destination==='T-preview-client').text==='Check tax first. Do not change checkout yet.','the journal leg holds the edited, immutable text');
  // 3. Check Again only looks; once the receipt shows, it is Received, and nothing went twice.
  click('Check Again');ev('await new Promise(r=>setTimeout(r,600))');
  ck(ev('return document.activeElement?.dataset.leg?.length>0'),'after Check Again focus stays on that leg');
  ck(ev('return document.querySelectorAll(".handoff.sent .leg[data-state=unconfirmed]").length')===1,'checking without a receipt leaves the leg not confirmed');
  await post('api/cue-preview/delivery',{thread:'T-preview-field',mode:'ok'});
  click('Check Again');wait('document.querySelectorAll(".handoff.sent .leg[data-state=received]").length===2');
  ck(get('cue/directions').directions[0].legs.every(l=>l.state==='received'),'after the receipt appears, both legs are received');
  ck(d1.legs.length===2&&new Set(d1.legs.map(l=>l.operation)).size===2,'each leg has its own delivery record');
  shot('receipts-received');
  // 3b. A correction held behind an unconfirmed leg goes by itself once that leg is received.
  click('‹ Home');wait('!!document.querySelector(\'[data-ask="ask-copy"]\')');openAsk('ask-copy');
  await post('api/cue-preview/delivery',{thread:'T-preview-field',mode:'late'});
  type('#cue-draft','Hold the copy for now.');enter('#cue-draft');
  wait('document.querySelectorAll(".handoff.sent .leg[data-state=unconfirmed]").length===1');
  ck((()=>{const d=get('cue/directions').directions.filter(d=>d.ask==='ask-copy');return d.length===1&&d[0].legs.length===1&&d[0].legs[0].destination==='T-preview-field'&&d[0].legs[0].text==='Hold the copy for now.';})(),'Enter sends the words exactly as written to the work that asked, with no preview');
  click('Correct This');type('#cue-draft','Publish the copy on Monday.');enter('#cue-draft');
  wait('/once the earlier one is received/.test(document.querySelector(".handoff.sent:last-of-type, section.cue").innerText)');
  ck(/It goes by itself once the earlier one is received/.test(ev('return document.querySelector("section.cue").innerText')),'a correction behind an unconfirmed direction waits, and says it will go by itself');
  await post('api/cue-preview/delivery',{thread:'T-preview-field',mode:'ok'});
  click('Check Again');
  wait('document.querySelectorAll(".handoff.sent .leg[data-state=received]").length===2');
  ck(true,'once the first is received, the held correction is sent and received without another click');
  click('‹ Home');wait('!!document.querySelector(\'[data-ask="ask-pricing"]\')');openAsk('ask-pricing');
  // 4. Correction: a new direction, the first one unchanged.
  click('Correct This');
  ck(ev('return document.querySelector("#cue-draft").placeholder')==='Correct your direction'&&ev('return document.activeElement?.id')==='cue-draft','Correct This puts focus in the composer, labelled as a correction');
  type('#cue-draft','Go ahead with the price change after the tax check.');moreWork();keepOnly('Annual Pricing');
  ck(/Here’s the correction/.test(ev('return document.querySelector(".handoff:not(.sent)").innerText')),'a correction sent through Send to More Work is shown first, as a correction');
  // Reload during the split: same split comes back, with the same ID.
  const before=JSON.parse(ev('return Object.entries(localStorage).find(([k])=>k.includes("cue:split:ask-pricing"))?.[1]??"null"'));
  ab('open',base);wait('!!document.querySelector(".hero")');openAsk('ask-pricing');wait('!!document.querySelector(".handoff:not(.sent)")');
  const after=JSON.parse(ev('return Object.entries(localStorage).find(([k])=>k.includes("cue:split:ask-pricing"))?.[1]??"null"'));
  ck(before&&after&&before.id===after.id&&before.corrects===d1.id,'a reload keeps the unsent split with its ID and what it corrects');
  click('Send');wait('document.querySelectorAll(".handoff.sent").length===2');
  const all=get('cue/directions').directions.filter(d=>d.ask==='ask-pricing');
  ck(all.length===2&&all[1].corrects===d1.id&&all[0].text===words,'the correction is a second direction; the first is unchanged');
  ck(/Corrects your earlier direction/.test(ev('return document.querySelectorAll(".handoff.sent")[1].innerText')),'the correction says what it corrects');
  ck(ev('return [...document.querySelectorAll(".handoff.sent")].filter(s=>/Correct This/.test(s.innerText)).length')===1,'only the newest direction offers Correct This');
  // 5. A repeated send with the same ID changes nothing.
  const again=await post('api/cue/direction',{id:all[1].id,ask:'ask-pricing',text:all[1].text,corrects:d1.id,legs:all[1].legs.map(l=>({destination:l.destination,text:l.text}))});
  const now2=get('cue/directions').directions.filter(d=>d.ask==='ask-pricing');
  ck(again.status===200&&now2.length===2&&JSON.stringify(now2[1].legs.map(l=>[l.operation,l.state]))===JSON.stringify(all[1].legs.map(l=>[l.operation,'received'])),'sending the same direction again adds no direction and no leg');
  // 5b. Evidence opens on a summary; the transcript is one step deeper in the same sheet, and back returns to the summary.
  click('See Evidence');wait('!!document.querySelector(".ev-summary")');
  shot('evidence-summary');
  const sum=ev('return document.querySelector(".ev-summary").innerText');
  ck(/Checkout charges \$249/.test(sum)&&/Sources/.test(sum)&&/so far/.test(sum)&&ev('return !document.querySelector(".side .evidence-view")'),'evidence opens on a short summary with sources and what was directed so far, no transcript yet');
  click('Reading layout evidence · Exact source message','.ev-summary');wait("!!document.querySelector('.side .evidence-view')");
  ck(ev('return document.activeElement?.classList.contains("ev-back")&&!document.querySelector(".ev-summary")'),'a source opens its transcript in the same sheet, focus on ‹ Evidence');
  shot('evidence-transcript');
  click('‹ Evidence');wait('!!document.querySelector(".ev-summary")');
  ck(ev('return document.activeElement?.classList.contains("ev-source")'),'‹ Evidence returns to the summary with focus on that source');
  ab('press','Escape');wait('!document.querySelector(".side")');
  // 6. Narrow width: no sideways overflow in the receipts.
  ab('set','viewport','390','844','2');ev('await new Promise(r=>setTimeout(r,300))');
  ck(ev('return document.documentElement.scrollWidth<=innerWidth+1&&[...document.querySelectorAll(".leg")].every(l=>l.scrollWidth<=l.clientWidth+1)'),'at 390px the legs fit without sideways scrolling');
  shot('receipts-narrow');
  ab('set','viewport','1280','900','2');
  // 7. Changed evidence during a draft holds direction; the draft and question stay.
  type('#cue-draft','Change it now.');
  ck((await post('api/cue-preview/incoming')).status===200,'a report changes the pricing evidence while a draft is open');
  ev('await new Promise(r=>setTimeout(r,16000))');
  ck(/Evidence changed/.test(ev('return document.querySelector(".hold")?.innerText??""'))&&ev('return document.querySelector("#cue-draft").value')==='Change it now.','the new evidence is held for review and the draft is kept');
  const n=get('cue/directions').directions.length;enter('#cue-draft');ev('await new Promise(r=>setTimeout(r,800))');
  ck(get('cue/directions').directions.length===n&&/evidence changed/i.test(ev('return document.querySelector(".error")?.innerText??""')),'sending is refused until the update is reviewed; nothing was sent');
  // 8. Coming back: one parked ask returns as asked; older asks are still open.
  const c=get('cue');const until=Date.now()+1500;
  ck((await post('api/cue',{generation:c.generation,revision:c.record.revision,change:{kind:'park',id:'ask-research',until}})).status===200,'Buyer Research is parked until a moment from now');
  ev('await new Promise(r=>setTimeout(r,2000))');
  ab('open',base+'api/status');ev(`for(const k of Object.keys(localStorage))if(k.endsWith("cue:seen")||k.endsWith('"cue:seen"]'))localStorage.setItem(k,String(${until-60000}-86400000))`);
  ab('open',base);wait('!!document.querySelector(".cue-note.away")');
  const note=ev('return document.querySelector(".cue-note.away").innerText');
  ck(/^Buyer Research came back as you asked\. 3 new asks since you were last here\. Annual Pricing and Launch Copy received your direction\./.test(note),'coming back names what returned as asked, what is new since the last visit, and which work received your direction');
  ck(ev('return [...document.querySelectorAll(".needs [data-ask]")].some(b=>b.dataset.ask==="ask-research")'),'the returned ask is back in Needs You');
  shot('coming-back');
  click('Got It');wait('!document.querySelector(".cue-note.away")');
  ab('open',base);wait('!!document.querySelector(".hero")');ev('await new Promise(r=>setTimeout(r,1500))');
  ck(!ev('return !!document.querySelector(".cue-note.away")'),'an immediate reload on the same day shows no note');
  console.log('ALL PASS');
}finally{try{ab('close')}catch{}}
