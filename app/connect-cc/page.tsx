'use client';

import type { PrivyCrossAppSolanaWallet } from '@privy-io/cross-app-connect/solana';
import {
  useCrossAppAccounts,
  useIdentityToken,
  useLinkWithSiws,
  useLoginWithSiws,
  usePrivy,
} from '@privy-io/react-auth';
import { useWallets } from '@privy-io/react-auth/solana';
import { blockhash } from '@solana/kit';
import {
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import bs58 from 'bs58';
import { useCallback, useEffect, useState } from 'react';
import {
  CC_API_URL,
  CC_CONNECT_URL,
  CC_ENV_NAME,
  CC_ENV_PARAM,
  CC_PRIVY_APP_ID,
  CC_TRANSACT_URL,
  CC_WALLET_NAME,
  SOLANA_CHAIN,
  registerCcWallet,
} from '../ccWallet';

const MEMO_PROGRAM = new PublicKey(
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
);
// The test transaction is signed, never sent, so it needs no live blockhash.
const UNSENT_BLOCKHASH = blockhash('11111111111111111111111111111111');

// The EVM cross-app linked account Privy attaches after linkCrossAppAccount.
type CrossAppLinkedAccount = {
  type: 'cross_app';
  subject: string;
  providerApp: { id: string; name?: string; logoUrl?: string };
  embeddedWallets: { address: string }[];
  smartWallets: { address: string }[];
};

type AnyUser = ReturnType<typeof usePrivy>['user'];

function findCrossApp(user: AnyUser): CrossAppLinkedAccount | undefined {
  return user?.linkedAccounts?.find(a => a.type === 'cross_app') as
    | CrossAppLinkedAccount
    | undefined;
}

// The partner user's own proof of the CC wallet: a SIWS-linked wallet account.
function linkedCcWallet(user: AnyUser, address: string | null) {
  if (!address) return undefined;
  return user?.linkedAccounts?.find(
    a => a.type === 'wallet' && a.address === address,
  );
}

function partnerUserLabel(user: AnyUser): string {
  if (!user) return 'signed out';
  const email = user.email?.address;
  return email ? `${email} (${user.id})` : user.id;
}

function linkStatus(address: string | null, linked: boolean): string {
  if (!address) return 'unknown until the CC wallet is connected';
  return linked ? 'yes (SIWS proof on this partner user)' : 'no';
}

type CallResult =
  | { status: 'idle' }
  | { status: 'pending'; label: string }
  | {
      status: 'done';
      label: string;
      httpStatus: number;
      ok: boolean;
      body: unknown;
    }
  | { status: 'error'; label: string; message: string };

type Busy =
  | 'connect'
  | 'disconnect'
  | 'siws'
  | 'message'
  | 'transaction'
  | 'evm-link'
  | 'evm-unlink'
  | null;

function decodeJwtClaims(token: string): Record<string, unknown> | null {
  try {
    const [, payload] = token.split('.');
    if (!payload) return null;
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
}

async function parseBody(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function verifyEd25519(
  publicKey: Uint8Array,
  signature: Uint8Array,
  data: Uint8Array,
): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    'raw',
    new Uint8Array(publicKey),
    { name: 'Ed25519' },
    false,
    ['verify'],
  );
  return crypto.subtle.verify(
    { name: 'Ed25519' },
    key,
    new Uint8Array(signature),
    new Uint8Array(data),
  );
}

// JSON.stringify that survives circular refs, BigInt, and functions so we can
// dump live Privy objects (wallet instances carry methods + back-refs).
function safeStringify(value: unknown): string {
  const seen = new WeakSet();
  return JSON.stringify(
    value,
    (_k, v) => {
      if (typeof v === 'bigint') return `${v.toString()}n`;
      if (typeof v === 'function') return `[fn ${v.name || 'anon'}]`;
      if (v instanceof Uint8Array) return `[${v.length} bytes]`;
      if (typeof v === 'object' && v !== null) {
        if (seen.has(v)) return '[circular]';
        seen.add(v);
      }
      return v;
    },
    2,
  );
}

// A ConnectedStandardSolanaWallet keeps its data behind getters, so probe the
// fields we care about explicitly.
function walletSnapshot(w: unknown): Record<string, unknown> {
  const o = w as Record<string, unknown> & {
    standardWallet?: { name?: string };
  };
  return {
    address: o.address,
    standardWalletName: o.standardWallet?.name,
  };
}

// Mirrors the CC wallet's Wallet Standard account, kept in step with its
// change events (connect, disconnect, a connection CC cleared).
function useCcWallet() {
  const [wallet, setWallet] = useState<PrivyCrossAppSolanaWallet | null>(null);
  const [address, setAddress] = useState<string | null>(null);

  useEffect(() => {
    const registered = registerCcWallet();
    if (!registered) return;
    setWallet(registered);
    setAddress(registered.accounts[0]?.address ?? null);
    return registered.features['standard:events'].on('change', props => {
      if (props.accounts) setAddress(props.accounts[0]?.address ?? null);
    });
  }, []);

  return { address, wallet };
}

export default function ConnectCcPage() {
  const { ready, authenticated, user, login, logout } = usePrivy();
  const { linkCrossAppAccount, unlinkCrossAppAccount } = useCrossAppAccounts();
  const { generateSiwsMessage: generateLoginMessage, loginWithSiws } =
    useLoginWithSiws();
  const { generateSiwsMessage: generateLinkMessage, linkWithSiws } =
    useLinkWithSiws();
  const { identityToken } = useIdentityToken();
  const { wallets } = useWallets();
  const { address: ccAddress, wallet: ccWallet } = useCcWallet();

  const [busy, setBusy] = useState<Busy>(null);
  // One popup at a time: the requester resolves every pending request with the first reply.
  const idle = busy === null;
  const [flowError, setFlowError] = useState<string | null>(null);
  const [signResult, setSignResult] = useState<string | null>(null);
  const [result, setResult] = useState<CallResult>({ status: 'idle' });

  const run = useCallback(
    async (step: Exclude<Busy, null>, action: () => Promise<void>) => {
      setBusy(step);
      setFlowError(null);
      try {
        await action();
      } catch (err) {
        console.error(`[connect-cc] ${step} failed:`, err);
        setFlowError(errorText(err));
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  // Opens CC's connect page in a popup; CC approves and lends its address.
  const connectCc = () =>
    run('connect', async () => {
      if (!ccWallet) throw new Error('CC wallet is not registered yet');
      await ccWallet.features['standard:connect'].connect();
    });

  const disconnectCc = () =>
    run('disconnect', async () => {
      await ccWallet?.features['standard:disconnect'].disconnect();
      setSignResult(null);
    });

  // SIWS through CC's transact page: logs in, or links to the current partner
  // user, so the partner identity token carries the CC wallet with a proof.
  const signInWithCc = () =>
    run('siws', async () => {
      const account = ccWallet?.accounts[0];
      if (!ccWallet || !account) throw new Error('Connect Collector Crypt first');
      const generate = authenticated ? generateLinkMessage : generateLoginMessage;
      const message = await generate({
        address: account.address,
        chain: SOLANA_CHAIN,
      });
      const [signed] = await ccWallet.features['solana:signMessage'].signMessage({
        account,
        message: new TextEncoder().encode(message),
      });
      const signature = bytesToBase64(signed.signature);
      if (authenticated) await linkWithSiws({ message, signature });
      else await loginWithSiws({ message, signature });
    });

  const signTestMessage = () =>
    run('message', async () => {
      const account = ccWallet?.accounts[0];
      if (!ccWallet || !account) throw new Error('Connect Collector Crypt first');
      const text = `Collector Crypt partner test\n${new Date().toISOString()}`;
      const bytes = new TextEncoder().encode(text);
      const [signed] = await ccWallet.features['solana:signMessage'].signMessage({
        account,
        message: bytes,
      });
      const valid = await verifyEd25519(
        account.publicKey as Uint8Array,
        signed.signature,
        bytes,
      );
      setSignResult(
        `Message:\n${text}\n\nSignature (base58): ${bs58.encode(signed.signature)}\nVerifies against ${account.address}: ${valid}`,
      );
    });

  const signTestTransaction = () =>
    run('transaction', async () => {
      const account = ccWallet?.accounts[0];
      if (!ccWallet || !account) throw new Error('Connect Collector Crypt first');
      const payer = new PublicKey(account.address);
      const tx = new VersionedTransaction(
        new TransactionMessage({
          instructions: [
            new TransactionInstruction({
              data: new TextEncoder().encode('cc partner test'),
              keys: [{ isSigner: true, isWritable: false, pubkey: payer }],
              programId: MEMO_PROGRAM,
            }),
          ],
          payerKey: payer,
          recentBlockhash: UNSENT_BLOCKHASH,
        }).compileToV0Message(),
      );
      const [signed] = await ccWallet.features[
        'solana:signTransaction'
      ].signTransaction({
        account,
        chain: SOLANA_CHAIN,
        transaction: tx.serialize(),
      });
      const returned = VersionedTransaction.deserialize(signed.signedTransaction);
      const valid = await verifyEd25519(
        account.publicKey as Uint8Array,
        returned.signatures[0],
        returned.message.serialize(),
      );
      setSignResult(
        `Signed memo transaction (not sent), base64:\n${bytesToBase64(signed.signedTransaction)}\n\nFee-payer signature verifies against ${account.address}: ${valid}`,
      );
    });

  const linkEvm = () =>
    run('evm-link', async () => {
      await linkCrossAppAccount({ appId: CC_PRIVY_APP_ID });
    });

  const unlinkEvm = () =>
    run('evm-unlink', async () => {
      const subject = findCrossApp(user)?.subject;
      if (subject) await unlinkCrossAppAccount({ subject });
    });

  const ccLinked = linkedCcWallet(user, ccAddress);
  // Without the selector CC acts as the token's first proved wallet, not this one.
  const selector = ccLinked && ccAddress ? ccAddress : null;

  const callCC = useCallback(
    async (label: string, path: string, init?: RequestInit) => {
      setResult({ status: 'pending', label });
      try {
        if (!identityToken)
          throw new Error('No Privy identity token yet — sign in first');
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          ...((init?.headers as Record<string, string> | undefined) ?? {}),
          Authorization: `Bearer ${identityToken}`,
        };
        if (selector) headers['X-CC-Wallet'] = selector;
        const res = await fetch(`${CC_API_URL}${path}`, { ...init, headers });
        const body = await parseBody(res);
        setResult({
          status: 'done',
          label,
          httpStatus: res.status,
          ok: res.ok,
          body,
        });
      } catch (err) {
        setResult({ status: 'error', label, message: errorText(err) });
      }
    },
    [identityToken, selector],
  );

  const crossApp = findCrossApp(user);
  const decodedIdentity = identityToken ? decodeJwtClaims(identityToken) : null;

  if (!ready) return <Shell>Booting Privy…</Shell>;

  return (
    <Shell>
      <h1 style={{ marginTop: 0 }}>CC Partner Test — Connect Collector Crypt</h1>
      <p style={{ color: '#9ca3af' }}>
        Sign in with a user&apos;s <strong>Collector Crypt Solana wallet</strong>{' '}
        through Privy global wallets. Collector Crypt hosts the approval pages;
        each connection and each signature opens a Collector Crypt popup that
        the user approves.
      </p>
      <p style={{ color: '#9ca3af' }}>
        <a href='/' style={{ color: '#a5f3fc' }}>
          ← Track A (partner Privy identity tokens)
        </a>{' '}
        ·{' '}
        <a href='/siws' style={{ color: '#a5f3fc' }}>
          Track B (native SIWS)
        </a>
      </p>

      <Section title='Configuration'>
        <Row
          label='CC environment'
          value={
            CC_ENV_NAME
              ? `${CC_ENV_NAME} (?${CC_ENV_PARAM}=${CC_ENV_NAME})`
              : 'env config (NEXT_PUBLIC_*)'
          }
        />
        <Row label='CC Privy app' value={CC_PRIVY_APP_ID} />
        <Row label='Connect page' value={CC_CONNECT_URL} />
        <Row label='Transact page' value={CC_TRANSACT_URL} />
        <Row label='Solana chain' value={SOLANA_CHAIN} />
        <Row label='CC API' value={CC_API_URL} />
        <div style={{ color: '#9ca3af', fontSize: 13, marginTop: 8 }}>
          Switch:{' '}
          <a href={`?${CC_ENV_PARAM}=dev`} style={{ color: '#a5f3fc' }}>
            CC dev
          </a>{' '}
          ·{' '}
          <a href={`?${CC_ENV_PARAM}=prod`} style={{ color: '#a5f3fc' }}>
            CC prod
          </a>{' '}
          ·{' '}
          <a href='/connect-cc' style={{ color: '#a5f3fc' }}>
            env config
          </a>
        </div>
      </Section>

      <Section
        title='1. Connect the Collector Crypt wallet'
        right={
          ccAddress ? (
            <Button variant='secondary' onClick={disconnectCc} disabled={!idle}>
              {busy === 'disconnect' ? 'Disconnecting…' : 'Disconnect'}
            </Button>
          ) : undefined
        }
      >
        {ccAddress ? (
          <Row label='CC wallet' value={ccAddress} />
        ) : (
          <>
            <p style={{ color: '#9ca3af', marginTop: 0 }}>
              Opens Collector Crypt in a popup. The user logs in there and
              approves sharing their wallet address with this site.
            </p>
            <Button onClick={connectCc} disabled={!idle}>
              {busy === 'connect'
                ? 'Waiting for Collector Crypt…'
                : `Connect ${CC_WALLET_NAME}`}
            </Button>
          </>
        )}
      </Section>

      <Section
        title='2. Partner session'
        right={
          authenticated ? (
            <Button
              variant='secondary'
              onClick={() => logout()}
              disabled={!idle}
            >
              Log out
            </Button>
          ) : undefined
        }
      >
        <Row
          label='Partner user'
          value={partnerUserLabel(authenticated ? user : null)}
        />
        <Row
          label='CC wallet linked'
          value={linkStatus(ccAddress, !!ccLinked)}
        />
        {!ccLinked && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 8 }}>
            <Button onClick={signInWithCc} disabled={!ccAddress || !idle}>
              {busy === 'siws' && 'Waiting for signature…'}
              {busy !== 'siws' &&
                (authenticated
                  ? 'Link CC wallet to this partner user'
                  : 'Sign in with the CC wallet')}
            </Button>
            {!authenticated && (
              <Button variant='secondary' onClick={login} disabled={!idle}>
                Sign in to the partner app (email / Google)
              </Button>
            )}
          </div>
        )}
        {!ccAddress && !ccLinked && (
          <div style={{ color: '#6b7280', fontSize: 13, marginTop: 8 }}>
            Connect the Collector Crypt wallet first.
          </div>
        )}
      </Section>

      <Section title='3. Sign with the CC wallet'>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          <Button onClick={signTestMessage} disabled={!ccAddress || !idle}>
            {busy === 'message' ? 'Waiting…' : 'Sign a test message'}
          </Button>
          <Button onClick={signTestTransaction} disabled={!ccAddress || !idle}>
            {busy === 'transaction'
              ? 'Waiting…'
              : 'Sign a test transaction (not sent)'}
          </Button>
        </div>
        {signResult && <pre style={{ ...preStyle, marginTop: 12 }}>{signResult}</pre>}
      </Section>

      {flowError && (
        <div style={{ color: '#f87171', marginBottom: 16 }}>{flowError}</div>
      )}

      <Section title='4. Call Collector Crypt API'>
        {!identityToken && (
          <div style={{ color: '#6b7280' }}>Sign in first.</div>
        )}
        {identityToken && (
          <>
            <Row
              label='X-CC-Wallet'
              value={
                selector ??
                'not sent: CC acts as the first wallet this token proves'
              }
            />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              <Button onClick={() => callCC('GET /users/info', '/users/info')}>
                My profile
              </Button>
              <Button
                onClick={() => callCC('GET /users/cards', '/users/cards')}
              >
                My cards
              </Button>
              <Button
                onClick={() =>
                  callCC('GET /shipping-address', '/shipping-address')
                }
              >
                My shipping addresses
              </Button>
            </div>
          </>
        )}
      </Section>

      <Section title='5. Result'>
        <ResultView result={result} />
      </Section>

      <Section
        title='6. EVM global wallet (Privy-hosted pages)'
        right={
          crossApp ? (
            <Button variant='secondary' onClick={unlinkEvm} disabled={!idle}>
              {busy === 'evm-unlink' ? 'Unlinking…' : 'Unlink'}
            </Button>
          ) : undefined
        }
      >
        <p style={{ color: '#9ca3af', marginTop: 0 }}>
          Privy&apos;s hosted cross-app link. It shares CC&apos;s EVM wallet only,
          and the CC backend never takes a wallet from a <code>cross_app</code>{' '}
          account, so it does not authenticate a partner user.
        </p>
        {!crossApp && (
          <Button
            variant='secondary'
            onClick={linkEvm}
            disabled={!authenticated || !idle}
          >
            {busy === 'evm-link' ? 'Opening Collector Crypt…' : 'Link CC (EVM)'}
          </Button>
        )}
        {crossApp && (
          <Row
            label='embeddedWallets[]'
            value={
              (crossApp.embeddedWallets ?? []).map(w => w.address).join(', ') ||
              '(empty)'
            }
          />
        )}
      </Section>

      <Section title='7. Raw debug dump'>
        <Dump label={`user.linkedAccounts (${user?.linkedAccounts?.length ?? 0})`}>
          {safeStringify(user?.linkedAccounts ?? [])}
        </Dump>
        <Dump label={`useWallets() — Solana (${wallets.length})`}>
          {safeStringify(wallets.map(walletSnapshot))}
        </Dump>
        <Dump label='CC wallet accounts (Wallet Standard)'>
          {safeStringify(
            (ccWallet?.accounts ?? []).map((a) => ({
              address: a.address,
              chains: a.chains,
              features: a.features,
              publicKeyBytes: a.publicKey.length,
            })),
          )}
        </Dump>
        <Dump label='decoded identity token claims'>
          {decodedIdentity ? safeStringify(decodedIdentity) : '(no identity token)'}
        </Dump>
      </Section>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ margin: '0 auto', maxWidth: 820, padding: '40px 24px' }}>
      {children}
    </div>
  );
}

function Section({
  title,
  right,
  children,
}: {
  title: string;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{
        background: '#14141a',
        border: '1px solid #27272e',
        borderRadius: 8,
        marginBottom: 16,
        padding: 16,
      }}
    >
      <div
        style={{
          alignItems: 'center',
          display: 'flex',
          justifyContent: 'space-between',
          marginBottom: 8,
        }}
      >
        <div
          style={{
            color: '#a5f3fc',
            fontSize: 12,
            letterSpacing: 1,
            textTransform: 'uppercase',
          }}
        >
          {title}
        </div>
        {right}
      </div>
      {children}
    </div>
  );
}

function Dump({ label, children }: { label: string; children: string }) {
  return (
    <details style={{ marginBottom: 10 }}>
      <summary style={{ color: '#9ca3af', cursor: 'pointer', fontSize: 13 }}>
        {label}
      </summary>
      <pre style={preStyle}>{children}</pre>
    </details>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', fontSize: 14, padding: '4px 0' }}>
      <div style={{ color: '#9ca3af', minWidth: 200 }}>{label}</div>
      <div
        style={{
          color: '#e5e7eb',
          fontFamily: 'ui-monospace, monospace',
          wordBreak: 'break-all',
        }}
      >
        {value}
      </div>
    </div>
  );
}

function Button({
  onClick,
  children,
  variant = 'primary',
  disabled = false,
}: {
  onClick: () => void;
  children: React.ReactNode;
  variant?: 'primary' | 'secondary';
  disabled?: boolean;
}) {
  const primary = variant === 'primary';
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        background: primary ? '#676FFF' : '#27272e',
        border: 'none',
        borderRadius: 6,
        color: 'white',
        cursor: disabled ? 'not-allowed' : 'pointer',
        fontSize: 14,
        fontWeight: 600,
        opacity: disabled ? 0.5 : 1,
        padding: '10px 16px',
      }}
    >
      {children}
    </button>
  );
}

function ResultView({ result }: { result: CallResult }) {
  if (result.status === 'idle')
    return <div style={{ color: '#6b7280' }}>No call yet.</div>;

  if (result.status === 'pending')
    return <div style={{ color: '#a5f3fc' }}>{result.label}… pending</div>;

  if (result.status === 'error')
    return (
      <div>
        <div style={{ color: '#f87171', marginBottom: 8 }}>
          {result.label} — error
        </div>
        <pre style={preStyle}>{result.message}</pre>
      </div>
    );

  return (
    <div>
      <div style={{ color: result.ok ? '#4ade80' : '#f87171', marginBottom: 8 }}>
        {result.label} — {result.httpStatus} {result.ok ? 'OK' : 'FAIL'}
      </div>
      <pre style={preStyle}>
        {typeof result.body === 'string'
          ? result.body
          : safeStringify(result.body)}
      </pre>
    </div>
  );
}

const preStyle: React.CSSProperties = {
  background: '#0b0b0f',
  border: '1px solid #27272e',
  borderRadius: 6,
  color: '#e5e7eb',
  fontSize: 13,
  margin: 0,
  maxHeight: 320,
  overflow: 'auto',
  padding: 12,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-all',
};
