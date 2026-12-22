declare module 'cloudflare:workers' { export const env: Record<string, unknown>; }
declare module 'cloudflare:node' {
  export function httpServerHandler(options: { port: number }): { fetch(request: Request): Promise<Response> };
}
declare module 'persona:assets' {
  export const assets: Record<string, { body: string; contentType: string }>;
}
