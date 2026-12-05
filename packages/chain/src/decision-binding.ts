/** A self-signed HCS body is not evidence of authority over a registry entry. */
export async function decisionBinding(body:Record<string,unknown>,input:{chainId:number;registry:string;getAgent:(id:string)=>Promise<Record<string,unknown>|null>;getPolicyHash:(id:string)=>Promise<string|null>}):Promise<boolean> {
  const equal=(a:unknown,b:unknown)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
  if(body.chainId!==input.chainId||!equal(body.registry,input.registry)||!/^0x[0-9a-fA-F]{40}$/.test(String(body.runtime))||!/^[1-9][0-9]*$/.test(String(body.agentId)))return false;
  try{
    const id=String(body.agentId);
    const [agent,policyHash]=await Promise.all([input.getAgent(id),input.getPolicyHash(id)]);
    return !!agent && (Number(agent.status)===1||Number(agent.status)===2||agent.status==='ACTIVE'||agent.status==='PAUSED') && equal(agent.runtime,body.runtime) && !!policyHash && /^0x[0-9a-fA-F]{64}$/.test(String(body.policyHash)) && equal(policyHash,body.policyHash);
  }catch{return false;}
}
