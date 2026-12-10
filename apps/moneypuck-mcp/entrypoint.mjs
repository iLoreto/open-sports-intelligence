// RPC is available only to a Cloudflare service binding, not an HTTP route.
import { WorkerEntrypoint } from 'cloudflare:workers';
import { handleMcp, callInternalTool } from './index.ts';
export default class MoneyPuckService extends WorkerEntrypoint {
 fetch(request){return handleMcp(request,this.env);}
 callTool(name,args){return callInternalTool(this.env.DATASETS,name,args);}
}
