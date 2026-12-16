type CcEnvironment = {
  apiUrl: string;
  appId: string;
  network: 'devnet' | 'mainnet';
  usdcMint: string;
  siteUrl: string;
};

// Coherent CC environments: each CC site signs only on its own cluster.
const CC_ENVIRONMENTS = {
  dev: {
    apiUrl: 'https://dev-api.collectorcrypt.com',
    appId: 'cmcwv1wi201tnjm0mmexyzxyi',
    network: 'devnet',
    usdcMint: 'Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtKJr',
    siteUrl: 'https://dev.collectorcrypt.com',
  },
  prod: {
    apiUrl: 'https://api.collectorcrypt.com',
    appId: 'cmdgt21w400lgky0mkn069jui',
    network: 'mainnet',
    usdcMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    siteUrl: 'https://collectorcrypt.com',
  },
} as const satisfies Record<string, CcEnvironment>;

export type CcEnvironmentName = keyof typeof CC_ENVIRONMENTS;

// Canonicalize default ports and host case, keeping local base paths intact.
function normalizeUrl(value: string) {
  return (URL.canParse(value) ? new URL(value).href : value).replace(/\/+$/, '');
}

export const CC_ENV_PARAM = 'cc';

// Only /connect-cc has an environment switch. The redemption pages use
// the configured environment shared with the server-side Helius route.
export function walletPreset(location?: Pick<Location, 'pathname' | 'search'>) {
  if (location?.pathname.replace(/\/$/, '') !== '/connect-cc') return null;
  const pick = new URLSearchParams(location.search).get(CC_ENV_PARAM);
  return pick === 'dev' || pick === 'prod' ? pick : null;
}

export function resolveEnvironment(
  options: Partial<Record<'apiUrl' | 'network' | 'siteUrl' | 'appId', string>>,
  preset?: CcEnvironmentName | null,
): CcEnvironment {
  if (preset) return CC_ENVIRONMENTS[preset];
  const { dev, prod } = CC_ENVIRONMENTS;
  const apiUrl = normalizeUrl(options.apiUrl || dev.apiUrl);
  const selected =
    apiUrl === prod.apiUrl ||
    (apiUrl !== dev.apiUrl && options.network === 'mainnet')
      ? prod
      : dev;

  // Preserve custom local overrides. Known CC values from the opposite
  // environment (e.g. old .env examples) must follow the selected API.
  const other = selected === dev ? prod : dev;
  const siteUrl = normalizeUrl(options.siteUrl || selected.siteUrl);
  return {
    ...selected,
    apiUrl,
    appId:
      options.appId && options.appId !== other.appId
        ? options.appId
        : selected.appId,
    siteUrl: siteUrl === other.siteUrl ? selected.siteUrl : siteUrl,
  };
}

const options = {
  apiUrl: process.env.NEXT_PUBLIC_CC_API_URL,
  appId: process.env.NEXT_PUBLIC_CC_PRIVY_APP_ID,
  siteUrl: process.env.NEXT_PUBLIC_CC_SITE_URL,
  network: process.env.NEXT_PUBLIC_SOLANA_NETWORK,
};

export const CONFIGURED_CC = resolveEnvironment(options);
export const CC_ENV_NAME = walletPreset(
  typeof window !== 'undefined' ? window.location : undefined,
);
export const WALLET_CC = resolveEnvironment(options, CC_ENV_NAME);
