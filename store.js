// Yaddaş qatı: claude.ai artefaktı (db + assets) və ya öz serverin (api.php)
const okId=s=>/^[\w.-]{1,120}$/.test(s||'')?s:'';
async function openStore(){
 if(window.claude?.use){const s=await claudeStore();if(s)return s}
 else try{const r=await fetch('api.php?a=ping'),j=r.ok&&await r.json();if(j?.ok)return phpStore(j)}catch{}
 return null}

async function claudeStore(){
 const [db,assets,user]=await Promise.all(['db','assets','user'].map(n=>claude.use(n).catch(()=>null)));
 if(!db)return null;
 const w=await user?.can?.('data.write')??null,can=w!==false;
 const items=b=>db.collection(`boards/${b}/items`);
 return{kind:'claude',canAdd:()=>can,canEdit:()=>can,canBoard:()=>can,canUpload:!!assets&&can,
  boards:(cb,err)=>db.collection('boards').onSnapshot(s=>cb(s.docs.map(d=>({...d.data(),id:d.id})),!s.metadata?.fromCache),err),
  items:(b,cb,err)=>items(b).onSnapshot(s=>cb(s.docs.map(d=>({...d.data(),id:d.id}))),err),
  addBoard:b=>{const{id,...d}=b;return db.doc('boards/'+id).set(d)},
  renameBoard:(id,name)=>db.doc('boards/'+id).update({name}),
  async delBoard(id){const s=await items(id).get();for(const d of s.docs)await db.doc(`boards/${id}/items/${d.id}`).delete();await db.doc('boards/'+id).delete()},
  save:(b,it)=>{const{id,...d}=it;return db.doc(`boards/${b}/items/${id}`).set(d)},
  del:(b,id)=>db.doc(`boards/${b}/items/${id}`).delete(),
  upload:async blob=>(await assets.upload(blob)).id,
  url:id=>'/_blob/'+okId(id)}}

function phpStore(info={}){const slow=info.store=='blob';
 let key;try{key=localStorage.vbKey||(localStorage.vbKey=crypto.randomUUID?.()||Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join(''))}catch{key='tmp-'+Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16)).join('')}
 const call=async(a,body,q='')=>{const form=body instanceof FormData||body instanceof Blob,r=await fetch(`api.php?a=${a}${q}`,{method:body?'POST':'GET',headers:{'X-Key':key,...(body&&!form?{'Content-Type':'application/json'}:{})},body:body?(form?body:JSON.stringify(body)):undefined});
  const j=await r.json().catch(()=>({}));if(!r.ok)throw Error(j.error||'Server cavab vermədi');return j};
 const poll=(fn,cb,err,ms)=>{let on=true,last='',t;const go=async()=>{clearTimeout(t);if(!on)return;if(document.hidden&&last){t=setTimeout(go,ms);return}try{const d=await fn(),s=JSON.stringify(d);if(on&&s!==last){last=s;cb(d,true)}}catch(e){if(!last)err?.(e);if(on)t=setTimeout(go,Math.min(60000,ms*4));return}if(on)t=setTimeout(go,ms)};go();const off=()=>{on=false;clearTimeout(t)};off.now=()=>{last='';return go()};return off};
 let bp;
 return{kind:'php',canUpload:true,canAdd:b=>b&&(b.open||b.mine),canEdit:(b,it)=>b?.mine||it?.mine,canBoard:b=>b?.mine,
  boards:(cb,err)=>bp=poll(()=>call('boards'),cb,err,slow?30000:15000),
  items:(b,cb,err)=>poll(()=>call('items',null,'&b='+encodeURIComponent(b)),cb,err,slow?8000:4000),
  addBoard:async b=>{await call('board',b);await bp.now()},renameBoard:async(id,name)=>{await call('rename',{id,name});await bp.now()},
  delBoard:async id=>{await call('delboard',{id});await bp.now()},
  save:(b,it)=>call('item',{b,item:it}),del:(b,id)=>call('delitem',{b,id}),
  upload:async blob=>(await call('upload',blob)).id,
  importUrl:async(url,alt)=>(await call('import',{url,alt})).id,
  search:(q,p)=>call('search',null,`&q=${encodeURIComponent(q)}&p=${p}`),
  recent:()=>call('recent'),addRecent:q=>call('addrecent',{q}),delRecent:(q,all)=>call('delrecent',{q,all:!!all}),
  url:id=>'uploads/'+okId(id)}}
