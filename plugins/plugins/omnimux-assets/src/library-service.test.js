import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {apply} from './index.js';
import {storagePath} from './import-sources.js';
test('asset service exposes authoritative detail without a loopback HTTP request',async()=>{
 const root=mkdtempSync(join(tmpdir(),'asset-service-3307-'));const prior=process.env.DSH_HOME;process.env.DSH_HOME=root;
 try{let service;apply({provide(name,value){if(name==='assetLibrary')service=value;},tools:{register(){}},systemPrompt:{section(){}}});
 const source=join(root,'hero.png');writeFileSync(source,'test-image');
 const {asset}=await service.saveTypedAsset({name:'角色',type:'character',files:[{real_path:source}]});
 assert.equal(typeof service.getAsset,'function');
 assert.equal(typeof service.listAssets,'function');
 assert.equal(typeof service.readTextFile,'function');
 const detail=service.getAsset(asset.id);assert.equal(detail.id,asset.id);assert.equal(detail.files.length,1);assert.ok(detail.files[0].real_path);
 const jsonPath=join(root,'tpl.json');writeFileSync(jsonPath,JSON.stringify({hello:'world'}));
 const {asset:jsonAsset}=await service.saveTypedAsset({name:'模板',type:'style',files:[{real_path:jsonPath}]});
 const listed=service.listAssets({type:'style'});assert.ok(listed.some(item=>item.id===jsonAsset.id));
 const readRes=await service.readTextFile(jsonAsset.id,jsonAsset.files[0].id);assert.equal(JSON.parse(readRes.content).hello,'world');
 }finally{if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(root,{recursive:true,force:true});}
});
test('asset service writeTextFile enforces expectedEtag and never forces',async()=>{
 const root=mkdtempSync(join(tmpdir(),'asset-service-write-'));const prior=process.env.DSH_HOME;process.env.DSH_HOME=root;
 try{let service;apply({provide(name,value){if(name==='assetLibrary')service=value;},tools:{register(){}},systemPrompt:{section(){}}});
 const src=join(root,'recipe.json');writeFileSync(src,JSON.stringify({v:1}));
 const {asset}=await service.saveTypedAsset({name:'写入测试',type:'knowledge',tags:['复刻配方'],files:[{real_path:src,original_name:'recipe.json'}]});
 const fileId=asset.files[0].id;
 const first=await service.readTextFile(asset.id,fileId);
 await assert.rejects(()=>service.writeTextFile(asset.id,fileId,'',{content:'{"v":2}'}),(e)=>e.code==='etag-required');
 await assert.rejects(()=>service.writeTextFile(asset.id,fileId,'',{content:'{"v":2}',expectedEtag:'stale',force:true}),(e)=>e.code==='file-conflict'&&typeof e.currentEtag==='string');
 const ok=await service.writeTextFile(asset.id,fileId,'',{content:'{"v":2}',expectedEtag:first.etag});
 assert.notEqual(ok.etag,first.etag);
 const after=await service.readTextFile(asset.id,fileId);assert.equal(JSON.parse(after.content).v,2);assert.equal(after.etag,ok.etag);
 await assert.rejects(()=>service.writeTextFile(asset.id,fileId,'',{content:'{"v":3}',expectedEtag:first.etag}),(e)=>e.code==='file-conflict');
 }finally{if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(root,{recursive:true,force:true});}
});

test('Workflow promotions require registered media independently of pending picker selections', async () => {
  const base = mkdtempSync(join(tmpdir(), 'assets-workflow-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = join(base, 'profile')
  try {
    const media = join(base, 'selected.png')
    const extra = join(base, 'unregistered.png')
    const canonicalMedia = storagePath(media)
    const seen = []
    writeFileSync(media, 'fixture')
    writeFileSync(extra, 'unregistered')
    const services = new Map()
    apply({
      provide: (name, service) => services.set(name, service),
      get: name => services.get(name),
      tools: { register() {} },
      systemPrompt: { section() {} },
    })
    const imports = services.get('assetImportSources')
    const library = services.get('assetLibrary')
    const input = { name: 'Canvas asset', source: 'workflow-canvas', files: [{ real_path: media }] }
    const session = { peer: {}, selectionScope: 'test' }
    await imports.remember([media], session)
    await assert.rejects(library.saveTypedAsset(input), { code: 'path-denied' })
    assert.equal(library.listAssets().length, 0)
    const [selected] = await imports.prepare([media], session)
    const { dev, ino } = selected.tree
    services.set('workflowAssetSources', {
      resolve: async paths => {
        seen.push(paths)
        return paths.includes(canonicalMedia) ? [{ path: canonicalMedia, dev, ino }] : []
      },
    })
    await assert.rejects(
      library.saveTypedAsset({ ...input, files: [{ real_path: media }, { real_path: extra }] }),
      { code: 'path-denied' },
    )
    assert.equal(library.listAssets().length, 0)
    const { asset } = await library.saveTypedAsset(input)
    assert.equal(asset.files.length, 1)
    assert.notEqual(asset.files[0].real_path, media)
    assert.deepEqual(seen, [[canonicalMedia, storagePath(extra)], [canonicalMedia]])
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(base, { recursive: true, force: true })
  }
})
