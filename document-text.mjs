/* Local extraction. Imports request parser code, never attachment contents. */
const URLS = {
  zip:'https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js',
  sheet:'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs',
  pdf:'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.min.mjs',
  pdfWorker:'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.worker.min.mjs',
};
const plain = new Set(['txt','csv','tsv','md','json','xml','log']);
const xmlZip = new Set(['docx','docm','pptx','pptm','odt','odp']);
const sheets = new Set(['xls','xlsx','xlsm','xlsb','ods']);
export const DOCUMENT_EXTENSIONS = Object.freeze([...plain,'html','htm','rtf','pdf',...xmlZip,...sheets,'doc','ppt']);
const MAX_FILE=18*1024*1024, MAX_EXPANDED=45*1024*1024, MAX_TEXT=60000, MAX_PDF_PAGES=20;
const u8=b=>b instanceof Uint8Array?b:new Uint8Array(b);
const dv=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
const err=(code,message,options)=>Object.assign(new Error(message,options),{code});
const timeoutCheck=signal=>signal?.throwIfAborted();
const decode=(b,label='utf-8')=>new TextDecoder(label).decode(b);
const clean=s=>s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,' ').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
let inputs = {};
const load=(name)=>inputs[name] ||= import(URLS[name]).catch(cause=>{delete inputs[name];throw err('PARSER_UNAVAILABLE','تعذر تحميل قارئ المستند؛ تحقق من اتصالك ثم حاول مجددًا.',{cause});});

export function guardZip(bytes) {
  const b=u8(bytes), v=dv(b);
  if(b.length<22)throw err('BAD_ARCHIVE','الملف المضغوط غير صالح.');
  let end=-1;
  for(let i=b.length-22;i>=Math.max(0,b.length-65557);i--) {
    if(v.getUint32(i,true)===0x06054b50 && i+22+v.getUint16(i+20,true)===b.length){end=i;break;}
  }
  if(end<0)throw err('BAD_ARCHIVE','الملف المضغوط غير صالح.');
  const count=v.getUint16(end+10,true), dirSize=v.getUint32(end+12,true), dirOffset=v.getUint32(end+16,true);
  if(v.getUint32(end+4,true)!==0 || v.getUint16(end+8,true)!==count || count>1000 || dirOffset+dirSize!==end)
    throw err('ARCHIVE_LIMIT','تنسيق الأرشيف غير مدعوم أو يحتوي على أجزاء كثيرة.');
  let total=0, p=dirOffset;
  for(let n=0;n<count;n++){
    if(p+46>end||v.getUint32(p,true)!==0x02014b50)throw err('BAD_ARCHIVE','الملف المضغوط غير صالح.');
    const fileSize=v.getUint32(p+24,true), compressed=v.getUint32(p+20,true), offset=v.getUint32(p+42,true);
    if(v.getUint16(p+8,true)&1)throw err('PROTECTED','الملف محمي بكلمة مرور.');
    if(offset+30>dirOffset || v.getUint32(offset,true)!==0x04034b50 || compressed>dirOffset-offset-30 ||
      offset+30+v.getUint16(offset+26,true)+v.getUint16(offset+28,true)+compressed>dirOffset)
      throw err('BAD_ARCHIVE','الملف المضغوط غير صالح.');
    total+=fileSize;
    if(total>MAX_EXPANDED)throw err('ARCHIVE_LIMIT','حجم الملف بعد فك الضغط أكبر من الحد المتاح.');
    p+=46+v.getUint16(p+28,true)+v.getUint16(p+30,true)+v.getUint16(p+32,true);
  }
  if(p!==end)throw err('BAD_ARCHIVE','الملف المضغوط غير صالح.');
}

function readPlain(b){
  if(b[0]===0xff&&b[1]===0xfe)return decode(b,'utf-16le');
  if(b[0]===0xfe&&b[1]===0xff)return decode(b,'utf-16be');
  try{return new TextDecoder('utf-8',{fatal:true}).decode(b);}
  catch{return decode(b,'windows-1256');}
}
export function rtfText(s){
  if(!/^\s*\{\\rtf\d/.test(s))throw err('BAD_RTF','ملف RTF غير صالح.');
  const skipGroups = new Set(['fonttbl','colortbl','stylesheet','info','pict','object','filetbl','listtable','listoverridetable','fldinst','header','footer','generator','themedata','datastore']);
  const stack=[];let g={skip:false,uc:1,code:'windows-1252'},out='',fallback=0;
  const pattern=/\\([a-z]+)(-?\d+)? ?|\\'([\da-f]{2})|\\([\\{}*~_\-])|[{}\r\n]|./gi;
  for(const m of s.matchAll(pattern)){
    if(out.length>=MAX_TEXT)break;
    const [t,ctrl,arg,hex,sym]=m;
    if(t==='{'){stack.push(g);g={...g};continue;}
    if(t==='}'){g=stack.pop()??g;continue;}
    if(sym==='*'||skipGroups.has(ctrl)){g.skip=true;continue;}
    if(g.skip)continue;
    if(ctrl==='ansicpg'&&['1252','1256','1251','1250','1255','1254'].includes(arg)){g.code='windows-'+arg;continue;}
    if(ctrl==='uc'&&arg){g.uc=Math.min(10,Math.max(0,Number(arg)));continue;}
    if(ctrl==='u'&&arg){out+=String.fromCharCode(Number(arg)&65535);fallback=g.uc;continue;}
    if(ctrl==='par'||ctrl==='line'){out+='\n';continue;}
    if(ctrl==='tab'){out+='\t';continue;}
    if(ctrl||t==='\r'||t==='\n')continue;
    if(fallback){fallback--;continue;}
    out+=hex?decode(Uint8Array.of(parseInt(hex,16)),g.code):sym==='~'?' ':sym==='_'?'-':sym==='-'?'':sym??(t.startsWith('\\')?'':t);
  }
  return out;
}

export function htmlText(s){
  const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
  return s.replace(/<!--[\s\S]*?(?:-->|$)/g,' ').replace(/<(script|style|head|template|iframe)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,' ')
    .replace(/<\/?(?:br|p|div|ul|ol|li|tr|h[1-6]|section|article)\b[^>]*>/gi,'\n')
    .replace(/<![^>]*>|<[a-z/][^>]*>/gi,' ')
    .replace(/&(#x[\da-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos|nbsp);/gi,(original,name)=>{
      if(name[0]!=='#') return entities[name.toLowerCase()]??original;
      const cp=/^#x/i.test(name)?parseInt(name.slice(2),16):Number(name.slice(1));
      return cp>0&&cp<=0x10ffff&&!(cp>=0xd800&&cp<=0xdfff)?String.fromCodePoint(cp):original;
    });
}

function parseXml(bytes) {
  const xml=readPlain(bytes);
  if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw err('BAD_XML','بنية XML في المستند غير مدعومة.');
  const doc=new DOMParser().parseFromString(xml,'application/xml');
  if(doc.getElementsByTagName('parsererror').length)throw err('BAD_XML','بنية XML في المستند غير صالحة.');
  return doc;
}
const tags=(n,tag)=>Array.from(n.getElementsByTagNameNS('*',tag));
function officeXml(doc,ext){
  const paras=tags(doc,'p');
  if(ext==='docx'||ext==='pptx')return paras.map(p=>tags(p,'t').filter(t=>/wordprocessingml|drawingml/.test(t.namespaceURI??'')).map(t=>t.textContent).join('')).join('\n');
  return [...paras,...tags(doc,'h')].sort((a,b)=>a===b?0:(a.compareDocumentPosition(b)&4?-1:1)).map(p=>p.textContent).join('\n');
}
async function xmlArchive(bytes,ext,signal){
  ext=({docm:'docx',pptm:'pptx'})[ext]??ext;
  guardZip(bytes); const {unzipSync}=await load('zip');timeoutCheck(signal);
  const keep=ext==='docx'?/^word\/document\.xml$/:ext==='pptx'?/^ppt\/slides\/slide\d+\.xml$/:/^content\.xml$/;
  const archive=unzipSync(bytes,{filter:f=>keep.test(f.name)});
  const names=Object.keys(archive).sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
  return names.map((name,i)=>ext==='pptx'?'شريحة '+(i+1)+'\n'+officeXml(parseXml(archive[name]),ext):officeXml(parseXml(archive[name]),ext)).join('\n\n');
}

async function spreadsheet(bytes,ext,signal){
  if(ext!=='xls'||(bytes[0]===0x50&&bytes[1]===0x4b)){
    guardZip(bytes);
    const {unzipSync,zipSync}=await load('zip');timeoutCheck(signal);
    // Normalize through the bounded inflater before handing ZIP to the workbook
    // parser; it otherwise relies on local headers (which can disagree with the directory).
    const safe=Object.create(null);
    const archive=unzipSync(bytes,{filter:f=>/^(?:xl\/|_rels\/|\[Content_Types\]\.xml$|content\.xml$|styles\.xml$|mimetype$|META-INF\/manifest\.xml$)/.test(f.name)&&!/(?:^|\/)vbaProject[^/]*$|(?:^|\/)externalLinks\//i.test(f.name)});
    for(const [name,part] of Object.entries(archive)){
      if(!name.includes('\0')&&!name.split('/').includes('..'))safe[name]=part;
    }
    bytes=zipSync(safe,{level:0});
  }
  const sheet=await load('sheet');timeoutCheck(signal);
  const w=sheet.read(bytes,{type:'array',sheetRows:250,cellFormula:false,cellHTML:false,bookVBA:false,bookFiles:false});
  const chunks=[];
  for(const name of w.SheetNames.slice(0,15)){
    const ws=w.Sheets[name], ref=ws?.['!ref'];
    if(!ref) continue;
    const range=sheet.utils.decode_range(ref);
    if(!Number.isInteger(range.s.c)||!Number.isInteger(range.s.r))continue;
    range.e.c=Math.min(range.e.c,range.s.c+59);
    range.e.r=Math.min(range.e.r,range.s.r+249);
    chunks.push(name+'\n'+sheet.utils.sheet_to_csv(ws,{range,blankrows:false}));
    if(chunks.join('').length>MAX_TEXT)break;
  }
  return chunks.join('\n\n');
}

export function wordPieces(word, table){
  word=u8(word);table=u8(table);const wd=dv(word),tb=dv(table);
  if(word.length<0x1aa||wd.getUint16(0,true)!==0xa5ec)throw err('UNSUPPORTED_DOC','ملف DOC قديم جدًا أو غير صالح؛ احفظه بصيغة DOCX.');
  const flags=wd.getUint16(10,true);
  if(flags&0x8100)throw err('PROTECTED','ملف Word محمي أو مشفر.');
  if(wd.getUint16(0x98,true)<34)throw err('UNSUPPORTED_DOC','ملف DOC قديم جدًا؛ احفظه بصيغة DOCX.');
  const start=wd.getUint32(0x1a2,true), len=wd.getUint32(0x1a6,true), end=start+len;
  if(end>table.length||!len)throw err('UNSUPPORTED_DOC','تعذر قراءة جدول نص ملف DOC.');
  let p=start;
  while(p+3<=end&&table[p]===1)p+=3+tb.getUint16(p+1,true);
  if(p+5>end||table[p++]!==2)throw err('UNSUPPORTED_DOC','تعذر قراءة جدول نص ملف DOC.');
  const size=tb.getUint32(p,true);p+=4;
  if(size<4||(size-4)%12!==0||p+size>end)throw err('UNSUPPORTED_DOC','جدول نص ملف DOC غير صالح.');
  const n=(size-4)/12, pieces=p+4*(n+1), limit=wd.getInt32(0x4c,true);
  if(limit<0||limit>12000000)throw err('UNSUPPORTED_DOC','نطاق نص ملف DOC غير صالح.');
  let out='';
  for(let i=0;i<n&&out.length<MAX_TEXT;i++){
    const startCP=tb.getUint32(p+i*4,true), endCP=tb.getUint32(p+i*4+4,true);
    if(endCP<startCP)throw err('UNSUPPORTED_DOC','نطاق نص Word غير صالح.');
    if(startCP>=limit)break;
    const count=Math.min(endCP,limit)-startCP;
    const fc=tb.getUint32(pieces+i*8+2,true), compressed=(fc&0x40000000)!==0, raw=fc&0x3fffffff;
    const off=compressed?raw>>>1:raw, bytes=count*(compressed?1:2);
    if(off+bytes>word.length)throw err('UNSUPPORTED_DOC','نطاق نص Word غير صالح.');
    const limitBytes=Math.min(bytes,(MAX_TEXT-out.length)*(compressed?1:2));
    const part=word.subarray(off,off+limitBytes);
    // The Word compressed byte repertoire is based on Windows-1252.
    out+=decode(part, compressed?'windows-1252':'utf-16le').replace(/\r/g,'\n');
  }
  // Field instructions and bookmarks are not visible body text.
  const field=[];let visible='';
  for(const c of out){
    if(c==='\x13')field.push(false);
    else if(c==='\x14'){if(field.length)field[field.length-1]=true;}
    else if(c==='\x15')field.pop();
    else if(!field.includes(false))visible+=c;
  }
  return visible;
}
async function oldWord(bytes,signal){
  if(bytes.length<8 || [208,207,17,224,161,177,26,225].some((b,i)=>bytes[i]!==b))throw err('UNSUPPORTED_DOC','هذا ليس ملف Word 97–2003 ثنائيًا؛ احفظه بصيغة DOCX.');
  const {CFB}=await load('sheet');timeoutCheck(signal);
  const file=CFB.read(bytes,{type:'array'});
  const word=CFB.find(file,'WordDocument')?.content;
  if(!word?.length||word.length<12)throw err('UNSUPPORTED_DOC','تعذر قراءة نص ملف DOC.');
  const which=dv(u8(word)).getUint16(10,true)&0x200?'1Table':'0Table';
  const table=CFB.find(file,which)?.content;
  if(!table?.length)throw err('UNSUPPORTED_DOC','تعذر قراءة جدول نص ملف DOC.');
  return wordPieces(word,table);
}

async function pdfText(bytes,{signal,onProgress,extractImageText}){
  const lib=await load('pdf');timeoutCheck(signal);
  lib.GlobalWorkerOptions.workerSrc=URLS.pdfWorker;
  const task=lib.getDocument({data:bytes,isEvalSupported:false,enableScripting:false,disableFontFace:true,useSystemFonts:true,enableXfa:false,maxImageSize:16000000});
  const abort=()=>{void task.destroy().catch(()=>{});};
  signal?.addEventListener('abort',abort,{once:true});
  try {
    const doc=await task.promise, chunks=[];let ocrPages=0,n=Math.min(doc.numPages,MAX_PDF_PAGES);
    for(let i=1;i<=n;i++){
      timeoutCheck(signal);onProgress?.(i/n*0.8);
      const page=await doc.getPage(i), content=await page.getTextContent();
      let text=content.items.map(x=>x.str?x.str+(x.hasEOL?'\n':' '):'').join('').trim();
      if(text.length<8&&extractImageText&&ocrPages<2){
        ocrPages++;
        const base=page.getViewport({scale:1}), view=page.getViewport({scale:Math.min(2.3,1700/Math.max(base.width,base.height))});
        const canvas=document.createElement('canvas');
        canvas.width=Math.max(1,Math.ceil(view.width));canvas.height=Math.max(1,Math.ceil(view.height));
        try{
          await page.render({canvasContext:canvas.getContext('2d'),viewport:view}).promise;
          const blob=await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(err('PDF_RENDER','تعذر تجهيز صفحة PDF للقراءة.')),'image/png'));
          const ocr=await extractImageText(new File([blob],'page.png',{type:'image/png'}),{signal});
          if(ocr?.trim())text=ocr.trim();
        }finally{canvas.width=canvas.height=1;}
      }
      if(text)chunks.push('صفحة '+i+'\n'+text);
      page.cleanup();
      if(chunks.join('').length>MAX_TEXT)break;
    }
    return chunks.join('\n\n');
  }finally{signal?.removeEventListener('abort',abort);await task.destroy().catch(()=>{});}
}

export async function extractDocumentText(file, options={}) {
  const {signal,onProgress}=options;
  timeoutCheck(signal);
  if(!file?.size||file.size>MAX_FILE)throw err('FILE_SIZE','اختر مستندًا لا يتجاوز 18 ميغابايت وغير فارغ.');
  const ext=(file.name??'').toLowerCase().split('.').pop();
  if(!DOCUMENT_EXTENSIONS.includes(ext))throw err('UNSUPPORTED_FORMAT','صيغة المستند غير مدعومة حاليًا.');
  const b=new Uint8Array(await file.arrayBuffer());timeoutCheck(signal);onProgress?.(0.05);
  let text;
  if(plain.has(ext))text=readPlain(b);
  else if(ext==='html'||ext==='htm')text=htmlText(readPlain(b));
  else if(ext==='rtf')text=rtfText(readPlain(b));
  else if(xmlZip.has(ext))text=await xmlArchive(b,ext,signal);
  else if(sheets.has(ext))text=await spreadsheet(b,ext,signal);
  else if(ext==='doc')text=await oldWord(b,signal);
  else if(ext==='ppt'){
    const {extractLegacyPpt}=await import('./legacy-office.mjs');
    text=await extractLegacyPpt(b,{signal});
  }
  else if(ext==='pdf') {
    try{text=await pdfText(b,options);}
    catch(e){if(e?.name==='PasswordException')throw err('PROTECTED','ملف PDF محمي بكلمة مرور.');throw e;}
  }
  timeoutCheck(signal);text=clean(text??'');
  if(!text)throw err('NO_TEXT','لم أجد نصًا في المستند. إذا كان ممسوحًا، جرّب تصوير صفحة واضحة.');
  onProgress?.(1);
  return text.length>MAX_TEXT?text.slice(0,MAX_TEXT)+'\n[تم اختصار النص لطوله]':text;
}
