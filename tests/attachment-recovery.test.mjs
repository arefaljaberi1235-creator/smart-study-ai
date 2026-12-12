import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mountAttachments} from '../attachment-ui.mjs';
import {makeImageExtractor} from '../image-ocr.mjs';

const bytes = new Uint8Array([137,80,78,71,13,10,26,10]);
const png = new Blob([bytes],{type:'image/png'});
test('uses selected language and retries sparse text when first pass is empty or uncertain', async()=> {
 for(const first of [{text:'',confidence:0},{text:'مشل خاطئ',confidence:43}]){
  const modes=[]; let langs; let reported;
  const extract = makeImageExtractor({normalize: async f=>f,getEngine: async()=>({createWorker:async l=>{
   langs=l; return {setParameters: async p=>modes.push(p.tessedit_pageseg_mode),
    recognize:async()=>({data:modes.length===1?first:{text:'اشرح البناء الضوئي',confidence:91}}),
    terminate(){}};
  }})});
  const text=await extract(png,{language:'ar',onConfidence:c=>{reported=c}});
  assert.equal(text,'اشرح البناء الضوئي');
  assert.deepEqual(langs,['ara']); assert.deepEqual(modes,['3','11']); assert.equal(reported,91);
 }
});
test('does not replace a long reading with one confident fragment',async()=>{
 let count=0;
 const extract=makeImageExtractor({normalize:async f=>f,getEngine:async()=>({createWorker:async()=>({
  recognize:async()=>({data:++count===1?{text:'راجع هذا السؤال الطويل',confidence:60}:{text:'راجع',confidence:99}}), terminate(){}
 })})});
 assert.equal(await extract(png),'راجع هذا السؤال الطويل');
});
class View extends EventTarget {
 constructor(){super();this.value='';this.hidden=false;this.disabled=false;}
 setAttribute(){} focus(){}
 click(){this.dispatchEvent(new Event('click',{cancelable:true}));}
}
test('OCR failure permits manual preview and rereading the same image with a different language',async()=>{
 const doc=new View(),nodes=new Map(),get=id=>{if(!nodes.has(id))nodes.set(id,new View());return nodes.get(id);};
 doc.getElementById=get;
 const seen=[];
 const ui=mountAttachments(doc,{image:async()=>({extractImageText:async (file,{language})=>{
  seen.push([file,language]);
  if(language!=='ar')throw Object.assign(new Error('ocr-no-text'),{code:'ocr-no-text'});
  return 'اشرح البناء الضوئي';
 }})});
 const file={name:'page.jpg',type:'image/jpeg',size:100};
 get('ocrLanguage').value='auto';
 await ui.read(file,false);
 assert.equal(get('attachmentText').disabled,false);
 assert.equal(get('attachmentRetry').hidden,false);
 assert.match(get('attachmentStatus').textContent,/تضيفه يدوياً/);
 get('ocrLanguage').value='ar';
 get('attachmentRetry').click();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(seen,[[file,'auto'],[file,'ar']]);
 assert.equal(get('attachmentText').value,'اشرح البناء الضوئي');
 assert.equal(get('question').value,'');
 get('attachmentText').value='نص راجعته يدوياً';
 get('attachmentText').dispatchEvent(new Event('input'));
 get('attachmentInsert').click();
 assert.equal(get('question').value,'نص راجعته يدوياً');
});
