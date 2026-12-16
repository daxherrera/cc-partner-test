// The login and link messages have the same format. Supply the CC popup
// with a display hint while the matching SIWS request is in progress.
// The partner-provided hint never changes the signed message or grants access.
export async function withSignInContext<T>(
  siteUrl: string,
  message: string,
  partnerUserId: string | undefined,
  sign: () => Promise<T>,
): Promise<T> {
  const origin = new URL(siteUrl).origin;
  function onMessage(event: MessageEvent) {
    if (event.origin !== origin || !event.source) return;
    const request = event.data;
    if (
      request?.type !== 'cc:sign-in-context' ||
      typeof request.requestId !== 'string' ||
      request.message !== message
    ) return;
    const context = partnerUserId
      ? { action: 'link', account: partnerUserId }
      : { action: 'login' };
    (event.source as Window).postMessage(
      {
        type: 'cc:sign-in-context-result',
        requestId: request.requestId,
        ...context,
      },
      origin,
    );
  }
  window.addEventListener('message', onMessage);
  try {
    return await sign();
  } finally {
    window.removeEventListener('message', onMessage);
  }
}
