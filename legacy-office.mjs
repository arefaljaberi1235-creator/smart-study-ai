// [MS-PPT]: Current User, Persist Directory, SlideListWithText, OfficeArtClientTextbox.
const LIMIT = 60000;
const INVALID = () => Object.assign(new Error('تعذر قراءة بنية عرض PowerPoint القديم.'), {code:'UNSUPPORTED_PPT'});
const PROTECTED = () => Object.assign(new Error('عرض PowerPoint محمي بكلمة مرور.'), {code:'PROTECTED'});
const NEED_CFB = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs';
const asBytes = data => data instanceof Uint8Array ? data : new Uint8Array(data);
const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export function readCurrentSlides(currentStream, presentationStream, signal) {
  const current = asBytes(currentStream), bytes = asBytes(presentationStream), d = view(bytes), c = view(current);
  const get = at => d.getUint32(at,true);
  if(current.length < 20 || c.getUint16(2,true)!==0x0ff6) throw INVALID();
  if(c.getUint32(12,true)!==0xe391c05f) throw PROTECTED();
  let budget = 50000;
  function record(at, max=bytes.length) {
    if(--budget<0 || at<0 || at+8>max) throw INVALID();
    const end = at+8+get(at+4);
    if(end>max) throw INVALID();
    return {start:at+8,end,kind:d.getUint16(at+2,true),v:d.getUint16(at,true)};
  }
  function* children(parent) {
    for(let at=parent.start; at<parent.end;) {
      signal?.throwIfAborted();
      const r=record(at,parent.end);
      yield r;
      at=r.end;
    }
  }
  const persisted=new Map(), visited=new Set();
  let pointer=c.getUint32(16,true), docId;
  while(pointer) {
    signal?.throwIfAborted();
    if(visited.has(pointer)||visited.size>=1000)throw INVALID();
    visited.add(pointer);
    const edit=record(pointer);
    if(edit.kind!==0x0ff5||edit.end-edit.start<28)throw INVALID();
    if(docId===undefined) {
      docId=get(edit.start+16);
      if(edit.end-edit.start>=32 && get(edit.start+28))throw PROTECTED();
    }
    const directory=record(get(edit.start+12));
    if(directory.kind!==0x1772)throw INVALID();
    for(let i=directory.start;i<directory.end;) {
      if(i+4>directory.end)throw INVALID();
      const entry=get(i); i+=4;
      const id=entry&0xfffff, count=entry>>>20;
      if(!count||i+count*4>directory.end||persisted.size>20000)throw INVALID();
      for(let n=0;n<count;n++,i+=4) if(!persisted.has(id+n))persisted.set(id+n,get(i));
    }
    pointer=get(edit.start+8);
  }
  if(!persisted.has(docId))throw INVALID();
  const document=record(persisted.get(docId));
  if(document.kind!==0x03e8)throw INVALID();
  const list=[...children(document)].find(r=>r.kind===0x0ff0 && r.v===0x000f);
  if(!list)return '';
  const slides=[];
  let slide;
  const clean = s => s.replace(/\r|\v/g,'\n').replace(/[\u0000-\u0008\u000c\u000e-\u001f]/g,' ').trim();
  let total=0;
  function add(r, target) {
    if(total>=LIMIT||![0x0fa0,0x0fa8].includes(r.kind))return;
    const factor=r.kind===0x0fa0?2:1;
    const until=r.start+Math.min((r.end-r.start)-(r.end-r.start)%factor,(LIMIT-total)*factor);
    const text=clean(new TextDecoder(factor===2?'utf-16le':'windows-1252').decode(bytes.subarray(r.start,until)));
    if(text && !target.text.includes(text)){target.text.push(text);total+=text.length;}
  }
  for(const r of children(list)) {
    if(r.kind===0x03f3) {
      if(r.end-r.start!==20)throw INVALID();
      if(slides.length>=100)break;
      slide={id:get(r.start),text:[]};
      slides.push(slide);
    } else if(slide)add(r,slide);
  }
  function walkDrawing(node,target,depth=0) {
    if(depth>20||total>=LIMIT) return;
    for(const r of children(node)) {
      if(r.kind===0xf00d) for(const textAtom of children(r))add(textAtom,target);
      else if((r.v&15)===15) walkDrawing(r,target,depth+1);
    }
  }
  for(const s of slides) {
    if(!persisted.has(s.id))throw INVALID();
    const recordForSlide=record(persisted.get(s.id));
    if(recordForSlide.kind!==0x03ee)throw INVALID();
    for(const r of children(recordForSlide)) if(r.kind===0x040c)walkDrawing(r,s);
  }
  return slides.map((s,i)=>s.text.length?'شريحة '+(i+1)+'\n'+s.text.join('\n'):'').filter(Boolean).join('\n\n');
}

export async function extractLegacyPpt(input,{signal,loadCFB}={}) {
  const bytes=asBytes(input);
  signal?.throwIfAborted();
  if(bytes.length<512||![208,207,17,224,161,177,26,225].every((v,i)=>bytes[i]===v))throw INVALID();
  const {CFB}=await (loadCFB || (()=>import(NEED_CFB)))();
  signal?.throwIfAborted();
  const file=CFB.read(bytes,{type:'array'});
  const current=CFB.find(file,'/Current User')?.content;
  const presentation=CFB.find(file,'/PowerPoint Document')?.content;
  if(!current||!presentation)throw INVALID();
  return readCurrentSlides(current,presentation,signal);
}
