# CC Partner Test

Reference Next.js app showing how a partner integrates their
Privy-authenticated users with the CollectorCrypt API.

## What this demonstrates

A partner app authenticates its own users with its own Privy app, then sends
the resulting **Privy identity token** as a `Bearer` header to CollectorCrypt.
CC verifies the token against the partner app's public JWKS, finds (or
creates) a CC user row keyed on the wallet from the token's
`linked_accounts`, and authorizes the user against CC's user-self API.

No app secrets are exchanged. No cross-app linking is required for API auth.

### Three tracks

- **`/`** — partner Privy identity token (this page).
- **`/siws`** — native Sign-In-With-Solana (`window.solana`, no Privy).
- **`/connect-cc`** — **Connect with Collector Crypt**: the user's Collector
  Crypt Solana wallet through Privy global wallets. `app/ccWallet.ts`
  registers CC's wallet with Wallet Standard (`registerPrivyCrossAppWallet`
  from `@privy-io/cross-app-connect/solana`). Connecting opens CC's
  `/cross-app/connect` page in a popup, where the user logs in to Collector
  Crypt and approves sharing their wallet address. Every signature opens CC's
  `/cross-app/transact` page for the user's approval. The partner then signs
  the user in with Sign-In-With-Solana through that wallet (or links it to the
  partner user already signed in), so the partner identity token carries the
  CC wallet with proof of ownership. This page requires the connected Solana
  wallet to be linked to the current partner user and sends that wallet as
  `X-CC-Wallet` on every CC API call. Disconnect, logout, unlink and account
  changes clear the results and cancel pending reads.
  Privy hosts cross-app pages only for EVM, so CC hosts the Solana pages and
  the wallet points at them with `overrideConnectUrl` / `overrideTransactUrl`;
  no additional Privy dashboard setting is needed for the popup. CC enables
  the popup separately for each participating SIWS partner. Your site must
  use HTTPS on the default port and its hostname must match that partner's
  SIWS domain list. The CC site and API must also have the feature enabled.
  `NEXT_PUBLIC_CC_API_URL` picks the CC environment and
  cluster. The default is CC dev.
  `NEXT_PUBLIC_CC_PRIVY_APP_ID` and `NEXT_PUBLIC_CC_SITE_URL` override that
  environment's app id and site, for a local CC site. Open `/connect-cc?cc=dev` or
  `/connect-cc?cc=prod` to use a whole CC environment (app id, site, API and
  cluster) instead of the env config. The page keeps Privy's hosted
  EVM cross-app link as a separate section; it shares only CC's EVM wallet
  and does not authenticate against the CC API.

### Wallet connections and partner access

- **Connect** shares your Solana address. This release of the CC Solana
  popup supports SIWS sign-in or linking and signing one fixed test memo
  (`cc partner test`). The demo never submits the memo. Generic messages,
  sending transactions and real redemption through the CC global connector
  are unsupported. Use a supported partner wallet on `/` or `/siws` for
  redemption.
- **Sign in** signs you into the partner with this wallet. **Link** adds it
  to the partner user shown on screen. During the SIWS signature request,
  the demo tells the CC popup which action you chose and, for a link, the
  partner user ID. This display hint leaves the signed message unchanged.
- **Disconnect** closes the wallet connection. **Log out** ends the partner
  session. Both leave the verified wallet on the partner account. The
  partner can use identity tokens to access CC data, including shipping
  addresses, without asking for another signature.
- **Unlink Solana wallet from partner** removes that partner login method.
  Keep an email, Google login or other external Solana login so you can
  still sign in. Previously issued tokens may work until they expire.
- **Settings → Wallet → Partner access** on CC lets you block the partner's
  Privy API access separately. That control does not end native SIWS
  sessions or cancel transactions you already signed.

## Auth flow on `/`

```
[Partner user]
    │ logs in with partner Privy (email / Google / wallet)
    ▼
[Partner frontend]
    │ getIdentityToken()  →  signed JWT with linked_accounts
    │ Authorization: Bearer <identityToken>
    ▼
[CC backend]
    │ verify signature via https://auth.privy.io/api/v1/apps/{partnerAppId}/jwks.json
    │ check `aud` is registered in CC's PartnerApp table
    │ keep valid Solana wallets with a positive per-wallet `lv`
    │ prefer the first verified embedded wallet, else the first verified wallet
    │ findOrCreateByPartnerWallet(wallet, partnerAppId)
    ▼
[CC user row]  ←─ stamps originPartnerAppId on first sight
```

The initial `GET /users/info` lets CC choose the default wallet. This demo
uses the returned `wallet` for assets, USDC balance, and signer selection,
and sends it as `X-CC-Wallet` on every subsequent authenticated request,
including redemption preparation and submission. A partner can select a
different wallet by sending that header on the initial request too; it must
exactly match a verified Solana wallet in the token. Blank selectors and
addresses outside that set are rejected. Partner token emails and DIDs do
not select or populate the CC user row.

## Setup

```bash
npm install
cp .env.example .env.local
# edit .env.local — set NEXT_PUBLIC_PARTNER_PRIVY_APP_ID + NEXT_PUBLIC_CC_API_URL
npm run dev
```

Open `http://localhost:3000` (or your tunnel URL). The CC wallet popup
requires a registered HTTPS hostname.

Run `npm test` with Node 24 for local unit tests and
`./node_modules/.bin/tsc --noEmit --incremental false` for typechecking.

### Required Privy dashboard settings on the partner app

1. **Settings → Authentication → Return user data in an identity token**
   must be **on**. Without it, the identity token doesn't carry
   `linked_accounts`, and CC can't read the wallet.
2. **Settings → Domains → Allowed Origins** — add the URL the user reaches
   the partner app at (e.g. `http://localhost:3000`,
   `https://your-app.com`). Without this, the Privy SDK refuses to
   initialize.

### Env vars

- `NEXT_PUBLIC_PARTNER_PRIVY_APP_ID` — your Privy app ID. CC must register
  this in its `PartnerApp` table before your tokens are accepted.
- `NEXT_PUBLIC_CC_API_URL` — all routes default to
  `https://dev-api.collectorcrypt.com` (devnet). Set
  `https://api.collectorcrypt.com` for production (mainnet). The wallet
  provider, signing cluster, Helius lookups and default USDC mint follow
  the selected API.
- `NEXT_PUBLIC_SOLANA_NETWORK` — `mainnet` or `devnet` (default) for a custom
  API such as localhost. Known CC API URLs take precedence.
- `NEXT_PUBLIC_CC_PRIVY_APP_ID`, `NEXT_PUBLIC_CC_SITE_URL` — optional local
  overrides. Known CC values belonging to the other environment are ignored.
  Only `/connect-cc` accepts `?cc=dev` or `?cc=prod` to switch the complete
  preset independently of the redemption pages and ignore overrides.
- `NEXT_PUBLIC_USDC_MINT` — optional override for the Helius balance lookup.
  Leave it unset to use CC's mint for the selected cluster.

## Deploying

Privy's SDK refuses Public-Suffix-List domains for cookie reasons (so
`*.ngrok-free.dev`, `*.vercel.app` etc. won't work). Use a domain you
control, or a reserved ngrok domain like `yourname.ngrok.app`.

1. Deploy (Vercel, your platform of choice, or any Node host).
2. Set `NEXT_PUBLIC_PARTNER_PRIVY_APP_ID` and `NEXT_PUBLIC_CC_API_URL` env
   vars.
3. Add the deploy URL to your Privy app's **Allowed Origins**.
4. Coordinate with CollectorCrypt to add the deploy URL to CC's CORS
   allowlist (this happens alongside your `PartnerApp` registration; CC's
   `PartnerApp` table has an `allowedOrigins` field that's consulted at
   request time).

## What the page does

- **Section 1 — Partner Privy session**: DID and email from your Privy app,
  plus the Solana wallet selected by CC after connecting.
- **Section 2 — Identity token**: raw token + decoded claims. Useful to
  inspect what's being sent to CC.
- **Section 3 — Connect to CollectorCrypt**: `GET /users/info` with the
  identity token as Bearer. On 200, CC has registered (or found) the user.
- **Section 4 — User-self API**: example calls partner-originated users can
  make — profile, cards, shipping addresses, outbound shipments, plus
  example mutations (update bio, add a shipping address). Admin / shipper /
  vault routes are deliberately blocked for partner users by CC's backend.
- **Section 5 — Redeem cards**: enter comma-separated NFT addresses and a
  shipping address ID, hit "Prepare redemption" — calls
  `POST /redeem/prepare` and surfaces the unsigned transactions so you can
  inspect the response shape before integrating signing.

## Redeeming cards (the burn flow)

CC's "burn" / redemption flow takes NFTs out of circulation and ships the
physical card to the user's mailing address. Partners drive this with a
**single composite endpoint** plus standard wallet signing.

### Two-call partner contract

```
[Partner frontend]
   │ POST /redeem/prepare
   │ Authorization: Bearer <partner identity token>
   │ X-CC-Wallet: <wallet returned by GET /users/info>
   │ {
   │   "nftAddresses": ["…"],          // canonical chain identifiers
   │   "shippingAddressId": "shippingAddr_…",
   │   "coin": "USDC",                  // optional, default USDC
   │   "deliveryCompany": "ups",        // optional
   │   "insurance": false               // optional, default false
   │ }
   ▼
[CC backend]
   │ verifies user owns each nftAddress
   │ creates an outboundShipment in `Created` status
   │ builds unsigned burn transactions (USDC payment + NFT burn, atomic)
   ▼
{
  "outboundShipmentId": "shipment_…",
  "transactions": ["<base64>", …],            // Solana
  "evmTransactions": [{"chainId":…,"txs":[…]}], // EVM (if applicable)
  "totalCost": "12.50",
  "submitUrl": "/blockchain/shipment_…/burn"
}
   │
   │ partner signs locally with the user's Privy wallet
   │ (Solana: PrivySolanaWallet.signTransaction; EVM: signTransaction)
   ▼
[Partner frontend]
   │ POST /blockchain/:outboundShipmentId/burn
   │ Authorization: Bearer <partner identity token>
   │ X-CC-Wallet: <same wallet used for preparation and signing>
   │ {
   │   "transactions": ["<signed base64>", …],
   │   "evmTransactions": [{ chainId, txs: [<signed>] }]
   │ }
   ▼
[CC backend]
   │ broadcasts on-chain
   │ webhooks settle, cards marked Burned
   │ ShipStation fulfillment proceeds — physical cards mailed to the
   │ shipping address from `/shipping-address`
```

### What's required of the user

- They must own the cards on-chain (in the wallet that's on their CC user
  row — same wallet you set up via the partner identity-token flow above).
- They must have a `ShippingAddress` row — create one with
  `POST /shipping-address/create` before calling `/redeem/prepare`.
- They must have enough `coin` (e.g. USDC) in their wallet to cover
  `totalCost` — the burn transactions transfer the shipping fee
  atomically with the NFT burn. **The user pays shipping**; CC does not
  subsidize.

### Notes

- The `outboundShipment` is created in the same `Created` status native CC
  checkouts use, so partner redemptions flow through identical webhooks,
  emails, and ShipStation fulfillment downstream. No partner-specific
  pipeline.
- If your call returns `evmTransactions` for chains the user hasn't
  configured a wallet on, you'll need their EVM wallet on the partner
  Privy app. CC reads `evmWallet` from the partner identity token's
  `linked_accounts`.
- Coinflow card payments are CC's web flow only; partners shouldn't call
  `/blockchain/:id/pay/card`. Stick to the `crypto` payment path described
  here.

## Onboarding with CollectorCrypt

Send CC the following:

1. Your Privy app ID (`NEXT_PUBLIC_PARTNER_PRIVY_APP_ID`)
2. The origins your users will hit CC from (e.g.
   `https://app.your-domain.com`) — used for CORS
3. A short name for the integration (shown in CC admin tooling)
4. If you want Connect with Collector Crypt (`/connect-cc`), request popup
   access and provide the hostnames for each environment.

An enabled Privy registration lets CC verify your identity tokens and accept
requests from the registered origins. The optional Solana wallet popup
defaults to off. CC turns it on for the selected SIWS partner record in each
environment. The setting covers all sign-in domains on that record. Turning
it off leaves ordinary partner login and wallet sign-in available.
