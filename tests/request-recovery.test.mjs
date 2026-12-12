import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../index.html',import.meta.url),'utf8').split('<script>')[1].split('</script>')[0];
function fixture(fetch) {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id,{value:id==='answerLanguage'?'auto':'',style:{},content:'',
      replaceChildren(){this.content='';},append(n){this.content += n.textContent ?? '';},
      scrollIntoView(){},focus(){}});
    return nodes.get(id);
  };
  const context={document:{getElementById:get,dispatchEvent(){},createElement:()=>({}),createTextNode:textContent=>({textContent})},
    fetch,localStorage:{getItem(){},setItem(){}},AbortController,Event,
    setTimeout,clearTimeout,console:{warn(){}}};
  vm.runInNewContext(source,context);
  return get;
}
function res(status,value) { return new Response(JSON.stringify(value),{status}); }
test('retries one temporary server response, then displays answer with original payload',async()=>{
  const requests=[];
  const get=fixture(async(_url,options)=>{
    requests.push(JSON.parse(options.body));
    return requests.length===1 ? res(502,{error:'internal text'}) : res(200,{answer:'20'});
  });
  get('question').value='كم حاصل جمع 12 و8؟';
  await get('solve').onclick();
  assert.equal(requests.length,2);
  assert.deepEqual(requests[0],requests[1]);
  assert.equal(get('result').content,'20');
  assert.match(get('connectionStatus').textContent,/وصلت إجابة/);
});
test('persistent 502 leaves extracted question editable and identifies service failure',async()=>{
  let calls=0;
  const get=fixture(async()=>{calls++;return res(502,{error:'internal text'});});
  const q='نص مستخرج';
  get('question').value=q;
  await get('solve').onclick();
  assert.equal(calls,2);
  assert.equal(get('question').value,q);
  assert.match(get('result').content,/خدمة الإجابة رجّعت خطأ/);
  assert.doesNotMatch(get('result').content,/internal text/);
  assert.equal(get('solve').disabled,false);
});
test('malformed response and rate limit are distinct and are not retried',async()=>{
  for (const [response,pattern] of [
    [new Response('oops'),/من دون إجابة/],
    [res(429,{error:'limit'}),/مشغولة/]
  ]) {
    let calls=0;
    const get=fixture(async()=>{calls++;return response;});
    get('question').value='سؤال';
    await get('solve').onclick();
    assert.equal(calls,1);
    assert.match(get('result').content,pattern);
  }
});
test('clear aborts only the old request and does not overwrite a newer answer',async()=>{
  let settle, aborted;
  const get=fixture(async(_url,{signal})=>{
    if (settle) return res(200,{answer:'جديد'});
    aborted=signal;
    return new Promise(resolve=>{settle=resolve;});
  });
  get('question').value='قديم';
  const old=get('solve').onclick();
  get('clear').onclick();
  assert.equal(aborted.aborted,true);
  get('question').value='سؤال جديد';
  await get('solve').onclick();
  settle(res(200,{answer:'قديم'}));
  await old;
  assert.equal(get('result').content,'جديد');
});
