import { OAuthProvider, authorizationErrorRedirect } from '@cloudflare/workers-oauth-provider';
import { ORIGIN, RESOURCE, apiHandler, authHandler, createGateway } from './oauth-flow.mjs';
const provider=new OAuthProvider({
 apiRoute:'/mcp',
 apiHandler:{fetch:apiHandler},
 defaultHandler:{fetch(req,e){return authHandler(req,e,fetch,authorizationErrorRedirect);}},
 authorizeEndpoint:'/authorize',
 tokenEndpoint:'/oauth/token',
 scopesSupported:['devops:read','devops:write'],
 resourceMetadata:{resource:RESOURCE,authorization_servers:[ORIGIN]},
 requiredScopes:['devops:read'],
 clientIdMetadataDocumentEnabled:true
});
export default createGateway(provider);
