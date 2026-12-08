import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
const root=process.cwd(), base=process.env.CUE_UI_BASE??'http://127.0.0.1:31475/', dir=root+'/.amp/in/orb-backup/cue-ui-parity';
fs.mkdirSync(dir,{recursive:true});
const ab=(...args)=>{const r=JSON.parse(execFileSync('agent-browser',['--namespace','cue-m2','--session','cue-parity',...args,'--json'],{encoding:'utf8',timeout:30000}));if(!r.success)throw Error(JSON.stringify(r));return r.data;};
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
  ab('open',base);wait('!!document.querySelector(".stage .home") && !!document.querySelector(".dock .box")');const t=ev('return JSON.parse(localStorage.getItem("amc-cue-appearance:/"))');assert.equal(`${t.id}/${t.appearance}`,`${id}/${mode}`);ev('await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));');};
const results=[];const ck=(x,name)=>{assert.ok(x,name);results.push(name);console.log('PASS '+name);};
const toast=()=>ev('return document.querySelector(".toast")?.textContent??""');
try {
  ab('open',base);ab('set','viewport','1280','900','2');ev('localStorage.removeItem("amc-cue-theme-bar:/");');ab('open',base);wait('!!document.querySelector(".hero")');
  ck(ev('return !document.querySelector(".themebar") && document.querySelector(".puck").getAttribute("src").length>0 && document.querySelector(".puck").naturalWidth>0'),'Home shows the Puck art and no theme bar by default');
  ck(ev('const f=document.querySelector(".dock .box");return [".plus",".mslot",".in",".micb",".go"].every(s=>f.querySelector(s))'),'input form has plus, model, field, mic and Talk');
  ck(ev('return document.querySelector(".work-toggle path").getAttribute("d")==="M6 9.5h12M6 14.5h7"'),'Work toggle uses the prototype menu glyph');
  ab('click','.hero .talk-big');ck(toast().includes('Voice is off in this preview'),'hero Talk says voice is off in this preview');
  ab('click','.micb');ck(toast().includes('Voice is off in this preview'),'mic says voice is off in this preview');
    ab('click','.plus');wait('document.querySelector("#cue-more").matches(":popover-open")');ck(ev('return document.querySelector("#cue-more").textContent.includes("Attach a File")'),'plus opens the more-actions menu');ab('press','Escape');
  ev('document.querySelector("#cue-home").focus()');const sug=ev('return document.querySelector("#cue-home").placeholder');ck(sug.startsWith('Start with ')&&ev('return !!document.querySelector(".box kbd")'),'Home suggests its first ask with a Tab hint');
  ab('press','Tab');ck(ev('return document.querySelector("#cue-home").value')===sug && ev('return document.querySelector(".go").classList.contains("send")'),'Tab fills the suggestion and the button becomes Send');
  ab('press','Enter');wait('!!document.querySelector("#cue-draft")');ck(ev('return document.querySelector(".hd h1").textContent.length>0 && document.querySelector("#cue-draft").placeholder.startsWith("Reply about ")'),'Enter on the suggestion opens the first ask');
  ab('click','.home-link');wait('!!document.querySelector(".hero")');
  ab('open',base+'?settings=1');wait('[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Open on Home")');
  ev('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Open on Home").click()');wait('!!document.querySelector(".themebar")');
  ck(ev('return !new URL(location.href).searchParams.has("settings") && localStorage.getItem("amc-cue-theme-bar:/")==="1"'),'Settings > Compare Themes opens Home with the theme bar');
  ab('open',base);wait('!!document.querySelector(".hero")');ck(ev('return !!document.querySelector(".themebar")'),'the theme bar stays on across reload until Done');
  const before=ev('return document.querySelector(".tb-strip input:checked").value');
  ev('document.querySelector(".tb-strip input:checked").focus()');ab('press','ArrowRight');
  ck(ev('return document.querySelector(".tb-strip input:checked").value')!==before,'ArrowRight steps the theme');
  capture('themebar-on');
  ab('click','.tb-done');ab('open',base);wait('!!document.querySelector(".hero")');ck(ev('return !document.querySelector(".themebar")'),'Done turns the theme bar off and it stays off');
  const over=()=>ev('return !!document.querySelector(".side.over")');
  ab('click','.play');wait('!!document.querySelector(".side.over")');ck(ev('const s=document.querySelector(".side.over"),c=getComputedStyle(s);return parseFloat(c.borderTopWidth)>=1 && s.getBoundingClientRect().top>8 && !!document.querySelector(".scrim")'),"What's in Play reads as a drawer with a top line below the page edge");ev('await Promise.all(document.querySelector(".side.over").getAnimations().map(a=>a.finished));');capture('drawer');
  ab('click','#cue-home');ab('type','#cue-home','Finance first');ck(over() && ev('return document.querySelector("#cue-home").value==="Finance first" && document.activeElement.id==="cue-home"'),'typing in the input leaves the drawer open');
  ab('click','.play');ck(!over(),'clicking What\'s in Play again closes the drawer');
  ab('click','.play');wait('!!document.querySelector(".side.over")');ev('const r=document.querySelector(".scrim").getBoundingClientRect();document.elementFromPoint(r.left+r.width/2,r.top+4).click()');ck(!over(),'clicking the page background closes the drawer');
  ab('click','.play');wait('!!document.querySelector(".side.over")');ab('find','role','button','click','--name','Close','--exact');ck(!over(),'the Close button still closes the drawer');
  ev('document.querySelector("#cue-home").value="";document.querySelector("#cue-home").dispatchEvent(new Event("input",{bubbles:true}))');
  ck(ev('return !!document.querySelector(".mslot .trigger") && document.querySelector(".mslot .trigger").textContent.includes("Preview Fixture")'),"the model menu is Puck's model picker");
  ab('click','.mslot .trigger');ck(ev('return !!document.querySelector(".mslot [role=menu]")'),'the model menu opens');ab('press','Escape');
  ab('set','viewport','390','844','2');ck(fits(),'input form and Home fit at 390px');capture('narrow');
  ab('set','viewport','1280','900','2');
  for(const theme of ['spotlight','swiss','editorial','terminal','brutal','bento','agenda'])for(const appearance of ['light','dark']){setTheme(theme,appearance);
    ck(ev('return [".work-toggle",".box .plus",".box .micb",".box .go"].every(s=>{const b=document.querySelector(s).getBoundingClientRect(),g=document.querySelector(s+" svg").getBoundingClientRect();return Math.abs((b.left+b.right)/2-(g.left+g.right)/2)<1 && Math.abs((b.top+b.bottom)/2-(g.top+g.bottom)/2)<1})'),theme+'/'+appearance+' icon glyphs sit centred in their buttons');}
  console.log(results.length+' parity assertions passed');
} finally { try{ab('close')}catch{} }
