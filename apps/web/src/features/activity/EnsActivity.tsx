import { useApiQuery } from '../../api/query.ts';
import { Panel } from '../../ui/Panel.tsx';
import { useAppConfig } from '../../app/ConfigProvider.tsx';
import { explorerTxUrl, formatDateTime } from '../../api/format.ts';
type Event={id:string;createdAt:number;payload:{agentId:string;name:string;chainId:number;label:string;hash:string}};
export function EnsActivity({agentId}:{agentId:string|null}){
  const config=useAppConfig();const result=useApiQuery<{events:Event[]}>('/api/ens/activity',{interval:15000});
  const events=(result.data?.events??[]).filter(x=>!agentId||x.payload.agentId===agentId).slice(-30).reverse();
  return <Panel title="Confirmed ENS identity transactions">{events.length?events.map(event=><p key={event.id}>{formatDateTime(event.createdAt)} · {event.payload.name} · {event.payload.label} · {event.payload.chainId===11155111?'Sepolia':'Hedera'} · <a href={event.payload.chainId===11155111?`https://sepolia.etherscan.io/tx/${event.payload.hash}`:explorerTxUrl(config.explorerUrl,event.payload.hash) ?? undefined} target="_blank" rel="noreferrer">{event.payload.hash.slice(0,14)}…</a></p>):<p>No confirmed ENS transactions recorded.</p>}</Panel>;
}
