import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '../apps/api/src/db/migrate.ts';
import { EnsRepository } from '../apps/api/src/ens/repository.ts';
import type { Store } from '../apps/api/src/db/store.ts';
import type { IdentityEvidence } from '../packages/ens/src/standards.ts';
import { ADDR } from './api-support.ts';

test('ENS SQL migration preserves prior evidence and persists immutable versioned documents (embedded PostgreSQL)',async()=>{
  const db=new PGlite();
  try{
    const migrations=loadMigrations();
    for(const migration of migrations.filter(x=>x.version<'0007'))await db.exec(migration.upSql);
    await db.query(`INSERT INTO identity_snapshots(chain_id,subject_address,subject_kind,source_block,verification_state) VALUES(296,$1,'AGENT',10,'UNVERIFIED')`,[ADDR(1)]);
    const ens=migrations.find(x=>x.version==='0007')!;await db.exec(ens.upSql);
    const adapter={kind:'postgres',query:async(sql:string,args:unknown[]) => (await db.query(sql,args)).rows,execute:async(sql:string,args:unknown[])=>{const result=await db.query(sql,args);return {rowCount:result.affectedRows??0,rows:result.rows};},transaction:async(fn:(tx:Store)=>unknown)=>fn(adapter as unknown as Store)};
    const repo=new EnsRepository(adapter as unknown as Store,296,ADDR(3),false);
    const document={id:'a'.repeat(64),agentId:'7',name:'alpha.project.eth',operator:ADDR(1),document:{ensName:'alpha.project.eth',instifi:{runtime:ADDR(2)}},authorization:{signature:'0x00'}};
    await repo.putDocument(document);
    await repo.putDocument({...document,name:'evil.project.eth',document:{ensName:'evil.project.eth'}});
    assert.equal((await repo.document(document.id))?.name,'alpha.project.eth','existing signed version is immutable');
    assert.deepEqual(await repo.knownRuntimes('7'),[ADDR(2)]);
    const evidence={configured:true,status:'STALE',ensName:document.name,reason:'rotation',agentId:'7',registry:ADDR(3),executionChainId:296,ensChainId:11155111,runtime:ADDR(2),checkedAt:1,expiresAt:61,hederaBlock:'11',checks:{},records:{},accounts:[],paymentPreferences:[],permissions:[]} as IdentityEvidence;
    await repo.saveEvidence(evidence);assert.equal((await repo.history('7'))[0].status,'STALE');
    assert.equal((await db.query('SELECT * FROM identity_snapshots')).rows.length,2);
    await db.exec(ens.downSql);
    const snapshots=await db.query<{verification_state:string}>('SELECT verification_state FROM identity_snapshots ORDER BY source_block');
    assert.deepEqual(snapshots.rows.map(x=>x.verification_state),['UNVERIFIED','FAILED']);
    await db.exec(ens.upSql);assert.equal((await db.query('SELECT * FROM ens_documents')).rows.length,0);
  }finally{await db.close();}
});
