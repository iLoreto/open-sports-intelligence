import { teamService } from '../sports-mcp-core/team-service.ts';
export const service=teamService('soccer-mcp',{
  "epl": "soccer/eng.1",
  "champions": "soccer/uefa.champions",
  "europa": "soccer/uefa.europa",
  "seriea": "soccer/ita.1",
  "laliga": "soccer/esp.1",
  "bundesliga": "soccer/ger.1",
  "ligue1": "soccer/fra.1",
  "ligamx": "soccer/mex.1",
  "mls": "soccer/usa.1",
  "coppa": "soccer/ita.coppa_italia",
  "nations": "soccer/uefa.nations"
},true);
export default {fetch(request:Request,env:{PUBLIC_ACCESS?:string}){if(env.PUBLIC_ACCESS!=='enabled')return new Response('Service disabled pending review',{status:503});return service.handle(request);}};
