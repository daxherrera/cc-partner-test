import {
  type PrivyCrossAppSolanaWallet,
  registerPrivyCrossAppWallet,
} from '@privy-io/cross-app-connect/solana';
import { WALLET_CC as CC } from './ccEnvironment';
export { CC_ENV_NAME, CC_ENV_PARAM } from './ccEnvironment';

export const CC_PRIVY_APP_ID = CC.appId;
export const CC_API_URL = CC.apiUrl;
export const CC_SITE_URL = CC.siteUrl;
export const SOLANA_CHAIN = `solana:${CC.network}` as const;
// Privy hosts only EVM cross-app pages, so CC serves the Solana ones on its own site.
export const CC_CONNECT_URL = `${CC_SITE_URL}/cross-app/connect`;
export const CC_TRANSACT_URL = `${CC_SITE_URL}/cross-app/transact`;

export const CC_WALLET_NAME = 'Collector Crypt (Solana)';

const CC_ICON =
  'data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSI0NyAxMTQgMTY1IDE2NSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIiBmaWxsPSJub25lIj4KPHBhdGggZD0iTTEzMS40MzYgMjc2TDczIDI0Mi4yNTlWMjEzLjY5NU0xMzEuNDM2IDI3NkwxODYuMTA0IDI0NC40MzdWMjE1Ljg3TTEzMS40MzYgMjc2VjI0Ny40MzNNMTg2LjEwNCAxNDguMzk0TDEzMS43MjcgMTE3TDczIDE1MC45MDZWMjEzLjY5NU0xODYuMTA0IDE0OC4zOTRWMTc0LjgzNUwxNTAuNTY2IDE5NS4zNTNNMTg2LjEwNCAxNDguMzk0TDEyNy42NjggMTgyLjEzMk03MyAyMTMuNjk1TDEzMS40MzYgMjQ3LjQzM003MyAyMTMuNjk1TDEyNy42NjggMTgyLjEzMk0xMzEuNDM2IDI0Ny40MzNMMTg2LjEwNCAyMTUuODdNMTg2LjEwNCAyMTUuODdMMTUwLjU2NiAxOTUuMzUzTTEyNy42NjggMTgyLjEzMkwxNTAuNTY2IDE5NS4zNTMiIHN0cm9rZT0idXJsKCNnKSIgc3Ryb2tlLXdpZHRoPSI4Ii8+CjxkZWZzPgo8bGluZWFyR3JhZGllbnQgaWQ9ImciIHgxPSIxOTAuNDU0IiB5MT0iMjExLjgxMSIgeDI9IjczLjA4MzciIHkyPSIyMTEuODExIiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+CjxzdG9wIHN0b3AtY29sb3I9IiNFMzAwMDAiLz4KPHN0b3Agb2Zmc2V0PSIwLjE2MzQ2MiIgc3RvcC1jb2xvcj0iI0UzNTIwMCIvPgo8c3RvcCBvZmZzZXQ9IjAuMzEyNSIgc3RvcC1jb2xvcj0iI0YxQ0Y3QyIvPgo8c3RvcCBvZmZzZXQ9IjAuNyIgc3RvcC1jb2xvcj0iIzlEQ0ZGRiIvPgo8c3RvcCBvZmZzZXQ9IjAuODUiIHN0b3AtY29sb3I9IiMwNDgzRkYiLz4KPHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMDA0NDg2Ii8+CjwvbGluZWFyR3JhZGllbnQ+CjwvZGVmcz4KPC9zdmc+Cg==' as const;

let ccWallet: PrivyCrossAppSolanaWallet | null = null;

// Registers CC's wallet with Wallet Standard once; Privy's Solana connectors then list it.
export function registerCcWallet(): PrivyCrossAppSolanaWallet | null {
  if (typeof window === 'undefined') return null;
  ccWallet ??= registerPrivyCrossAppWallet({
    chain: SOLANA_CHAIN,
    icon: CC_ICON,
    name: CC_WALLET_NAME,
    overrideConnectUrl: CC_CONNECT_URL,
    overrideTransactUrl: CC_TRANSACT_URL,
    providerAppId: CC_PRIVY_APP_ID,
  }).wallet;
  return ccWallet;
}
