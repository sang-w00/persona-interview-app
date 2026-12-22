import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store';

test('SQLite survives closing/reopening, enforces owner access, and persists deletion',()=>{
  const dir=mkdtempSync(join(tmpdir(),'imyeon-store-'));const path=join(dir,'records.sqlite');
  try{
    const first=new Store(path);first.put('session','one','owner-a',{id:'one',turns:['persisted Korean 답변']});first.close();
    const second=new Store(path);assert.deepEqual(second.get('session','one','owner-a'),{id:'one',turns:['persisted Korean 답변']});assert.equal(second.get('session','one','owner-b'),undefined);assert.equal(statSync(path).mode&0o777,0o600);second.deleteOwner('owner-a');second.close();
    const third=new Store(path);assert.deepEqual(third.list('session','owner-a'),[]);third.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});
