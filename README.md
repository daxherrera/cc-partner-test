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
  CC wallet with proof of ownership. The page sends that wallet as
  `X-CC-Wallet` on every CC call, so `GET /users/info` returns the CC wallet's
  account; without the header CC acts as the first wallet the token proves.
  Privy hosts cross-app pages only for EVM, so CC hosts the Solana pages and
  the wallet points at them with `overrideConnectUrl` / `overrideTransactUrl`;
  no Privy dashboard setting is needed. CC's pages serve only sites CC has
  listed: the page's host (https, no port) must be on your PartnerApp's SIWS
  domain list, otherwise the popup answers that the site is not a Collector
  Crypt partner. Config: `NEXT_PUBLIC_CC_API_URL`
  picks the CC environment and its cluster (CC production when unset; an API
  other than CC dev or production goes by `NEXT_PUBLIC_SOLANA_NETWORK`).
  `NEXT_PUBLIC_CC_PRIVY_APP_ID` and `NEXT_PUBLIC_CC_SITE_URL` override that
  environment's app id and site, for a local CC site. Open `/connect-cc?cc=dev` or
  `/connect-cc?cc=prod` to use a whole CC environment (app id, site, API and
  cluster) instead of the env config. The page keeps Privy's hosted
  EVM cross-app link as a separate section; it shares only CC's EVM wallet
  and does not authenticate against the CC API.

## Auth flow at a glance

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

Open `http://localhost:3000` (or your tunnel URL).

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
- `NEXT_PUBLIC_CC_API_URL` — CC backend URL:
  `https://dev-api.collectorcrypt.com` for integration testing, or
  `https://api.collectorcrypt.com` when you're live. It also picks the CC
  environment, whose cluster Privy signing uses on `/` and `/connect-cc`
  (see above). Set it: when unset, `/` and `/siws` call dev-api while
  `/connect-cc` and Privy signing use CC production (mainnet).
- `NEXT_PUBLIC_SOLANA_NETWORK` — `mainnet` or `devnet` (default). Sets the
  Helius cluster (NFT list, USDC balance) for `/` and `/siws`, and picks the
  CC environment when `NEXT_PUBLIC_CC_API_URL` is neither CC dev nor
  production.
- `NEXT_PUBLIC_CC_PRIVY_APP_ID`, `NEXT_PUBLIC_CC_SITE_URL` — optional
  overrides of the CC wallet's app id and site, for a local CC site. They
  apply on every page, because the wallet is registered for all pages;
  `?cc=` ignores them.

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
4. For Connect with Collector Crypt (`/connect-cc`): every hostname your app
   runs on, staging hosts included (e.g. `app.your-domain.com`). CC adds them
   to your PartnerApp's SIWS domain list; CC's wallet popup refuses any other
   site, `localhost` included.

CC creates a `PartnerApp` row from that. As soon as it's `enabled: true`,
your identity tokens verify and your origins pass CORS — no CC code deploy
required.
