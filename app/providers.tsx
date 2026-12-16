'use client';

import { PrivyProvider } from '@privy-io/react-auth';
import { toSolanaWalletConnectors } from '@privy-io/react-auth/solana';
import { createSolanaRpc, createSolanaRpcSubscriptions } from '@solana/kit';
import { ReactNode } from 'react';
import { CC_PRIVY_APP_ID, SOLANA_CHAIN, registerCcWallet } from './ccWallet';

const appId = process.env.NEXT_PUBLIC_PARTNER_PRIVY_APP_ID ?? '';

// CC's Solana global wallet joins Wallet Standard before Privy mounts, so the
// login modal lists it next to Phantom and /connect-cc can drive it directly.
registerCcWallet();

export function Providers({ children }: { children: ReactNode }) {
  if (!appId) {
    return (
      <div style={{ padding: 40, fontFamily: 'system-ui', color: '#f87171' }}>
        <h2>Missing NEXT_PUBLIC_PARTNER_PRIVY_APP_ID</h2>
        <p>Set it in .env.local or your Vercel env vars, then reload.</p>
      </div>
    );
  }

  return (
    <PrivyProvider
      appId={appId}
      config={{
        appearance: {
          accentColor: '#676FFF',
          theme: 'dark',
          walletChainType: 'ethereum-and-solana',
          walletList: [
            'detected_solana_wallets',
            'detected_ethereum_wallets',
            'wallet_connect',
          ],
        },
        // This app consumes Collector Crypt's global wallet. Do not create a
        // second partner-owned wallet when the cross-app account has no wallet
        // in its response; that address is unrelated to the user's CC wallet.
        embeddedWallets: {
          showWalletUIs: false,
          solana: {
            createOnLogin: 'off',
          },
        },
        externalWallets: {
          solana: {
            // SIWS messages name this cluster; a wallet on another one refuses them.
            chain: SOLANA_CHAIN,
            connectors: toSolanaWalletConnectors({ shouldAutoConnect: false }),
          },
        },
        loginMethodsAndOrder: {
          primary: [
            // Registers CC as an EVM cross-app provider; without it /connect-cc's
            // linkCrossAppAccount never opens CC's login.
            `privy:${CC_PRIVY_APP_ID}`,
            'email',
            'google',
            'detected_solana_wallets',
          ],
        },
        solana: {
          rpcs: {
            'solana:devnet': {
              rpc: createSolanaRpc('https://api.devnet.solana.com'),
              rpcSubscriptions: createSolanaRpcSubscriptions(
                'wss://api.devnet.solana.com',
              ),
            },
            'solana:mainnet': {
              rpc: createSolanaRpc('https://api.mainnet-beta.solana.com'),
              rpcSubscriptions: createSolanaRpcSubscriptions(
                'wss://api.mainnet-beta.solana.com',
              ),
            },
          },
        },
      }}
    >
      {children}
    </PrivyProvider>
  );
}
