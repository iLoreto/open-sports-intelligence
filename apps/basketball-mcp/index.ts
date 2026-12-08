import { teamService } from '../sports-mcp-core/team-service.ts';
export const service=teamService('basketball-mcp',{
  "nba": "basketball/nba",
  "wnba": "basketball/wnba",
  "ncaam": "basketball/mens-college-basketball",
  "ncaaw": "basketball/womens-college-basketball"
},false);
export default {fetch(request:Request,env:{PUBLIC_ACCESS?:string}){if(env.PUBLIC_ACCESS!=='enabled')return new Response('Service disabled pending review',{status:503});return service.handle(request);}};
