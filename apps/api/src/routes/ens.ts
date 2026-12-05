import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Address, Profile, PositiveId } from '../schemas.ts';
import { AppError, parseWith } from '../errors.ts';
import type { ServiceContext } from '../service.ts';
import { ensName } from '../../../../packages/ens/src/standards.ts';
import { namespacePlan } from '../../../../packages/ens/src/namespace.ts';
const Name=z.string().min(3).max(255).transform((value,ctx)=>{try{return ensName(value);}catch{ctx.addIssue({code:'custom',message:'Enter a valid full ENS name.'});return z.NEVER;}});
const Hex=z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/).max(16386).transform(value=>value as `0x${string}`);
const Hash=z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform(value=>value as `0x${string}`);
const Activation=z.object({agentId:PositiveId,name:Name,mode:z.enum(['create','attach']),expiresAt:z.number().int().positive(),profile:Profile.optional()}).strict();
const Management=z.object({agentId:PositiveId,name:Name,action:z.enum(['consents','grant','revoke','retire','text']),target:Address.optional(),keys:z.array(z.string()).min(1).max(3).optional(),key:z.string().max(100).optional(),value:z.string().max(8000).optional(),proofs:z.array(z.object({account:Address,expiresAt:z.number().int().positive(),signature:Hex}).strict()).max(2).optional(),oldAccounts:z.array(Address).max(20).optional()}).strict();
export async function registerEnsRoutes(app:FastifyInstance,ctx:ServiceContext) {
  const service=ctx.ens!;
  const guarded=<T>(fn:()=>Promise<T>)=>Promise.resolve().then(fn).catch(error=>{if(error instanceof AppError)throw error;throw new AppError('unprocessable','ENS operation could not be completed. Check its inputs, RPC and namespace configuration.');});
  const limited={config:{rateLimit:{max:20,timeWindow:'1 minute'}}};
  app.get('/api/ens/config',async()=>service.publicConfig());
  app.post('/api/ens/namespace/prepare',limited,async request=>guarded(()=>{const b=parseWith(z.object({parent:Name,owner:Address,issuer:Address}).strict(),request.body);return namespacePlan(service.client,b.parent,b.owner,b.issuer);}));
  app.get('/api/ens/resolve',limited,async request=>guarded(()=>service.verifier.discover(parseWith(z.object({name:Name}).strict(),request.query).name)));
  app.get('/api/ens/agents/:agentId',limited,async request=>guarded(async()=>{
    const {agentId}=parseWith(z.object({agentId:PositiveId}),request.params);
    return service.verifier.verify(agentId);
  }));
  app.get('/api/ens/agents/:agentId/history',async request=>guarded(()=>service.repository.history(parseWith(z.object({agentId:PositiveId}),request.params).agentId)));
  app.get('/api/ens/metadata/:id.json',async(request,reply)=>{
    const {id}=parseWith(z.object({id:z.string().regex(/^[0-9a-f]{64}$/)}),request.params);
    const record=await service.repository.document(id);
    if(!record)throw new AppError('not_found','Versioned identity document not found.');
    reply.header('cache-control','public, max-age=31536000, immutable');return record.document;
  });
  app.post('/api/ens/prepare',limited,async request=>guarded(()=>service.prepare(parseWith(Activation,request.body))));
  app.post('/api/ens/activate',limited,async request=>guarded(()=>{
    const {input,signature}=parseWith(z.object({input:Activation,signature:Hex}).strict(),request.body);return service.activate(input,signature);
  }));
  app.get('/api/ens/operations/:id',async request=>service.operation(parseWith(z.object({id:z.string().regex(/^[0-9a-f]{64}$/)}),request.params).id));
  app.post('/api/ens/confirm',limited,async request=>guarded(()=>{const b=parseWith(z.object({id:z.string().regex(/^[0-9a-f]{64}$/),index:z.number().int().min(-1).max(3),hash:Hash}).strict(),request.body);return service.confirm(b.id,b.index,b.hash);}));
  app.post('/api/ens/issue',limited,async request=>guarded(()=>service.issue(parseWith(z.object({id:z.string().regex(/^[0-9a-f]{64}$/)}).strict(),request.body).id)));
  app.post('/api/ens/manage',limited,async request=>guarded(()=>service.management(parseWith(Management,request.body))));
  app.post('/api/ens/manage/confirm',limited,async request=>guarded(()=>{const b=parseWith(z.object({input:Management,hash:Hash}).strict(),request.body);return service.confirmManagement(b.input,b.hash);}));
  app.post('/api/ens/refresh',limited,async request=>guarded(()=>{const b=parseWith(z.object({agentId:PositiveId}).strict(),request.body);return service.verifier.verify(b.agentId,undefined,true);}));
  app.get('/api/ens/activity',async()=>({events:await ctx.store.listAudit('ens','transaction')}));
}
