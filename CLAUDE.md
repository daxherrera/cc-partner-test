# cc-partner-test — Privy/SIWS cross-auth harness

Next.js reference integration showing partners how to authenticate against CollectorCrypt and redeem NFTs. Two auth tracks and the `/connect-cc` global-wallet page live side by side. Not a production app — a working example. `README.md` is the partner-facing guide (Privy dashboard settings, domain limits, redeem contract, onboarding).

## Stack
Next.js 16 (App Router, Turbopack), React 19, TypeScript 7, `@privy-io/react-auth`, `@privy-io/cross-app-connect` (Solana global-wallet requester), `@solana/web3.js` v3 + `@solana/kit` 8, Helius DAS.
Scripts are `dev`/`build`/`start`/`test` (Node 24 built-in test runner). No lint or CI config, no `packageManager`, `engines` or `.nvmrc`. One branch, `main`; the remote is GitHub (`github.com/daxherrera/cc-partner-test`), not GitLab.

## Auth tracks (partners pick `/` or `/siws`)
- **`/` (Privy)** — `app/page.tsx`; Privy identity token (`useIdentityToken()`); Privy setup in `app/providers.tsx`. The partner Privy app id must be the `privyAppId` of an enabled `PartnerApp` in the target backend.
- **`/siws` (native SIWS)** — `app/siws/page.tsx`; native `window.solana` Sign-In-With-Solana, nonce → verify → access token under `/auth/wallet/*`. The nonce call sends the editable "Partner slug or privyAppId" field (prefilled from `NEXT_PUBLIC_CC_SIWS_PARTNER_SLUG`, default `cc-partner-test`) as `partnerAppId` (the backend's deprecated alias of `partnerSlug`) and the editable Domain field (prefilled with the page hostname) as `domain`. The backend needs an enabled `PartnerApp` with `authMode` `siws` whose `allowedSiwsDomains` matches that domain.
- **`/connect-cc` (Privy global wallet, Solana)** — `app/connect-cc/page.tsx`; connects CC's registered Wallet Standard wallet (`app/ccWallet.ts`), which opens CC's `/cross-app/connect` and `/cross-app/transact` pages in popups (`frontend/src/pages/CrossAppWalletPage`), then SIWS-logs in (or links to the signed-in partner user) through that wallet. The only supported transaction is the fixed, unsent test memo. Use a separate partner wallet for redemption. Its `createCcReader()` sends the same partner identity token as `/`; the token carries the CC wallet as a SIWS-verified `wallet` account, and the demo requires a connected, linked Solana wallet for CC calls. It always sends `X-CC-Wallet`. Disconnect, partner logout, partner unlink and the CC partner API block are separate controls. CC's popup requires the frontend flag, API switch, and an enabled `siws` PartnerApp with `walletPopupEnabled: true` and a matching `allowedSiwsDomains` entry (backend `GET /cross-app/partner`). The switch defaults off per partner. The dev row `cc-partner-test` lists partner.daxherrera.com and gwak.daxherrera.com, so the harness on any other origin, localhost included, is refused. Its EVM section keeps `linkCrossAppAccount`, whose `cross_app` account the backend never takes a wallet from (`backend/lib/privy-verified-wallets.ts` `verifiedWalletsFromClaim`).

Each page calls the CC backend with a **Bearer token** via its own local `callCC()` or `createCcReader()` helper. `/`'s `connect()` (`GET /users/info`), both burn submits and the `/siws` `/auth/wallet/*` calls use `fetch` directly.

## Where things live
| Task | Location |
|------|----------|
| Call CC backend | `callCC()` on `/` and `/siws`, `app/connect-cc/partnerApi.ts` on `/connect-cc`. All default to dev-api via `app/ccEnvironment.ts` |
| Fetch CC NFTs (Helius DAS) / USDC balance (Helius RPC) | `fetchCcAssets()` in `app/helius.ts`, `fetchUsdcBalance()` in `/` and `/siws`; **proxied** through `app/api/helius/route.ts` |
| Redeem: prepare → sign → submit | `prepareRedemption()` (`POST /redeem/prepare`), then `signAndSubmitRedemption()` (sign → `POST /blockchain/:outboundShipmentId/burn`), in `/` and `/siws` (atomic burn + payment tx) |
| CC Solana global wallet (requester) | `app/ccWallet.ts`: CC app id, API, site and page URLs, chain, `registerCcWallet()`; `?cc=dev` / `?cc=prod` on `/connect-cc` only swaps in a whole preset (`app/ccEnvironment.ts`) over the env config; `app/providers.tsx` registers the wallet at module scope |
| Env config | `.env.example` |

## Conventions / gotchas
- Browser env vars use `NEXT_PUBLIC_*` (partner and CC Privy app ids, CC API URL, CC site URL, Solana network, SIWS partner slug). **`HELIUS_API_KEY` is server-only.** `NEXT_PUBLIC_CC_SIWS_PARTNER_SLUG` and `NEXT_PUBLIC_USDC_MINT` (read only by the Helius route) fall back to code defaults.
- Every Helius call (DAS and RPC) **must** go through `app/api/helius/route.ts`. It takes an intent
  (`{action:'ccAssets'|'usdcBalance', wallet, collection?}`) and builds the RPC
  itself — **never forward client JSON-RPC or `params`**, that is a public quota
  drain. Its guards (base58 wallet check, body and response caps, per-IP rate
  limit, upstream timeout, short cache) are constants at the top of the route.
  The rate limit is per instance, so a global budget still needs a shared counter.
- CC collections are hardcoded Metaplex + Core constants in `app/helius.ts` (`CC_COLLECTIONS`), used to filter `searchAssets`.
- Shipping address `country` requires the **full ISO-3166 name**, not a 2-char code (CC checkout rendering: the backend stores `country` verbatim and frontend `AddressModal` looks it up by name). A 2-char `state` code is fine: since backend 1d2c97ae (2026-05-16, on origin/main as of 2026-11-13) `/shipping-address/create` stores the ISO 3166-2 name via `normalizeStateName`.
- `app/providers.tsx` wraps every page, `/siws` included: with `NEXT_PUBLIC_PARTNER_PRIVY_APP_ID` unset it renders an error instead of the page. Keep its `privy:${CC_PRIVY_APP_ID}` login method (registers CC as an EVM cross-app provider for `linkCrossAppAccount`) and `createOnLogin: 'off'` (a partner-made wallet is unrelated to the user's CC wallet, and a partner embedded wallet would win `selectPartnerWallet` over the SIWS-linked CC wallet). Both exist for `/connect-cc`. Its module-scope `registerCcWallet()` also lists "Collector Crypt (Solana)" as a detected wallet in Privy's modal on every page. Side effect on `/` (from the code, not observed): with `createOnLogin: 'off'` Privy creates no Solana wallet at an email or Google login, and backend code rejects a partner identity token with no verified Solana wallet (`backend/lib/privy.ts`, `selectPartnerWallet` check, 401).
- Privy's hosted cross-app pages and `useCrossAppAccounts` are EVM-only: the `cross_app` account's `embeddedWallets` came back `[]` (2026-07-11). Solana needs `@privy-io/cross-app-connect/solana` plus CC-hosted provider pages, reached through `overrideConnectUrl` / `overrideTransactUrl`, so no Privy dashboard setting is involved. `/connect-cc` takes its cluster from the CC environment that `NEXT_PUBLIC_CC_API_URL` picks (`resolveEnvironment()` in `app/ccEnvironment.ts`, unset means dev, another API host goes by `NEXT_PUBLIC_SOLANA_NETWORK`), because CC's pages refuse a request for another cluster; `NEXT_PUBLIC_CC_PRIVY_APP_ID` and `NEXT_PUBLIC_CC_SITE_URL` only override the app id and site.
- partner.daxherrera.com is Vercel project `daxherreras-projects/cc-partner-test`; its production env targets the CC prod API (2026-12-15), so test CC dev there with `/connect-cc?cc=dev`. The Partner Test Privy app allows only `https://partner.daxherrera.com` and `https://gwak.daxherrera.com` (an ngrok tunnel; 2026-12-15), so partner Privy login fails on `localhost`. The 2026-12-15 dev e2e served a local `next build` with `NEXT_PUBLIC_CC_SITE_URL=http://localhost:8000` on `https://partner.daxherrera.com` through Playwright `context.route`.
- Turbopack builds without the old webpack IgnorePlugin for Privy's optional peers; a `webpack` key in `next.config.mjs` with no `turbopack` key makes the default `next build` exit 1 (`next/dist/lib/turbopack-warning.js`).
- `@solana-program/memo`, `system` and `token` have no import in `app/`, but Privy's dist imports them (optional peer deps): keep them.
- web3.js v3 (imported by `app/siws/page.tsx` and `app/connect-cc/page.tsx`): legacy `Transaction.serialize()` returns a Promise; `VersionedTransaction.serialize()` stays sync.
- Layout exports `dynamic` to skip static prerender — placeholder Privy app id breaks build-time init.
- UI (`Section`/`Row`/`Button`) is inlined per page; no shared component lib, no external state (just `useState`).
