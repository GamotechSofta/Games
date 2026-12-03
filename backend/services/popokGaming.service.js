import crypto from 'crypto';

const DEFAULT_STAGING_URL = 'https://st-main.pokgaming.com/serviceApi.php';

/**
 * Format a Date as `dd-mm-yyyy hh:mm:ss` per PopOK Gaming Service API spec.
 */
export function formatPopokTime(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const dd = pad(date.getDate());
    const mm = pad(date.getMonth() + 1);
    const yyyy = date.getFullYear();
    const hh = pad(date.getHours());
    const min = pad(date.getMinutes());
    const ss = pad(date.getSeconds());
    return `${dd}-${mm}-${yyyy} ${hh}:${min}:${ss}`;
}

/**
 * Serialize `data` to match PHP `json_encode($data, JSON_UNESCAPED_SLASHES)`:
 * - Compact JSON (no spaces)
 * - Preserves key order
 * - Slashes are NOT escaped (`https://`, not `https:\/\/`)
 * - Characters outside ASCII (code > 0x7f) are escaped as `\uXXXX`
 */
export function serializePopokData(data) {
    const json = JSON.stringify(data);
    if (json === undefined) return '';
    return json.replace(/[\u007f-\uffff]/g, (ch) => {
        const code = ch.charCodeAt(0).toString(16).padStart(4, '0');
        return `\\u${code}`;
    });
}

/**
 * Compute PopOK Gaming request signature:
 * - With `data`: `sha256(privateKey + time + json(data))`
 * - Without `data` (`undefined`): `sha256(privateKey + time)`
 * Returns lowercase hex.
 */
export function buildPopokHash({ privateKey, time, data }) {
    const key = String(privateKey ?? '');
    const ts = String(time ?? '');
    const serialized = data !== undefined ? serializePopokData(data) : '';
    const raw = `${key}${ts}${serialized}`;
    return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function getPopokConfig() {
    const apiUrl = String(process.env.POPOK_API_URL || DEFAULT_STAGING_URL).trim();
    const platform = Number(process.env.POPOK_PLATFORM);
    const partnerId = Number(process.env.POPOK_PARTNER_ID);
    const privateKey = String(process.env.POPOK_PRIVATE_KEY || '').trim();

    if (!apiUrl || !Number.isInteger(platform) || !Number.isInteger(partnerId) || !privateKey) {
        throw new Error(
            'PopOK Gaming env missing: POPOK_PLATFORM (int), POPOK_PARTNER_ID (int), POPOK_PRIVATE_KEY'
        );
    }

    return { apiUrl, platform, partnerId, privateKey };
}

/**
 * Send a signed POST request to PopOK Gaming `/serviceApi.php`.
 * When `data` is `undefined`, it is omitted from both the request envelope and the hash.
 */
export async function popokServiceRequest({
    action,
    data,
    extraEnvelope,
    time,
    platform,
    partnerId,
    privateKey,
    apiUrl,
    timeoutMs = 15000,
}) {
    if (!action || typeof action !== 'string') {
        throw new Error('PopOK action is required');
    }

    const envCfg =
        platform !== undefined && partnerId !== undefined && privateKey !== undefined && apiUrl !== undefined
            ? {
                  apiUrl: String(apiUrl).trim(),
                  platform: Number(platform),
                  partnerId: Number(partnerId),
                  privateKey: String(privateKey).trim(),
              }
            : getPopokConfig();

    const reqTime = time || formatPopokTime(new Date());
    const hash = buildPopokHash({
        privateKey: envCfg.privateKey,
        time: reqTime,
        data,
    });

    const envelope = {
        action,
        platform: envCfg.platform,
        partnerId: envCfg.partnerId,
        ...(extraEnvelope && typeof extraEnvelope === 'object' ? extraEnvelope : {}),
        time: reqTime,
    };
    if (data !== undefined) {
        envelope.data = data;
    }
    envelope.hash = hash;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const res = await fetch(envCfg.apiUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(envelope),
            signal: controller.signal,
        });

        const text = await res.text();
        let parsed;
        try {
            parsed = JSON.parse(text);
        } catch {
            parsed = { raw: text };
        }

        if (!res.ok) {
            const err = new Error(`PopOK HTTP ${res.status}`);
            err.status = res.status;
            err.data = parsed;
            throw err;
        }

        if (parsed && typeof parsed.code === 'number' && parsed.code !== 0) {
            const err = new Error(parsed.message || `PopOK API error (code ${parsed.code})`);
            err.popokCode = parsed.code;
            err.data = parsed.data;
            err.raw = parsed;
            throw err;
        }

        return parsed;
    } finally {
        clearTimeout(timer);
    }
}

/** Fetch PopOK Gaming game list (no `data` object in envelope; optional top-level `currency` not signed). */
export async function getPopokGameList({ currency } = {}) {
    const cur = currency ? String(currency).trim().toUpperCase().slice(0, 3) : '';
    return popokServiceRequest({
        action: 'gameList',
        extraEnvelope: cur ? { currency: cur } : undefined,
    });
}

/** Fetch PopOK Gaming supported currency list (no `data` object in envelope). */
export async function getPopokCurrencyList() {
    return popokServiceRequest({ action: 'currencyList' });
}

/**
 * Request a dynamic game launch URL (`getLauncherURL`).
 * In `real` mode, `playerId` and `token` (> 10 chars) are required.
 * In `fun` (demo) mode, `token` and `playerId` can be omitted.
 */
export async function getPopokLauncherUrl({
    gameId,
    gameMode = 'real',
    lang = 'en',
    token,
    playerId,
    currency = 'INR',
    country,
    ip,
    exitURL,
}) {
    const mode = String(gameMode || 'real').toLowerCase() === 'real' ? 'real' : 'fun';
    if (gameId === undefined || gameId === null || String(gameId).trim() === '') {
        throw new Error('gameId is required');
    }
    if (mode === 'real') {
        if (!playerId || String(playerId).trim() === '') {
            throw new Error('playerId is required for real mode');
        }
        if (!token || String(token).trim().length <= 10) {
            throw new Error('token (> 10 chars) is required for real mode');
        }
    }

    const data = {
        gameMode: mode,
        gameId: String(gameId).trim(),
        lang: String(lang || 'en').trim().slice(0, 2).toLowerCase() || 'en',
    };

    if (token && String(token).trim().length > 10) {
        data.token = String(token).trim().slice(0, 255);
    }
    if (playerId !== undefined && playerId !== null && String(playerId).trim() !== '') {
        data.playerId = String(playerId).trim();
    }
    if (currency && String(currency).trim()) {
        data.currency = String(currency).trim().toUpperCase().slice(0, 3);
    }
    if (country && String(country).trim()) {
        data.country = String(country).trim().toUpperCase().slice(0, 2);
    }
    if (ip && String(ip).trim()) {
        data.ip = String(ip).trim();
    }
    if (exitURL && String(exitURL).trim()) {
        data.exitURL = String(exitURL).trim();
    }

    const raw = await popokServiceRequest({
        action: 'getLauncherURL',
        data,
    });

    const launcherURL = raw?.data?.launcherURL || '';
    if (!launcherURL) {
        throw new Error('PopOK did not return launcherURL');
    }

    return { launcherURL, raw };
}

/**
 * Grant free rounds (`freeRounds`) to one player or multiple players.
 * Supports both:
 *  - Fixed-quantity (`betLevel` + `gameIds` 1..100)
 *  - Value-based / by bet (`amount` + `currency` + `gameIds` length 1)
 */
export async function grantPopokFreeRounds({
    playerId,
    externalReferenceId,
    playerIds,
    externalReferenceIds,
    freeRoundValidity,
    numberOfFreeRounds,
    betLevel,
    amount,
    gameIds,
    currency,
    minOdd,
}) {
    const isBulk = Array.isArray(playerIds) && playerIds.length > 0;
    if (!isBulk && (!playerId || !externalReferenceId)) {
        throw new Error('playerId and externalReferenceId (or playerIds and externalReferenceIds) are required');
    }
    if (isBulk && (!Array.isArray(externalReferenceIds) || externalReferenceIds.length !== playerIds.length)) {
        throw new Error('playerIds and externalReferenceIds must have the same length');
    }
    if (!freeRoundValidity) {
        throw new Error('freeRoundValidity (dd-mm-yyyy hh:mm:ss) is required');
    }
    const rounds = Number(numberOfFreeRounds);
    if (!Number.isInteger(rounds) || rounds < 1) {
        throw new Error('numberOfFreeRounds must be an integer >= 1');
    }
    if (!Array.isArray(gameIds) || gameIds.length < 1 || gameIds.length > 100) {
        throw new Error('gameIds must be an array of 1 to 100 game IDs');
    }

    const byBet = amount !== undefined && amount !== null && amount !== '';
    if (byBet) {
        const betAmt = Number(amount);
        if (!Number.isFinite(betAmt) || betAmt <= 0) {
            throw new Error('amount must be a positive number');
        }
        if (!currency || !String(currency).trim()) {
            throw new Error('currency is required when granting free rounds by bet amount');
        }
        if (gameIds.length !== 1) {
            throw new Error('gameIds must contain exactly 1 game when granting free rounds by bet amount');
        }
    }

    const data = {};
    if (isBulk) {
        data.playerIds = playerIds.map((id) => String(id).trim());
        data.externalReferenceIds = externalReferenceIds.map((r) => String(r).trim());
    } else {
        data.playerId = String(playerId).trim();
        data.externalReferenceId = String(externalReferenceId).trim();
    }
    data.freeRoundValidity = String(freeRoundValidity).trim();
    data.numberOfFreeRounds = rounds;

    if (byBet) {
        data.amount = Number(amount);
        data.currency = String(currency).trim().toUpperCase().slice(0, 3);
        data.gameIds = gameIds.map((g) => String(g).trim());
    } else {
        data.betLevel = Number.isInteger(Number(betLevel)) ? Number(betLevel) : 0;
        data.gameIds = gameIds.map((g) => String(g).trim());
        if (currency && String(currency).trim()) {
            data.currency = String(currency).trim().toUpperCase().slice(0, 3);
        }
    }

    if (minOdd !== undefined && minOdd !== null && minOdd !== '') {
        data.minOdd = Number(minOdd);
    }

    return popokServiceRequest({
        action: 'freeRounds',
        data,
    });
}

/**
 * Cancel a free rounds grant (`cancelFreeRounds`).
 */
export async function cancelPopokFreeRounds({ playerId, externalReferenceId }) {
    if (!playerId || !String(playerId).trim()) {
        throw new Error('playerId is required');
    }
    if (!externalReferenceId || !String(externalReferenceId).trim()) {
        throw new Error('externalReferenceId is required');
    }

    return popokServiceRequest({
        action: 'cancelFreeRounds',
        data: {
            playerId: String(playerId).trim(),
            externalReferenceId: String(externalReferenceId).trim(),
        },
    });
}

/**
 * Fetch round actions (`getGameRound`).
 * `logMonth`: 0 (current month), 1 (last month), 2 (two months ago).
 */
export async function getPopokGameRound({ roundId, logMonth = 0, renderHtml }) {
    const rid = Number(roundId);
    if (!Number.isFinite(rid) || rid <= 0) {
        throw new Error('roundId must be a positive number');
    }
    const month = Number(logMonth);
    if (![0, 1, 2].includes(month)) {
        throw new Error('logMonth must be 0, 1, or 2');
    }

    const data = {
        roundId: rid,
        logMonth: month,
    };
    if (renderHtml) {
        data.renderHtml = true;
    }

    return popokServiceRequest({
        action: 'getGameRound',
        data,
    });
}

/**
 * Fetch slot round replay info (`roundReplayInfo`).
 */
export async function getPopokRoundReplayInfo({ roundId }) {
    const rid = Number(roundId);
    if (!Number.isFinite(rid) || rid <= 0) {
        throw new Error('roundId must be a positive number');
    }

    return popokServiceRequest({
        action: 'roundReplayInfo',
        data: { roundId: rid },
    });
}

/**
 * Fetch exact state of a single bet transaction (`getTransactionInfo`).
 * `date` is optional `yyyy-mm-dd`.
 */
export async function getPopokTransactionInfo({ roundId, date }) {
    const rid = Number(roundId);
    if (!Number.isFinite(rid) || rid <= 0) {
        throw new Error('roundId must be a positive number');
    }

    const data = { roundId: rid };
    if (date && String(date).trim()) {
        data.date = String(date).trim();
    }

    return popokServiceRequest({
        action: 'getTransactionInfo',
        data,
    });
}
