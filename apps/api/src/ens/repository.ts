import type { Store } from '../db/store.ts';
import type { IdentityEvidence, PlannedTransaction } from '../../../../packages/ens/src/standards.ts';
import type { Address, Hex } from 'viem';

export interface IdentityDocument {
  id: string; agentId: string; name: string; operator: Address;
  document: Record<string,unknown>; authorization: Record<string,unknown>;
}
export interface EnsOperation {
  id:string; agentId:string; name:string; operator:Address; runtime:Address; resolver:Address;
  mode:'create'|'attach'; documentId:string; metadataURI:string; metadataHash:Hex; policyHash:Hex;
  plans:PlannedTransaction[]; receipts:Record<string,{hash:Hex;blockNumber:string;blockHash:Hex}>;
  issuance:PlannedTransaction|null; issuer:Address|null; state:'PENDING'|'VERIFIED'; createdAt:number;
  issuanceSigned?:Hex; issuanceHash?:Hex;
}
export class EnsRepository {
  private documents = new Map<string,IdentityDocument>();
  private operations = new Map<string,EnsOperation>();
  private evidence: IdentityEvidence[] = [];
  constructor(private db:Store|null,private chainId:number,private registry:string,private isTest:boolean) {}
  private usable() { if (!this.isTest && (!this.db || this.db.kind !== 'postgres')) throw new Error('ENS persistence requires PostgreSQL and migration 0007.'); }
  async serialized<T>(scope:string,fn:()=>Promise<T>):Promise<T> {
    this.usable();
    if(!this.db||this.db.kind!=='postgres')return fn();
    return this.db.transaction(async tx=>{await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`instifi:ens:${scope}`]);return fn();});
  }
  async addReceipt(id:string,index:number,receipt:EnsOperation['receipts'][string]) {
    return this.serialized(`operation:${id}`,async()=>{const operation=await this.operation(id);if(!operation)throw new Error('Operation missing');operation.receipts[String(index)]=receipt;await this.putOperation(operation);return operation;});
  }
  async patchOperation(id:string,patch:Partial<Pick<EnsOperation,'state'|'issuanceSigned'|'issuanceHash'>>) {
    return this.serialized(`operation:${id}`,async()=>{const operation=await this.operation(id);if(!operation)throw new Error('Operation missing');Object.assign(operation,patch);await this.putOperation(operation);return operation;});
  }
  async knownRuntimes(agentId:string):Promise<Address[]> {
    if(!this.db||this.db.kind!=='postgres')return [...new Set([...this.documents.values()].filter(x=>x.agentId===agentId).map(x=>(x.document.instifi as {runtime:Address}).runtime))];
    const rows=await this.db.query('SELECT DISTINCT document->\'instifi\'->>\'runtime\' AS runtime FROM ens_documents WHERE chain_id=$1 AND registry=$2 AND agent_id=$3',[this.chainId,this.registry.toLowerCase(),agentId]);
    return rows.map(x=>x.runtime as Address);
  }
  async document(id:string):Promise<IdentityDocument|null> {
    this.usable();
    if (!this.db || this.db.kind !== 'postgres') return this.documents.get(id) ?? null;
    const [row] = await this.db.query('SELECT * FROM ens_documents WHERE id=$1 AND chain_id=$2 AND registry=$3',[id,this.chainId,this.registry.toLowerCase()]);
    return row ? {id:String(row.id),agentId:String(row.agent_id),name:String(row.ens_name),operator:row.operator as Address,document:row.document as Record<string,unknown>,authorization:row.signed_authorization as Record<string,unknown>}:null;
  }
  async putDocument(value:IdentityDocument) {
    this.usable();
    if (!this.db || this.db.kind !== 'postgres') { if (!this.documents.has(value.id)) this.documents.set(value.id,structuredClone(value)); return; }
    await this.db.execute('INSERT INTO ens_documents(id,chain_id,registry,agent_id,ens_name,operator,document,signed_authorization) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO NOTHING',[value.id,this.chainId,this.registry.toLowerCase(),value.agentId,value.name,value.operator.toLowerCase(),JSON.stringify(value.document),JSON.stringify(value.authorization)]);
  }
  async operation(id:string):Promise<EnsOperation|null> {
    this.usable();
    if (!this.db || this.db.kind !== 'postgres') return structuredClone(this.operations.get(id) ?? null);
    const [row] = await this.db.query('SELECT payload FROM ens_operations WHERE id=$1',[id]);
    return row ? row.payload as unknown as EnsOperation:null;
  }
  async putOperation(value:EnsOperation,insertOnly=false) {
    this.usable();
    if (!this.db || this.db.kind !== 'postgres') { if (!insertOnly || !this.operations.has(value.id)) this.operations.set(value.id,structuredClone(value)); return; }
    await this.db.execute(`INSERT INTO ens_operations(id,agent_id,payload) VALUES($1,$2,$3) ON CONFLICT(id) ${insertOnly?'DO NOTHING':"DO UPDATE SET payload=EXCLUDED.payload, updated_at=now()"}`,[value.id,value.agentId,JSON.stringify(value)]);
  }
  async saveEvidence(value:IdentityEvidence) {
    this.usable();
    if (!this.db || this.db.kind !== 'postgres') { this.evidence.push(structuredClone(value)); return; }
    await this.db.transaction(async tx => {
      await tx.execute('INSERT INTO ens_evidence(chain_id,registry,agent_id,ens_name,payload) VALUES($1,$2,$3,$4,$5)',[this.chainId,this.registry.toLowerCase(),value.agentId,value.ensName,JSON.stringify(value)]);
      if (value.runtime && value.hederaBlock) await tx.execute(`INSERT INTO identity_snapshots(chain_id,subject_address,subject_kind,source_block,ens_name,ens_resolver,ens_owner,identity_id,identity_registry,verification_state,evidence) VALUES($1,$2,'AGENT',$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,[this.chainId,value.runtime.toLowerCase(),value.hederaBlock,value.ensName,value.resolver?.toLowerCase() ?? null,value.owner?.toLowerCase() ?? null,value.agentId,this.registry.toLowerCase(),value.status,JSON.stringify(value)]);
    });
  }
  async history(agentId:string):Promise<IdentityEvidence[]> {
    this.usable();
    if (!this.db || this.db.kind !== 'postgres') return this.evidence.filter(x=>x.agentId===agentId).slice(-50).reverse();
    const rows = await this.db.query('SELECT payload FROM ens_evidence WHERE chain_id=$1 AND registry=$2 AND agent_id=$3 ORDER BY id DESC LIMIT 50',[this.chainId,this.registry.toLowerCase(),agentId]);
    return rows.map(row=>row.payload as unknown as IdentityEvidence);
  }
}
