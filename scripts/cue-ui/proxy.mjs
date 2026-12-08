// Loopback-only test harness for the credential-free preview. Never a real helper or public service.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
// run.sh records the running preview's port, the portal host it checks and its owner; read on each request, so a reset is picked up.
const read=name=>{const v=fs.readFileSync(new URL(`../../.amp/in/orb-backup/cue-ui-upstream-${name}`,import.meta.url),'utf8').trim();if(!v)throw Error(`empty cue-ui-upstream-${name}`);return v;};
const upstreamPort=()=>Number(read('port'));
const headers=input=>{const host=read('host');return {...input,host,origin:`https://${host}`,'x-amp-user-id':read('owner'),'x-amp-authenticated':'amp-user=yes, collaborator=yes'};};
const server=http.createServer((req,res)=>{
 let h;try{h=headers(req.headers)}catch(e){res.writeHead(502);res.end(e.message);return;}
 const call=http.request({hostname:'127.0.0.1',port:upstreamPort(),path:req.url,method:req.method,headers:h},reply=>{res.writeHead(reply.statusCode,reply.headers);reply.pipe(res)});
 call.on('error',()=>{res.writeHead(502);res.end()});res.on('close',()=>call.destroy());req.pipe(call);
});
server.on('upgrade',(req,socket,head)=>{
 let h;try{h=headers(req.headers)}catch{socket.destroy();return;}
 const upstream=net.connect(upstreamPort(),'127.0.0.1',()=>{upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(h).map(([k,v])=>`${k}: ${v}`).join('\r\n')}\r\n\r\n`);upstream.write(head);socket.pipe(upstream);upstream.pipe(socket)});
 upstream.on('error',()=>socket.destroy());socket.on('error',()=>upstream.destroy());upstream.on('close',()=>socket.destroy());socket.on('close',()=>upstream.destroy());
});
server.listen(Number(process.env.PORT),'127.0.0.1');
