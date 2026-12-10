import { OAuthProvider, authorizationErrorRedirect } from '@cloudflare/workers-oauth-provider';
import { ORIGIN, RESOURCE, apiHandler, authHandler, createGateway } from './sports-oauth-flow.mjs';
const provider=new OAuthProvider({
 apiRoute:'/mcp/owner',
 apiHandler:{fetch:apiHandler},
 defaultHandler:{fetch(req,e){return authHandler(req,e,fetch,authorizationErrorRedirect);}},
 authorizeEndpoint:'/authorize',
 tokenEndpoint:'/oauth/token',
 scopesSupported:['sports:read'],
 resourceMetadata:{resource:RESOURCE,authorization_servers:[ORIGIN]},
 requiredScopes:['sports:read'],
 clientIdMetadataDocumentEnabled:true
});
export default createGateway(provider);
