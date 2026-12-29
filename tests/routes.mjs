import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createModeRoutes, readModeState, registerModeRoutes, getModeController, ROUTE_PREFIX, DEFAULT_MEMORY_SETTINGS } from '../lib/index.js'
const directory = await mkdtemp(join(tmpdir(),'blackhole-routes-'))
const controller = getModeController(directory)
const preview = {source:{tokens:100,messages:3},sides:{}}
const defaults={roundInterval:0,retainRounds:1,summaryModel:null}
const memoryState={memory:DEFAULT_MEMORY_SETTINGS,memoryInherited:true}
const inherited=mode=>({mode,settings:defaults,settingsInherited:true,...memoryState})
const routes = createModeRoutes(controller,()=>preview,{
  listModels:async provider=>({providers:[{id:'summary',name:'Summary provider'}],models:provider?[{provider,id:'small',name:'Small'}]:[]}),
  validateSummaryModel:async model=>{if(model.provider!=='summary')throw new Error('unregistered provider')},
})
const server = createServer((request,response)=>{
  const route=routes.find(route=>route.path===new URL(request.url,'http://localhost').pathname)
  if(!route){response.writeHead(404);response.end();return}
  route.handler(request,response).catch(error=>{response.writeHead(500);response.end(String(error))})
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const origin=`http://127.0.0.1:${server.address().port}${ROUTE_PREFIX}`
async function call(leaf,body,method=body===undefined?'GET':'POST') {
  const response=await fetch(`${origin}/${leaf}`,{method,...body===undefined?{}:{body:typeof body==='string'?body:JSON.stringify(body)}})
  const text=await response.text()
  return {status:response.status,body:text?JSON.parse(text):null}
}
try {
  assert.deepEqual(readModeState(controller),inherited('native'))
  assert.deepEqual((await call('state')).body,{ok:true,state:inherited('native')})
  assert.deepEqual((await call('preview')).body.preview,preview)
  assert.equal((await call('preview',{})).status,405)
  assert.equal((await call('state',{})).status,405)
  assert.equal((await call('mode')).status,405)
  for(const mode of ['blackhole','ledger','index','native']) {
    const result=await call('mode',{mode})
    assert.equal(result.status,200)
    assert.deepEqual(result.body,{ok:true,state:inherited(mode)})
    assert.equal(controller.getMode(),mode)
  }
  for(const body of [{mode:'llm'},{mode:null},{},[],null,'','broken',{mode:'index',session:'s'},{mode:'native',pad:'x'.repeat(5000)}]) {
    assert.equal((await call('mode',body)).status,400)
    assert.equal(controller.getMode(),'native')
  }
  for(const legacy of ['format','chain','remote']) assert.equal((await call(legacy,{})).status,404)
  const fail=controller.subscribe(mode=>{if(mode!=='native')throw new Error('recall unavailable')})
  const rejected=await call('mode',{mode:'index'})
  assert.equal(rejected.status,500)
  assert.match(rejected.body.error,/recall unavailable/)
  assert.equal(controller.getMode(),'native')
  fail()
  assert.equal((await call('settings')).status,405)
  assert.equal((await call('models',{})).status,405)
  const selected={roundInterval:4,retainRounds:2,summaryModel:{provider:'summary',model:'small',maxTokens:4096}}
  const saved=await call('settings',selected)
  assert.equal(saved.status,200)
  assert.deepEqual(saved.body.state,{mode:'native',settings:selected,settingsInherited:false,...memoryState})
  assert.deepEqual((await call('mode',{mode:'ledger'})).body.state,{mode:'ledger',settings:selected,settingsInherited:false,...memoryState})
  for(const body of [{...selected,roundInterval:1.5},{...selected,unexpected:true},{inherit:false},
    {...selected,summaryModel:{...selected.summaryModel,provider:'missing'}}]) {
    assert.equal((await call('settings',body)).status,400)
    assert.deepEqual(controller.getSettings(),selected,'invalid requests preserve settings')
  }
  assert.deepEqual((await call('models')).body.providers,[{id:'summary',name:'Summary provider'}])
  assert.deepEqual((await call('models?provider=summary')).body.models,[{provider:'summary',id:'small',name:'Small'}])
  assert.equal((await call('models?provider=')).status,400)
  assert.deepEqual((await call('settings',{inherit:true})).body.state,inherited('ledger'))
  const registered=[],disposed=[]
  const dispose=registerModeRoutes({register(route){registered.push(route.path);return()=>disposed.push(route.path)}},controller,()=>preview)
  assert.deepEqual(registered,['state','preview','mode','settings','memory','models'].map(leaf=>`${ROUTE_PREFIX}/${leaf}`))
  dispose()
  assert.equal(disposed.length,6)
  let released=0,calls=0
  assert.throws(()=>registerModeRoutes({register(){if(++calls===2)throw new Error('duplicate');return()=>released++}},controller,()=>preview),/duplicate/)
  assert.equal(released,1,'partial route registration is rolled back')
  const broken=createModeRoutes(controller,()=>{throw new Error('preview failed')}).find(route=>route.path.endsWith('/preview'))
  const response={writeHead(status){this.status=status},end(text){this.body=JSON.parse(text)}}
  await broken.handler({method:'GET'},response)
  assert.equal(response.status,500)
  assert.match(response.body.error,/preview failed/)
  console.log('routes: PASS (real HTTP mode selection, validation, failures, retired routes, teardown)')
} finally {
  await new Promise(resolve=>server.close(resolve))
  await rm(directory,{recursive:true,force:true})
}
