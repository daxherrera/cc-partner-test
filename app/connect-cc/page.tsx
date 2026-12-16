'use client';

import type { PrivyCrossAppSolanaWallet } from '@privy-io/cross-app-connect/solana';
import {
  useCrossAppAccounts,
  useIdentityToken,
  useLinkWithSiws,
  useLoginWithSiws,
  usePrivy,
  useUnlinkWallet,
} from '@privy-io/react-auth';
import { useWallets } from '@privy-io/react-auth/solana';
import { blockhash } from '@solana/kit';
import {
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  CC_API_URL,
  CC_CONNECT_URL,
  CC_ENV_NAME,
  CC_ENV_PARAM,
  CC_PRIVY_APP_ID,
  CC_SITE_URL,
  CC_TRANSACT_URL,
  CC_WALLET_NAME,
  SOLANA_CHAIN,
  registerCcWallet,
} from '../ccWallet';
import {
  type CallResult,
  createCcReader,
  currentIdentity,
  linkedCcWallet,
} from './partnerApi';
import { withSignInContext } from './signInContext';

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
  return user?.linkedAccounts?.find(
    a => a.type === 'cross_app' && a.providerApp?.id === CC_PRIVY_APP_ID,
  ) as
    | CrossAppLinkedAccount
    | undefined;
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

type Busy =
  | 'connect'
  | 'disconnect'
  | 'logout'
  | 'unlink'
  | 'siws'
  | 'transaction'
  | 'evm-link'
  | 'evm-unlink'
  | null;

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
  const {
    ready, authenticated, isModalOpen, login, logout, linkEmail, user: privyUser,
  } = usePrivy();
  const user = authenticated ? privyUser : null;
  const { unlink } = useUnlinkWallet();
  const { linkCrossAppAccount, unlinkCrossAppAccount } = useCrossAppAccounts();
  const { generateSiwsMessage: generateLoginMessage, loginWithSiws } =
    useLoginWithSiws();
  const { generateSiwsMessage: generateLinkMessage, linkWithSiws } =
    useLinkWithSiws();
  const { identityToken } = useIdentityToken();
  const { wallets } = useWallets();
  const { address: ccAddress, wallet: ccWallet } = useCcWallet();

  const selector = linkedCcWallet(user, ccAddress);
  const identity = currentIdentity(user, identityToken);
  const [busy, setBusy] = useState<Busy>(null);
  const [flowError, setFlowError] = useState<string | null>(null);
  const [signResult, setSignResult] = useState<string | null>(null);

  // One request per popup. Privy's requester resolves every pending request
  // with the first reply, so block duplicate clicks even before React paints.
  const running = useRef(false);
  const idle = !busy && !isModalOpen;
  const generation = useRef(0);
  useLayoutEffect(() => {
    setSignResult(null);
    setFlowError(null);
    return () => {
      generation.current++;
    };
  }, [user?.id, ccAddress, selector]);

  async function run(
    step: Exclude<Busy, null>,
    action: (checkCurrent: () => void) => Promise<void>,
  ) {
    if (running.current || !idle) return;
    running.current = true;
    setBusy(step);
    setFlowError(null);
    const start = generation.current;
    const checkCurrent = () => {
      if (
        start !== generation.current ||
        ccWallet?.accounts[0]?.address !== ccAddress
      ) {
        throw new Error('The partner user or wallet changed. Start again.');
      }
    };
    try {
      await action(checkCurrent);
    } catch (err) {
      if (start === generation.current) setFlowError(errorText(err));
    } finally {
      running.current = false;
      setBusy(null);
    }
  }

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

  const canUnlink = user?.linkedAccounts.some(
    a =>
      a.type === 'email' ||
      a.type === 'google_oauth' ||
      (a.type === 'wallet' &&
        a.chainType === 'solana' &&
        a.address !== selector &&
        a.connectorType !== 'embedded' &&
        a.walletClientType !== 'privy' &&
        a.walletClientType !== 'privy-v2'),
  );

  const unlinkCc = () => {
    if (!selector || !canUnlink || !user) return;
    const confirmed = window.confirm(
      `Remove ${selector} as a login for ${partnerUserLabel(user)}?\n` +
        'This removes the Solana link on the partner account. Existing tokens may remain valid until expiry.',
    );
    if (!confirmed) return;
    void run('unlink', async checkCurrent => {
      checkCurrent();
      await unlink({ address: selector });
    });
  };

  // SIWS through CC's transact page: logs in, or links to the current partner
  // user, so the partner identity token carries the CC wallet with a proof.
  const signInWithCc = () =>
    run('siws', async checkCurrent => {
      const account = ccWallet?.accounts[0];
      if (!ccWallet || !account) throw new Error('Connect Collector Crypt first');
      if (authenticated && !user) throw new Error('Waiting for the partner account.');
      checkCurrent();
      const generate = authenticated ? generateLinkMessage : generateLoginMessage;
      const message = await generate({
        address: account.address,
        chain: SOLANA_CHAIN,
      });
      checkCurrent();
      const [signed] = await withSignInContext(
        CC_SITE_URL,
        message,
        user?.id,
        () => ccWallet.features['solana:signMessage'].signMessage({
          account,
          message: new TextEncoder().encode(message),
        }),
      );
      checkCurrent();
      const signature = bytesToBase64(signed.signature);
      if (authenticated) await linkWithSiws({ message, signature });
      else await loginWithSiws({ message, signature });
    });

  const signTestTransaction = () =>
    run('transaction', async checkCurrent => {
      checkCurrent();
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
      const expected = tx.message.serialize();
      const [signed] = await ccWallet.features[
        'solana:signTransaction'
      ].signTransaction({
        account,
        chain: SOLANA_CHAIN,
        transaction: tx.serialize(),
      });
      const returned = VersionedTransaction.deserialize(signed.signedTransaction);
      const actual = returned.message.serialize();
      if (
        actual.length !== expected.length ||
        !expected.every((byte, index) => byte === actual[index])
      ) {
        throw new Error('The returned message does not match the requested memo.');
      }
      const valid = await verifyEd25519(
        account.publicKey as Uint8Array,
        returned.signatures[0],
        expected,
      );
      checkCurrent();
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

  const crossApp = findCrossApp(user);
  const changingAccount = busy === 'disconnect' || busy === 'logout' || busy === 'unlink';

  if (!ready) return <Shell>Booting Privy…</Shell>;

  return (
    <Shell>
      <h1 style={{ marginTop: 0 }}>CC Partner Test — Connect Collector Crypt</h1>
      <p style={{ color: '#9ca3af' }}>
        Sign in with a user&apos;s <strong>Collector Crypt Solana wallet</strong>{' '}
        through Privy global wallets. Collector Crypt hosts the approval pages;
        each connection and signature needs approval. Collector Crypt may
        decline unsupported signing requests.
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
              onClick={() => run('logout', () => logout())}
              disabled={!idle}
            >
              Log out
            </Button>
          ) : undefined
        }
      >
        <Row
          label='Partner user'
          value={partnerUserLabel(user)}
        />
        <Row
          label='CC wallet linked'
          value={linkStatus(ccAddress, !!selector)}
        />
        <p style={{ color: '#cbd5e1', marginTop: 10 }}>
          Signing in or linking adds this Solana wallet to the partner account.
          The partner can use the verified address to access CC data, including
          shipping addresses, without another wallet signature. Disconnecting
          closes the wallet connection. Logging out ends this partner session.
          Both leave the account link in place.
        </p>
        <p style={{ color: '#cbd5e1' }}>
          In Collector Crypt, open <strong>Settings → Wallet → Partner access</strong>{' '}
          to block this partner’s Privy API requests. This control is separate
          from disconnecting or unlinking. It does not stop native SIWS sessions
          or cancel transactions you already signed.
        </p>
        {selector && (
          <>
            <Button variant='secondary' onClick={unlinkCc} disabled={!idle || !canUnlink}>
              {busy === 'unlink' ? 'Unlinking…' : 'Unlink Solana wallet from partner'}
            </Button>
            {!canUnlink && (
              <p>
                Keep another way to sign in before unlinking.{' '}
                <Button variant='secondary' onClick={() => linkEmail()} disabled={!idle}>
                  Link partner email
                </Button>
              </p>
            )}
            <p style={{ color: '#9ca3af' }}>
              Unlinking removes this login from your partner account. Previously
              issued tokens may still work until they expire. Disconnect separately
              to close the wallet connection.
            </p>
          </>
        )}
        {!selector && (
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
        {!ccAddress && !selector && (
          <div style={{ color: '#6b7280', fontSize: 13, marginTop: 8 }}>
            Connect the Collector Crypt wallet to check or remove its partner link.
          </div>
        )}
      </Section>

      <Section title='3. Sign an unsent test memo'>
        <p style={{ color: '#9ca3af', marginTop: 0 }}>
          The CC Solana popup supports address sharing, sign-in or linking,
          and signing this fixed test memo. Redemption requires a separate
          supported wallet.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          <Button onClick={signTestTransaction} disabled={!ccAddress || !idle}>
            {busy === 'transaction'
              ? 'Waiting…'
              : 'Sign test memo (never sent)'}
          </Button>
        </div>
        {signResult && <pre style={{ ...preStyle, marginTop: 12 }}>{signResult}</pre>}
      </Section>

      {flowError && (
        <div style={{ color: '#f87171', marginBottom: 16 }}>{flowError}</div>
      )}

      {user && selector && identity && !changingAccount ? (
        <CcApiPanel
          key={`${user.id}:${selector}`}
          selector={selector}
          token={identity.token}
        />
      ) : (
        <Section title='4. Call Collector Crypt API'>
          {selector
            ? 'Waiting for the current partner session.'
            : 'Connect and sign in or link the same CC wallet to make API calls.'}
        </Section>
      )}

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
          {identity ? safeStringify(identity.claims) : '(no current identity token)'}
        </Dump>
      </Section>
    </Shell>
  );
}

// Remount on every user, wallet or link change so old data cannot follow
// a different account, even if a response finishes after disconnect.
function CcApiPanel({ selector, token }: { selector: string; token: string }) {
  const [result, setResult] = useState<CallResult>({ status: 'idle' });
  const [reader] = useState(() => createCcReader(CC_API_URL, selector, setResult));
  useLayoutEffect(() => reader.cancel, [reader]);
  return (
    <>
      <Section title='4. Call Collector Crypt API'>
        <Row label='X-CC-Wallet' value={selector} />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          <Button onClick={() => reader.load('/users/info', token)}>My profile</Button>
          <Button onClick={() => reader.load('/users/cards', token)}>My cards</Button>
          <Button onClick={() => reader.load('/shipping-address', token)}>
            My shipping addresses
          </Button>
        </div>
      </Section>
      <Section title='5. Result'>
        <ResultView result={result} />
      </Section>
    </>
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
