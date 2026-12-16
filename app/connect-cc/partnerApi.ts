import type { User } from '@privy-io/react-auth';

export function linkedCcWallet(user: User | null, address: string | null) {
  if (!address || !user) return null;
  const linked = user.linkedAccounts.some(
    a => a.type === 'wallet' && a.chainType === 'solana' && a.address === address,
  );
  return linked ? address : null;
}

// Privy can update the user and token at different times. This is a UI
// consistency check only. CC verifies the identity token and wallet proof.
export function currentIdentity(
  user: User | null,
  token: string | null | undefined,
) {
  if (!user || !token) return null;
  try {
    const [, payload] = token.split('.');
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(normalized)) as Record<string, unknown>;
    return claims.sub === user.id ? { token, claims } : null;
  } catch {
    return null;
  }
}

export type CallResult =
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

type ReadPath = '/users/info' | '/users/cards' | '/shipping-address';

// One result panel per partner user and wallet. A different button replaces
// the pending read. A duplicate click leaves the original request in flight.
export function createCcReader(
  apiUrl: string,
  selector: string,
  show: (result: CallResult) => void,
) {
  if (!selector) throw new Error('A linked CC wallet is required');
  let pending: { path: ReadPath; controller: AbortController } | null = null;

  function cancel() {
    pending?.controller.abort();
    pending = null;
  }

  async function load(path: ReadPath, token: string) {
    if (pending?.path === path) return;
    cancel();
    const controller = new AbortController();
    pending = { path, controller };
    const label = `GET ${path}`;
    show({ status: 'pending', label });
    try {
      const res = await fetch(`${apiUrl}${path}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'X-CC-Wallet': selector,
        },
        signal: controller.signal,
        cache: 'no-store',
      });
      const text = await res.text();
      if (controller.signal.aborted) return;
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
      show({ status: 'done', label, httpStatus: res.status, ok: res.ok, body });
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : String(err);
      show({ status: 'error', label, message });
    } finally {
      if (pending?.controller === controller) pending = null;
    }
  }

  return { load, cancel };
}
