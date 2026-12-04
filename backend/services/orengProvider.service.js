import crypto from 'crypto';

/**
 * Oreng casino provider integration (operations.oreng.in).
 *
 * Env:
 *  ORENG_PARTNER_CODE     Unique partner_code provided with the private key
 *  ORENG_API_KEY          Private API key (Api-Key header + md5 signature)
 *  ORENG_BASE_URL         Base API URL (default: https://operations.oreng.in)
 *  ORENG_HOST             Host header (default: operations.oreng.in)
 *  ORENG_LAUNCHER_URL     Launcher base URL (default: https://operations.oreng.in)
 *  ORENG_CALLBACK_URL     Optional explicit callback URL override
 *  ORENG_DEFAULT_CURRENCY Default 3-char ISO currency (default: INR)
 *  ORENG_DEFAULT_LANG     Default language code (default: en)
 */

export const ORENG_OP_TYPES = {
    CREATE_TOKEN: '1050',
    GAME_LIST: 1071,
    BALANCE: 2051,
    CREDIT_TRANSFER: 2052,
};

const DEFAULT_BASE_URL = 'https://operations.oreng.in';
const DEFAULT_HOST = 'operations.oreng.in';

function stripTrailingSlashes(url) {
    return String(url || '').trim().replace(/\/+$/, '');
}

/**
 * Resolve and validate Oreng provider configuration from environment variables.
 */
export function getOrengConfig() {
    const partnerCode = String(process.env.ORENG_PARTNER_CODE || '').trim();
    const apiKey = String(process.env.ORENG_API_KEY || '').trim();
    const rawBase = stripTrailingSlashes(process.env.ORENG_BASE_URL || DEFAULT_BASE_URL);
    const host = String(process.env.ORENG_HOST || DEFAULT_HOST).trim();
    const rawLauncher = stripTrailingSlashes(process.env.ORENG_LAUNCHER_URL || rawBase || DEFAULT_BASE_URL);
    const defaultCurrency = String(process.env.ORENG_DEFAULT_CURRENCY || 'INR').trim().toUpperCase() || 'INR';
    const defaultLang = String(process.env.ORENG_DEFAULT_LANG || 'en').trim().toLowerCase() || 'en';

    const missing = [];
    if (!partnerCode) missing.push('ORENG_PARTNER_CODE');
    if (!apiKey) missing.push('ORENG_API_KEY');
    if (missing.length > 0) {
        throw new Error(`Oreng provider env missing: ${missing.join(', ')}`);
    }

    // Build POST endpoint: https://operations.oreng.in/<partner_code>
    // Handles both ORENG_BASE_URL=https://operations.oreng.in and .../partner_code
    const encodedPartner = encodeURIComponent(partnerCode);
    let baseOrigin = rawBase;
    if (baseOrigin.endsWith(`/${partnerCode}`)) {
        baseOrigin = baseOrigin.slice(0, -(`/${partnerCode}`.length));
    } else if (baseOrigin.endsWith(`/${encodedPartner}`)) {
        baseOrigin = baseOrigin.slice(0, -(`/${encodedPartner}`.length));
    }
    const endpointUrl = `${baseOrigin}/${encodedPartner}`;

    // Normalize launcher origin without trailing /partner_code
    let launcherOrigin = rawLauncher;
    if (launcherOrigin.endsWith(`/${partnerCode}`)) {
        launcherOrigin = launcherOrigin.slice(0, -(`/${partnerCode}`.length));
    } else if (launcherOrigin.endsWith(`/${encodedPartner}`)) {
        launcherOrigin = launcherOrigin.slice(0, -(`/${encodedPartner}`.length));
    } else {
        try {
            launcherOrigin = new URL(launcherOrigin).origin;
        } catch {
            // keep stripped string
        }
    }

    const explicitCallback = stripTrailingSlashes(process.env.ORENG_CALLBACK_URL || '');
    const backendBase = stripTrailingSlashes(process.env.BACKEND_BASE_URL || '');
    const callbackUrl = explicitCallback || (backendBase ? `${backendBase}/api/oreng/callback` : '');

    return {
        partnerCode,
        apiKey,
        baseOrigin,
        endpointUrl,
        launcherOrigin,
        host,
        callbackUrl,
        defaultCurrency,
        defaultLang,
    };
}

/**
 * Per Oreng docs: md5((user_id || username) + PRIVATE_API_KEY)
 */
export function buildOrengMd5({ userId, username }, apiKeyOverride) {
    const apiKey = apiKeyOverride != null ? String(apiKeyOverride) : getOrengConfig().apiKey;
    const identity = String(userId || username || '').trim();
    if (!identity) {
        throw new Error('Either userId or username is required to compute Oreng md5 signature');
    }
    return crypto.createHash('md5').update(`${identity}${apiKey}`).digest('hex');
}

/**
 * Execute a POST request to https://operations.oreng.in/<partner_code>.
 */
export async function orengPost(body) {
    const { endpointUrl, apiKey, host } = getOrengConfig();
    const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'Api-Key': apiKey,
    };
    if (host) {
        headers.Host = host;
    }

    const res = await fetch(endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
    });

    const text = await res.text();
    let data;
    try {
        data = JSON.parse(text);
    } catch {
        data = { raw: text };
    }

    if (!res.ok) {
        const err = new Error(
            (typeof data?.message === 'string' && data.message) ||
            `Oreng provider request failed (${res.status})`
        );
        err.status = res.status;
        err.data = data;
        throw err;
    }

    if (data && data.status === false) {
        const err = new Error(
            (typeof data.message === 'string' && data.message) ||
            'Oreng provider returned an error'
        );
        err.status = 502;
        err.data = data;
        throw err;
    }

    return data;
}

/**
 * Create Token (opType: "1050")
 * Creates a new player session and returns the session token.
 */
export async function createOrengToken({
    username,
    userId,
    currency,
    token,
    closeUrl,
    callbackUrl,
    lang,
}) {
    const cfg = getOrengConfig();
    const cleanUsername = String(username || '').trim();
    const cleanUserId = userId != null && String(userId).trim() ? String(userId).trim() : '';

    if (!cleanUsername) {
        throw new Error('username is required for Oreng Create Token (1050)');
    }

    const body = {
        opType: ORENG_OP_TYPES.CREATE_TOKEN,
        username: cleanUsername,
    };
    if (cleanUserId) body.user_id = cleanUserId;
    body.md5 = buildOrengMd5({ userId: cleanUserId, username: cleanUsername }, cfg.apiKey);

    const resolvedCurrency = String(currency || cfg.defaultCurrency || '').trim().toUpperCase();
    if (resolvedCurrency) body.currency = resolvedCurrency;
    if (token && String(token).trim()) body.token = String(token).trim();
    if (closeUrl && String(closeUrl).trim()) body.close_url = String(closeUrl).trim();

    const resolvedCallback = stripTrailingSlashes(callbackUrl || cfg.callbackUrl);
    if (resolvedCallback) body.callback_url = resolvedCallback;

    const resolvedLang = String(lang || cfg.defaultLang || '').trim().toLowerCase();
    if (resolvedLang) body.lang = resolvedLang;

    const response = await orengPost(body);
    const sessionToken =
        (response?.status === true && typeof response?.message === 'string' ? response.message.trim() : '') ||
        (typeof response?.token === 'string' ? response.token.trim() : '') ||
        (typeof response?.data?.token === 'string' ? response.data.token.trim() : '');

    if (!sessionToken) {
        const err = new Error(
            (typeof response?.message === 'string' ? response.message : null) ||
            'Oreng provider did not return a session token'
        );
        err.status = 502;
        err.data = response;
        throw err;
    }

    return {
        token: sessionToken,
        raw: response,
    };
}

/**
 * Games List (opType: 1071)
 */
export async function getOrengGameList({ currency } = {}) {
    const body = { opType: ORENG_OP_TYPES.GAME_LIST };
    if (currency && String(currency).trim() && String(currency).trim().toUpperCase() !== 'ALL') {
        body.currency = String(currency).trim().toUpperCase();
    }
    const response = await orengPost(body);
    const list = Array.isArray(response?.message)
        ? response.message
        : Array.isArray(response?.games)
        ? response.games
        : Array.isArray(response?.data)
        ? response.data
        : Array.isArray(response)
        ? response
        : [];
    return {
        games: list,
        raw: response,
    };
}

/**
 * Build Launch URL:
 * https://operations.oreng.in/[:partner_code]/launch/[:gid]/[:token]?extsess=...&lang=...
 */
export function buildOrengLaunchUrl(gid, token, { extsess, lang } = {}) {
    const { launcherOrigin, partnerCode } = getOrengConfig();
    const base = `${launcherOrigin}/${encodeURIComponent(partnerCode)}/launch/${encodeURIComponent(String(gid))}/${encodeURIComponent(String(token))}`;
    const url = new URL(base);
    if (extsess && String(extsess).trim()) {
        url.searchParams.set('extsess', String(extsess).trim());
    }
    if (lang && String(lang).trim()) {
        url.searchParams.set('lang', String(lang).trim().toLowerCase());
    }
    return url.toString();
}

let cachedOrengGameMap = null;
let lastOrengGameMapFetch = 0;
const GAME_MAP_TTL_MS = 3600 * 1000;

/**
 * Cached map of gid -> { id, name, provider, media, device, currencies }
 */
export async function getOrengGameMap() {
    if (cachedOrengGameMap && Date.now() - lastOrengGameMapFetch < GAME_MAP_TTL_MS) {
        return cachedOrengGameMap;
    }
    try {
        const { games } = await getOrengGameList({});
        if (Array.isArray(games) && games.length > 0) {
            const map = new Map();
            for (const g of games) {
                const id = String(g?.id ?? g?.gid ?? g?.gameId ?? '').trim();
                if (!id) continue;
                map.set(id, {
                    id,
                    name: g?.name || g?.title || `Game #${id}`,
                    provider: g?.provider || 'Oreng',
                    media: g?.media || g?.thumbnail || g?.image || '',
                    device: Array.isArray(g?.device) ? g.device : [],
                    currencies: Array.isArray(g?.currencies) ? g.currencies : [],
                });
            }
            cachedOrengGameMap = map;
            lastOrengGameMapFetch = Date.now();
            return cachedOrengGameMap;
        }
    } catch {
        if (cachedOrengGameMap) return cachedOrengGameMap;
    }
    return cachedOrengGameMap || new Map();
}

export async function getOrengGameInfoById(gid) {
    if (gid == null || gid === '') return null;
    const map = await getOrengGameMap();
    return map.get(String(gid).trim()) || null;
}

export default {
    ORENG_OP_TYPES,
    getOrengConfig,
    buildOrengMd5,
    orengPost,
    createOrengToken,
    getOrengGameList,
    buildOrengLaunchUrl,
    getOrengGameMap,
    getOrengGameInfoById,
};
