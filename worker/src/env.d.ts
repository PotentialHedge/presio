declare module "*.md" {
  const text: string;
  export default text;
}
declare module "*.txt" {
  const text: string;
  export default text;
}
declare module "cloudflare:workers" {
  export const env: {
    ASSETS: { fetch(request: Request | string): Promise<Response> };
    VERSION: { timestamp?: string };
  };
}
declare module "cloudflare:node" {
  export function handleAsNodeRequest(port: number, request: Request): Promise<Response>;
}
