// Ambient names the documentation's code blocks may use without setting them up first (scripts/check-doc-blocks.mjs
// type-checks every block with this file). Each stands for something your own application has.
import type { ExponentialClient } from '@exponentialcms/client';
import type { Basket, CommerceClient, HeaderSource } from '@exponentialcms/commerce';

declare global {
  /** A client of your site, as `createClient({ url, siteaccess })` makes it. */
  const client: ExponentialClient;
  /** The shop client of your server, as `createCommerceClient({ baseUrl })` makes it. */
  const shop: CommerceClient;
  /** A basket the shop client answered. */
  const basket: Basket;
  /** The Web Request a route of your framework received. */
  const request: Request;
  /** The address of your site, `https://www.example.com`. */
  const url: string;
  /** The credentials of a signed-in user: an `AuthStrategy` of @exponentialcms/client or @exponentialcms/auth. */
  const userAuth: HeaderSource;
  /** The server side of your sign-in (such as @exponentialcms/auth/server): the session of a request. */
  const bffAuth: { clientAuth(request: Request): Promise<{ authenticated: boolean; auth: HeaderSource }> };
  /** A visitor's OAuth session of your application. */
  const session: { accessToken: string; refresh(): Promise<boolean> };
}

export {};
