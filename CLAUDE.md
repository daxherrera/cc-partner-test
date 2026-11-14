# cc-partner-test — Privy/SIWS cross-auth harness

Next.js reference integration showing partners how to authenticate against CollectorCrypt and redeem NFTs. Two auth tracks and the `/connect-cc` global-wallet page live side by side. Not a production app — a working example. `README.md` is the partner-facing guide (Privy dashboard settings, domain limits, redeem contract, onboarding). Its `/connect-cc` paragraph predates the 2026-09-21 EVM-only finding below.

## Stack
Next.js 16 (App Router, Turbopack), React 19, TypeScript 7, `@privy-io/react-auth`, `@solana/web3.js` v3 + `@solana/kit` 8, Helius DAS.
Scripts are `dev`/`build`/`start` only: no tests, lint or CI config, no `packageManager`, `engines` or `.nvmrc`. One branch, `main`; the remote is GitHub (`github.com/daxherrera/cc-partner-test`), not GitLab.

## Auth tracks (partners pick `/` or `/siws`)
- **`/` (Privy)** — `app/page.tsx`; Privy identity token (`useIdentityToken()`); Privy setup in `app/providers.tsx`. The partner Privy app id must be the `privyAppId` of an enabled `PartnerApp` in the target backend.
- **`/siws` (native SIWS)** — `app/siws/page.tsx`; native `window.solana` Sign-In-With-Solana, nonce → verify → access token under `/auth/wallet/*`. The nonce call sends the editable "Partner slug or privyAppId" field (prefilled from `NEXT_PUBLIC_CC_SIWS_PARTNER_SLUG`, default `cc-partner-test`) as `partnerAppId` (the backend's deprecated alias of `partnerSlug`) and the editable Domain field (prefilled with the page hostname) as `domain`. The backend needs an enabled `PartnerApp` with `authMode` `siws` whose `allowedSiwsDomains` matches that domain.
- **`/connect-cc` (Privy global wallet)** — `app/connect-cc/page.tsx`; partner Privy login first, then `linkCrossAppAccount({ appId: CC_PRIVY_APP_ID })`. CC's wallet would arrive on the `cross_app` linked account (`embeddedWallets[0].address`), not in `useWallets()`. No redeem flow. Not a third auth path: its `callCC()` sends the same partner identity token as `/`, and backend code never takes a wallet from a `cross_app` account in a partner token (`backend/lib/privy-verified-wallets.ts` `verifiedWalletsFromClaim`).

Each page calls the CC backend with a **Bearer token** via its own local `callCC()` helper; `/`'s `connect()` (`GET /users/info`), both burn submits and the `/siws` `/auth/wallet/*` calls use `fetch` directly.

## Where things live
| Task | Location |
|------|----------|
| Call CC backend | `callCC()` in each page (Bearer = Privy identity token or SIWS access token). `apiUrl` is `NEXT_PUBLIC_CC_API_URL`, else dev-api on `/` and `/siws` but **prod** `api.collectorcrypt.com` on `/connect-cc` |
| Fetch CC NFTs (Helius DAS) / USDC balance (Helius RPC) | `fetchCcAssets()` in `app/helius.ts`, `fetchUsdcBalance()` in `/` and `/siws`; **proxied** through `app/api/helius/route.ts` |
| Redeem: prepare → sign → submit | `prepareRedemption()` (`POST /redeem/prepare`), then `signAndSubmitRedemption()` (sign → `POST /blockchain/:outboundShipmentId/burn`), in `/` and `/siws` (atomic burn + payment tx) |
| Env config | `.env.example` |

## Conventions / gotchas
- Browser env vars use `NEXT_PUBLIC_*` (partner and CC Privy app ids, CC API URL, Solana network, SIWS partner slug). **`HELIUS_API_KEY` is server-only.** `NEXT_PUBLIC_CC_SIWS_PARTNER_SLUG` and `NEXT_PUBLIC_USDC_MINT` (read only by the Helius route) fall back to code defaults and are missing from `.env.example`.
- Every Helius call (DAS and RPC) **must** go through `app/api/helius/route.ts`. It takes an intent
  (`{action:'ccAssets'|'usdcBalance', wallet, collection?}`) and builds the RPC
  itself — **never forward client JSON-RPC or `params`**, that is a public quota
  drain. Its guards (base58 wallet check, body and response caps, per-IP rate
  limit, upstream timeout, short cache) are constants at the top of the route.
  The rate limit is per instance, so a global budget still needs a shared counter.
- CC collections are hardcoded Metaplex + Core constants in `app/helius.ts` (`CC_COLLECTIONS`), used to filter `searchAssets`.
- Shipping address `country` requires the **full ISO-3166 name**, not a 2-char code (CC checkout rendering: the backend stores `country` verbatim and frontend `AddressModal` looks it up by name). A 2-char `state` code is fine: since backend 1d2c97ae (2026-05-16, on origin/main as of 2026-11-13) `/shipping-address/create` stores the ISO 3166-2 name via `normalizeStateName`.
- `app/providers.tsx` wraps every page, `/siws` included: with `NEXT_PUBLIC_PARTNER_PRIVY_APP_ID` unset it renders an error instead of the page. Keep its `privy:${ccProviderAppId}` login method (registers CC as a cross-app provider) and `createOnLogin: 'off'` (a partner-made wallet is unrelated to the user's CC wallet). Both exist for `/connect-cc`. Side effect on `/` (from the code, not observed): with `createOnLogin: 'off'` Privy creates no Solana wallet at an email or Google login, and backend code rejects a partner identity token with no verified Solana wallet (`backend/lib/privy.ts`, `selectPartnerWallet` check, 401).
- `/connect-cc` gets no CC Solana wallet: Privy global wallets are EVM-only (dax, 2026-09-21), so `embeddedWallets` comes back `[]` (seen 2026-07-11). Platform behaviour, not a harness bug: Privy's `useCrossAppAccounts` has only EVM signing methods (`chainId`, EIP-712).
- Turbopack builds without the old webpack IgnorePlugin for Privy's optional peers; a `webpack` key in `next.config.mjs` with no `turbopack` key makes the default `next build` exit 1 (`next/dist/lib/turbopack-warning.js`).
- `@solana-program/memo`, `system` and `token` have no import in `app/`, but Privy's dist imports them (optional peer deps): keep them.
- web3.js v3 (only `app/siws/page.tsx` imports it): legacy `Transaction.serialize()` returns a Promise; `VersionedTransaction.serialize()` stays sync.
- Layout exports `dynamic` to skip static prerender — placeholder Privy app id breaks build-time init.
- UI (`Section`/`Row`/`Button`) is inlined per page; no shared component lib, no external state (just `useState`).
