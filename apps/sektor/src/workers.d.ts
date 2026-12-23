/** Ambient declaration: the one in src/env.d.ts only augments, because that file is itself a module. */
declare module "cloudflare:workers" {
  export const env: Env;
}
