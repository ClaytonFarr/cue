// Cue delivery on the fixture preview: one destination, automatic receipts and dependent corrections.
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
const openAsk=id=>{ev(`document.querySelector('[data-ask="${id}"]').click()`);wait('!!document.querySelector("#cue-draft")');};
try{
  ab('open',base);ab('set','viewport','1280','900','2');ev('localStorage.clear()');ab('open',base);wait('!!document.querySelector(".hero")');
  ck(get('cue/directions').enabled===true&&get('cue/directions').directions.length===0,'the fixture enables direction and starts with none');
  openAsk('ask-pricing');
  wait('!!document.querySelector(".hd a[href$=T-preview-space]")');
  ck(ev('return document.querySelector(".hd a").parentElement.innerText.trim()')==='Started from Launch Space','the Space is labelled as the starter, not the recipient');
  shot('space-origin');
  const words='Check tax before any price change, and keep the launch copy ready but unpublished.';
  type('#cue-draft',words);
  ab('click','.dock .cplus');wait('document.querySelector(".dock .cmenu").matches(":popover-open")');
  ck(!ev('return document.querySelector(".dock .cmenu").textContent.includes("Send to More Work")'),'the ask menu offers no multi-send');
  ab('press','Escape');
  // Text typed while What's in Play is open over an ask is a Puck draft, never direction to that ask's work.
  ev('document.querySelector(".play").click()');wait('!!document.querySelector(".side.over")');
  ck(ev('return document.querySelector("#cue-home")?.placeholder??""').startsWith('What changed?'),"with What's in Play open the box is Puck's, not the ask's");
  type('#cue-home','Finance before Product today');enter('#cue-home');ev('await new Promise(r=>setTimeout(r,1200))');
  ck(get('cue/directions').directions.length===0,"text sent from What's in Play reaches no work thread");
  ab('open',base);wait('!!document.querySelector(".hero")');openAsk('ask-pricing');
  ck(ev('return document.querySelector("#cue-draft").value')===words,'the ask draft is untouched');
  click('Details');wait("!!document.querySelector('.side .evidence-view')");click('Open the whole chat','.side');ev('await new Promise(r=>setTimeout(r,300))');
  ck(ev('return document.activeElement?.id')==='cue-work-back','Open the whole chat puts focus on its named Back button');
  ev('document.activeElement.click()');wait('!!document.querySelector("#cue-draft")');
  enter('#cue-draft');ev('await new Promise(r=>setTimeout(r,500))');
  ck(get('cue/directions').directions.length===0 && ev('return document.querySelector("#cue-draft").value')===words,'Enter alone does not pick a route');
  click('Answer','.dock');wait('!!document.querySelector(".leg[data-state=received]")');
  const d1=get('cue/directions').directions[0];
  ck(d1.legs.length===1 && d1.legs[0].destination==='T-preview-client' && d1.legs[0].text===words,'the asking worker alone received the unchanged answer');
  shot('receipts-received');
  // 3b. A correction held behind an unconfirmed leg goes by itself once that leg is received.
  click('‹ Home');wait('!!document.querySelector(\'[data-ask="ask-copy"]\')');openAsk('ask-copy');
  await post('api/cue-preview/delivery',{thread:'T-preview-field',mode:'late'});
  type('#cue-draft','Hold the copy for now.');click('Answer','.dock');
  wait('document.querySelectorAll(".handoff.sent .leg[data-state=unconfirmed]").length===1');
  ck((()=>{const d=get('cue/directions').directions.filter(d=>d.ask==='ask-copy');return d.length===1&&d[0].intent==='answer'&&d[0].legs.length===1&&d[0].legs[0].destination==='T-preview-field'&&d[0].legs[0].text==='Hold the copy for now.';})(),'Answer sends the words exactly as written to the work that asked, with no preview');
  const warning = () => ev('return [...document.querySelectorAll(".leg-res")].filter(p=>p.innerText.includes("act twice")).length');
  ck(warning()===1 && !/Check Again|Mark Not Sent/.test(ev('return document.querySelector("section.cue").textContent')),'one warning with no manual receipt actions');
  shot('uncertain');
  ab('reload');wait('!!document.querySelector(".hero")');openAsk('ask-copy');wait('!!document.querySelector(".leg[data-state=unconfirmed]")');
  ck(warning()===1,'reloading does not duplicate the warning');
  click('Send a Correction');type('#cue-draft','Publish the copy on Monday.');click('Send Correction','.dock');
  wait('document.querySelector(".leg[data-state=reserved]")?.innerText.includes("waits until Cue settles")');
  ck(ev('return document.querySelectorAll(".leg[data-state=reserved] .leg-res").length===1'),'the correction has one hold notice');
  shot('held');
  await post('api/cue-preview/delivery',{thread:'T-preview-field',mode:'ok'});
  ab('wait','--fn','document.querySelectorAll(".handoff.sent .leg[data-state=received]").length===2','--timeout','22000');
  ck(true,'once the first is received, the held correction is sent and received without another click');
  // A newer reply after the correction: Send a Correction moves to it, so only one reply ever offers it.
  type('#cue-draft','Keep it unpublished until the tax check is done.');click('Answer','.dock');
  wait('document.querySelectorAll(".handoff.sent .leg[data-state=received]").length===3');
  ck(ev('const s=[...document.querySelectorAll(".handoff.sent")];return s.filter(x=>/Send a Correction/.test(x.innerText)).length===1&&/Send a Correction/.test(s.at(-1).innerText)'),'after a newer reply, only that reply offers Send a Correction');
  click('‹ Home');wait('!!document.querySelector(\'[data-ask="ask-pricing"]\')');openAsk('ask-pricing');
  // 4. Correction: a new direction, the first one unchanged.
  click('Send a Correction');
  ck(ev('return document.querySelector("#cue-draft").placeholder')==='Correct your direction'&&ev('return document.activeElement?.id')==='cue-draft','Send a Correction puts focus in the composer, labelled as a correction');
  type('#cue-draft','Go ahead with the price change after the tax check.');click('Send Correction','.dock');
  wait('document.querySelectorAll(".handoff.sent .leg[data-state=received]").length===2');
  const all=get('cue/directions').directions.filter(d=>d.ask==='ask-pricing');
  ck(all.length===2&&all[1].corrects===d1.id&&all[0].text===words,'the correction is a second direction; the first is unchanged');
  ck(/Corrects your earlier (direction|reply)/.test(ev('return document.querySelectorAll(".handoff.sent")[1].innerText')),'the correction says what it corrects');
  ck(ev('return [...document.querySelectorAll(".handoff.sent")].filter(s=>/Send a Correction/.test(s.innerText)).length')===1,'only the newest direction offers Send a Correction');
  // 5. A repeated send with the same ID changes nothing.
  const again=await post('api/cue/direction',{id:all[1].id,ask:'ask-pricing',text:all[1].text,corrects:d1.id,legs:all[1].legs.map(l=>({destination:l.destination,text:l.text}))});
  const now2=get('cue/directions').directions.filter(d=>d.ask==='ask-pricing');
  ck(again.status===200&&now2.length===2&&JSON.stringify(now2[1].legs.map(l=>[l.operation,l.state]))===JSON.stringify(all[1].legs.map(l=>[l.operation,'received'])),'sending the same direction again adds no direction and no leg');
  // 5b. Details opens straight on the conversation the ask came from, its message marked, under one line of who asked.
  click('Details');wait("!!document.querySelector('.side .evidence-view')");
  const w0=ev('return document.querySelector(".side").getBoundingClientRect().width');click('Expand','.side');ev('await new Promise(r=>setTimeout(r,300))');
  ck(ev('return document.querySelector(".side").getBoundingClientRect().width')>w0+100&&ev('return localStorage.getItem(Object.keys(localStorage).find(k=>k.endsWith("cue:details-wide"))??"")')==="1",'Expand widens Details and is remembered');
  click('Collapse','.side');ev('await new Promise(r=>setTimeout(r,300))');ck(Math.abs(ev('return document.querySelector(".side").getBoundingClientRect().width')-w0)<2,'Collapse returns Details to its width');
  ck(/^Asked by \S/.test(ev('return document.querySelector(".side .asked")?.innerText??""'))&&ev('return !document.querySelector(".ev-summary")'),'Details opens on the conversation under one Asked by line, with no summary step');
  ck(ev('return document.querySelectorAll(".side article.assistant.source").length===1&&!/Inspect Source Message/.test(document.querySelector(".side").innerText)'),'the transcript marks the one source message and offers no link that moves it');
  shot('evidence-transcript');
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
  const n=get('cue/directions').directions.length;click('Answer','.dock');ev('await new Promise(r=>setTimeout(r,800))');
  ck(get('cue/directions').directions.length===n&&/evidence changed/i.test(ev('return document.querySelector(".error")?.innerText??""')),'sending is refused until the update is reviewed; nothing was sent');
  // 8. Coming back: a parked ask returns as asked, back in Needs You.
  const c=get('cue');const until=Date.now()+1500;
  ck((await post('api/cue',{generation:c.generation,revision:c.record.revision,change:{kind:'park',id:'ask-research',until}})).status===200,'Buyer Research is parked until a moment from now');
  ev('await new Promise(r=>setTimeout(r,2000))');
  ab('open',base);wait('!!document.querySelector(".needs [data-ask]")');
  ck(ev('return [...document.querySelectorAll(".needs [data-ask]")].some(b=>b.dataset.ask==="ask-research")'),'the returned ask is back in Needs You');
  shot('coming-back');
  // 8b. The action row leads with what settles the ask; Decide Later and Already Handled follow, and Details comes last.
  openAsk('ask-research');
  const row=()=>ev('return [...document.querySelectorAll(".chips.actions button")].map(b=>b.innerText.trim())');
  const r0=row();
  ck(JSON.stringify(r0)===JSON.stringify(['Decide Later','Already Handled','Details']),'an open question keeps its decision controls separate from the composer');
  ck(ev('return [...document.querySelectorAll(".summary b")].map(b=>b.textContent).join("|")')==='small teams'&&!/\*\*/.test(ev('return document.querySelector(".summary").textContent')),'a phrase the reading marks with ** shows in bold, without the marks');
  ck(ev('return [...document.querySelectorAll(".dock .composer button.btn")].map(b=>b.innerText.trim()).join("|")')==='Answer|Discuss|Ask Worker','the ask composer has three explicit destinations');
  type('#cue-draft','Publish now.');click('Discuss','.dock');wait('document.querySelector("[aria-label=\\"Discussion with Puck\\"]")?.innerText.includes("Preview:")');
  ck(get('cue/directions').directions.length===n,'Discuss sends nothing to any worker');
  const question='  How many people?\nWho participated?  ';
  type('#cue-draft',question);click('Ask Worker','.dock');wait('!!document.querySelector(".leg[data-state=received]")');
  const questions=get('cue/directions').directions.filter(d=>d.ask==='ask-research');
  ck(questions.length===1&&questions[0].intent==='ask-worker'&&questions[0].legs.length===1&&questions[0].legs[0].text===question&&questions[0].legs[0].destination===get('cue').record.asks.find(a=>a.id==='ask-research').sources[0].thread,'Ask Worker sends the exact question once to the asking worker');
  click('‹ Home');wait('!!document.querySelector(\'[data-ask="ask-comments"]\')');openAsk('ask-comments');
  ck(ev('return document.querySelector(".shown pre code")?.textContent.trim()')==='pnpm export --include-private-comments'&&ev('return [...document.querySelectorAll(".shown button")].some(b=>b.innerText.trim()==="Copy")'),'an ask shows its block of code as written, with Copy');
  ck(JSON.stringify(row().slice(0,2))===JSON.stringify(['Yes','No'])&&ev('return document.querySelector("#cue-draft").placeholder')==='Write an answer or question','a yes/no question offers Yes and No first');
  shot('answers-yes-no');
  click('No');wait('document.querySelectorAll(".handoff.sent .leg[data-state=received]").length===1');
  ck((()=>{const d=get('cue/directions').directions.filter(d=>d.ask==='ask-comments');return d.length===1&&d[0].text==='No'&&d[0].legs.length===1&&d[0].legs[0].destination==='T-preview-wait';})(),'an answer button sends its word, as a reply, to the work that asked');
  ck(!row().includes('Yes')&&!row().includes('No')&&ev('return document.querySelector(".handoff.sent").innerText.includes("Send a Correction")'),'once an answer has gone, the quick choices disappear and Send a Correction changes it');
  ab('open',base);wait('!!document.querySelector(".hero")');
  // 9. A settled ask is read-only: it says how it ended, offers no parking or correction, and its box is Puck's.
  // A reply being written when the ask settles stays in view, so nothing typed after it goes to Puck by mistake.
  openAsk('ask-copy');type('#cue-draft','Unsent words.');
  const r=get('cue');
  ck((await post('api/cue',{generation:r.generation,revision:r.record.revision,change:{kind:'resolve',id:'ask-copy',outcome:'Settled: you replied in its work.'}})).status===200,'Launch Copy is settled');
  ev('await new Promise(r=>setTimeout(r,16000))');
  ck(ev('return document.querySelector("#cue-draft")?.value')==='Unsent words.','a reply being written when its ask settles stays in its own box');
  type('#cue-draft','');
  ab('open',base);wait('!!document.querySelector(".ur.outcome")');
  ev('[...document.querySelectorAll(".ur.outcome")].find(b=>b.innerText.includes("Launch Copy")).click()');wait('!!document.querySelector(".subject h1")');
  const page=ev('return document.querySelector(".subject").innerText');
  ck(/Done today · You replied in its work\./.test(page)&&!/Decide Later|Already Handled|Send a Correction/.test(page),'a settled ask says how it ended and offers no parking, closing or correction');
  ck(ev('return !document.querySelector("#cue-draft")&&!!document.querySelector("#cue-home")'),'a settled ask\'s box goes to Puck, not to its work');
  shot('settled-ask');
  // 10. Already Handled closes an ask in Cue only: no direction goes to its work, and Done says you marked it handled.
  ab('open',base);wait('!!document.querySelector(".hero")');openAsk('ask-research');
  const nd=get('cue/directions').directions.length;click('Already Handled');wait('!!document.querySelector(".reason")?.innerText.startsWith("Done")');
  ck(/You marked it handled\./.test(ev('return document.querySelector(".reason").innerText'))&&get('cue/directions').directions.length===nd&&get('cue').record.asks.find(a=>a.id==='ask-research')?.state==='resolved','Already Handled resolves the ask in Cue, sends nothing, and says you marked it handled');
  console.log('ALL PASS');
}finally{try{ab('close')}catch{}}
