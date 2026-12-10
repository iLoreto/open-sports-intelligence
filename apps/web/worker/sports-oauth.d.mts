declare const gateway: { fetch(request: Request, env: unknown, ctx?: unknown): Promise<Response> };
export default gateway;
