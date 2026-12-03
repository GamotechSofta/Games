import crypto from 'crypto';
import mongoose from 'mongoose';
import User from '../models/user/user.js';
import { Wallet, WalletTransaction } from '../models/wallet/wallet.js';
import GameSession from '../models/gameSession.model.js';
import { notifyPlayerWalletBalance } from '../utils/playerWalletNotify.js';
import {
    cancelPopokFreeRounds,
    getPopokConfig,
    getPopokCurrencyList,
    getPopokGameList,
    getPopokGameRound,
    getPopokLauncherUrl,
    getPopokRoundReplayInfo,
    getPopokTransactionInfo,
    grantPopokFreeRounds,
    popokServiceRequest,
    serializePopokData,
} from '../services/popokGaming.service.js';
import { verifyOperatorUserToken } from '../utils/jwt.js';
import { getClientIp } from '../utils/activityLogger.js';
import logger from '../utils/logger.js';

const DEFAULT_EXIT_URL = () =>
    `${String(process.env.FRONTEND_BASE_URL || 'https://www.aakda.in').replace(/\/$/, '')}/games`;

export const popokHealth = (req, res) => {
    try {
        const cfg = getPopokConfig();
        return res.status(200).json({
            success: true,
            status: 'popok-api-configured',
            apiUrl: cfg.apiUrl,
            platform: cfg.platform,
            partnerId: cfg.partnerId,
        });
    } catch (err) {
        return res.status(200).json({
            success: false,
            status: 'popok-api-unconfigured',
            message: err.message,
        });
    }
};

const POPOK_GROUP_CATEGORY = {
    slots: 'SLOTS',
    liveCasino: 'LIVE',
    miniGames: 'MINI',
    crashGames: 'CRASH',
};

function flattenPopokGameGroups(groups = {}) {
    const flat = [];
    for (const [groupKey, category] of Object.entries(POPOK_GROUP_CATEGORY)) {
        const list = Array.isArray(groups?.[groupKey]) ? groups[groupKey] : [];
        for (const g of list) {
            flat.push({
                ...g,
                id: g.id,
                gameId: String(g.id),
                name: g.gameName || `Game #${g.id}`,
                category,
                group: groupKey,
                thumbnail: g.thumbnail440x310 || g.thumbnail300x300 || g.thumbnail || '',
                provider: 'PopOK Gaming',
            });
        }
    }
    return flat;
}

export const popokGameList = async (req, res) => {
    try {
        const currency = req.query?.currency ? String(req.query.currency).trim() : 'INR';
        const result = await getPopokGameList({ currency });
        const groups = result.data ?? {};
        const games = flattenPopokGameGroups(groups);
        return res.status(200).json({
            success: true,
            code: result.code ?? 0,
            message: result.message || 'ok',
            currency: currency.toUpperCase(),
            total: games.length,
            games,
            data: groups,
        });
    } catch (err) {
        logger.error('[POPOK] gameList failed', {
            message: err?.message,
            popokCode: err?.popokCode,
        });
        return res.status(err?.status >= 400 ? err.status : 502).json({
            success: false,
            popokCode: err?.popokCode ?? null,
            message: err?.message || 'Failed to fetch PopOK game list',
            data: err?.data ?? null,
        });
    }
};

export const popokCurrencyList = async (req, res) => {
    try {
        const result = await getPopokCurrencyList();
        return res.status(200).json({
            success: true,
            code: result.code ?? 0,
            message: result.message || 'ok',
            data: result.data ?? result,
        });
    } catch (err) {
        logger.error('[POPOK] currencyList failed', {
            message: err?.message,
            popokCode: err?.popokCode,
        });
        return res.status(err?.status >= 400 ? err.status : 502).json({
            success: false,
            popokCode: err?.popokCode ?? null,
            message: err?.message || 'Failed to fetch PopOK currency list',
            data: err?.data ?? null,
        });
    }
};

export const popokActionProxy = async (req, res) => {
    try {
        const { action, data } = req.body || {};
        if (!action || typeof action !== 'string') {
            return res.status(400).json({
                success: false,
                message: 'action is required',
            });
        }

        const result = await popokServiceRequest({
            action: action.trim(),
            ...(data !== undefined ? { data } : {}),
        });

        return res.status(200).json({
            success: true,
            code: result.code ?? 0,
            message: result.message || 'ok',
            data: result.data ?? null,
        });
    } catch (err) {
        logger.error('[POPOK] action proxy failed', {
            action: req.body?.action,
            message: err?.message,
            popokCode: err?.popokCode,
        });
        return res.status(err?.status >= 400 ? err.status : 502).json({
            success: false,
            popokCode: err?.popokCode ?? null,
            message: err?.message || 'PopOK service request failed',
            data: err?.data ?? null,
        });
    }
};

function resolveUserIdFromReq(req) {
    const auth = String(req.headers.authorization || '');
    if (auth.toLowerCase().startsWith('bearer ')) {
        const decoded = verifyOperatorUserToken(auth.slice(7).trim());
        if (decoded?.id) return String(decoded.id);
    }
    return String(req.body?.userId || '').trim();
}

export const popokLaunchGame = async (req, res) => {
    try {
        const body = req.body || {};
        const gameId = body.gameId ?? body.gid ?? body.gameCode;
        const gameMode = String(body.gameMode || 'real').toLowerCase() === 'fun' ? 'fun' : 'real';
        const lang = body.lang || 'en';
        const currency = body.currency || 'INR';
        const country = body.country || process.env.POPOK_DEFAULT_COUNTRY || '';
        const exitURL = body.exitURL || DEFAULT_EXIT_URL();
        const ip = body.ip || getClientIp(req) || '';

        if (gameId === undefined || gameId === null || String(gameId).trim() === '') {
            return res.status(400).json({
                success: false,
                message: 'gameId is required',
            });
        }

        let playerId;
        let sessionToken;
        let userDoc = null;

        if (gameMode === 'real') {
            const userId = resolveUserIdFromReq(req);
            if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
                return res.status(401).json({
                    success: false,
                    message: 'Valid user authorization token is required for real mode',
                });
            }

            userDoc = await User.findById(userId).select('_id isActive').lean();
            if (!userDoc) {
                return res.status(404).json({
                    success: false,
                    message: 'User not found',
                });
            }
            if (userDoc.isActive === false) {
                return res.status(403).json({
                    success: false,
                    message: 'Account suspended',
                });
            }

            playerId = String(userDoc._id);
            sessionToken = crypto.randomBytes(16).toString('hex'); // 32 chars (> 10, <= 255)
        }

        const { launcherURL, raw } = await getPopokLauncherUrl({
            gameId: String(gameId).trim(),
            gameMode,
            lang,
            token: sessionToken,
            playerId,
            currency,
            country,
            ip,
            exitURL,
        });

        let sessionId = null;
        if (gameMode === 'real' && userDoc) {
            sessionId = `popok_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
            await GameSession.create({
                userId: userDoc._id,
                gameId: String(gameId).trim(),
                sessionId,
                providerToken: sessionToken,
                providerUserId: playerId,
                launchUrl: launcherURL,
                provider: 'popok',
                rawResponse: raw,
            });
        }

        return res.status(200).json({
            success: true,
            gameMode,
            launchUrl: launcherURL,
            launcherURL,
            sessionId,
            message: 'Game launch successful',
        });
    } catch (err) {
        logger.error('[POPOK] launch failed', {
            message: err?.message,
            popokCode: err?.popokCode,
        });
        return res.status(err?.status >= 400 ? err.status : 502).json({
            success: false,
            popokCode: err?.popokCode ?? null,
            message: err?.message || 'Failed to launch PopOK game',
            data: err?.data ?? null,
        });
    }
};

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

function popokError(res, httpStatus, code, message) {
    const msg = String(message || 'Request failed').trim() || 'Request failed';
    return res.status(httpStatus).json({ code, message: msg });
}

function safeHexEqual(a, b) {
    const x = Buffer.from(String(a || '').toLowerCase(), 'utf8');
    const y = Buffer.from(String(b || '').toLowerCase(), 'utf8');
    return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Verify incoming PopOK callback signature using POPOK_PARTNER_PRIVATE_KEY.
 * Supports:
 *  - Header `X-Request-Sign` + `X-Request-Time`: sha256(partnerPrivateKey + requestTime + rawJsonBody)
 *  - Body `hash` field:                          sha256(partnerPrivateKey + requestTime + json(bodyWithoutHash))
 */
export function verifyPopokCallbackSignature(req, res, next) {
    const partnerKey = String(process.env.POPOK_PARTNER_PRIVATE_KEY || '').trim();
    const forceVerify = String(process.env.POPOK_CALLBACK_SIGNATURE_ENABLED || '').toLowerCase() === 'true';

    if (!partnerKey) {
        if (forceVerify) {
            return popokError(res, 500, 'failure', 'Callback private key not configured');
        }
        return next();
    }
    if (String(process.env.POPOK_CALLBACK_SIGNATURE_ENABLED || '').toLowerCase() === 'false') {
        return next();
    }

    const headerSign = String(req.get('x-request-sign') || '').trim();
    const requestTime = String(req.get('x-request-time') || '').trim();
    const bodyHash = req.body && typeof req.body === 'object' ? String(req.body.hash || '').trim() : '';
    const providedSign = headerSign || bodyHash;

    if (!providedSign) {
        logger.warn('[POPOK] missing callback signature', { path: req.originalUrl });
        return popokError(res, 401, 'failure', 'Missing callback signature');
    }

    const candidates = [];
    if (headerSign) {
        if (typeof req.rawBody === 'string' && req.rawBody.length > 0) {
            candidates.push(req.rawBody);
        }
        candidates.push(serializePopokData(req.body || {}));
    } else {
        const bodyWithoutHash = { ...(req.body || {}) };
        delete bodyWithoutHash.hash;
        candidates.push(serializePopokData(bodyWithoutHash));
    }

    const matched = candidates.some((payloadString) => {
        const expected = crypto
            .createHash('sha256')
            .update(`${partnerKey}${requestTime}${payloadString}`, 'utf8')
            .digest('hex');
        return safeHexEqual(providedSign, expected);
    });

    if (!matched) {
        logger.warn('[POPOK] invalid callback signature', {
            path: req.originalUrl,
            hasRequestTime: Boolean(requestTime),
        });
        return popokError(res, 401, 'failure', 'Invalid callback signature');
    }

    return next();
}

async function resolveSessionByExternalToken(externalToken) {
    const token = String(externalToken || '').trim();
    if (!token) {
        return {
            error: {
                status: 400,
                code: 'invalid.externalToken',
                message: 'External token is invalid or expired',
            },
        };
    }

    const session = await GameSession.findOne({
        provider: 'popok',
        providerToken: token,
    })
        .sort({ createdAt: -1 })
        .lean();

    if (!session?.userId) {
        return {
            error: {
                status: 400,
                code: 'invalid.externalToken',
                message: 'External token is invalid or expired',
            },
        };
    }

    const user = await User.findById(session.userId).select('_id isActive +balance').lean();
    if (!user) {
        return { error: { status: 404, code: 'failure', message: 'User not found' } };
    }
    if (user.isActive === false) {
        return { error: { status: 403, code: 'failure', message: 'Account suspended' } };
    }

    let wallet = await Wallet.findOne({ userId: user._id }).select('balance').lean();
    if (!wallet) {
        const created = await Wallet.create({
            userId: user._id,
            balance: Number(user.balance || 0),
        });
        wallet = { balance: Number(created.balance || 0) };
    }

    return { session, user, wallet, token };
}

/**
 * POST /api/popok/playerInfo
 * Body: { externalToken }
 * Response: { country, currency, balance, playerId, isTest }
 */
export const popokPlayerInfo = async (req, res) => {
    try {
        const externalToken = req.body?.externalToken || req.query?.externalToken;
        const resolved = await resolveSessionByExternalToken(externalToken);
        if (resolved.error) {
            return popokError(res, resolved.error.status, resolved.error.code, resolved.error.message);
        }

        const country = String(process.env.POPOK_DEFAULT_COUNTRY || 'IN').trim().toUpperCase().slice(0, 2);
        const currency = String(process.env.POPOK_DEFAULT_CURRENCY || 'INR').trim().toUpperCase().slice(0, 3);

        return res.status(200).json({
            country,
            currency,
            balance: round2(resolved.wallet?.balance || 0),
            playerId: String(resolved.user._id),
            isTest: Number(process.env.POPOK_IS_TEST || 0) === 1 ? 1 : 0,
        });
    } catch (err) {
        logger.error('[POPOK] playerInfo failed', { message: err?.message });
        return popokError(res, 500, 'failure', 'Internal server error');
    }
};

/**
 * POST /api/popok/bet
 * Body: { externalToken, playerId, gameId, transactionId, amount, currency }
 * Response: { transactionId, externalTrxId, balance }
 */
export const popokBet = async (req, res) => {
    try {
        const { externalToken, playerId, gameId, transactionId, amount } = req.body || {};
        const txId = String(transactionId || '').trim();
        const debitAmount = round2(amount);

        if (!txId) {
            return popokError(res, 400, 'invalid.transaction.id', 'Unexpected transaction id');
        }
        if (!Number.isFinite(debitAmount) || debitAmount <= 0) {
            return popokError(res, 400, 'failure', 'amount must be a positive number');
        }

        const resolved = await resolveSessionByExternalToken(externalToken);
        if (resolved.error) {
            return popokError(res, resolved.error.status, resolved.error.code, resolved.error.message);
        }

        const userId = resolved.user._id;
        if (playerId && String(playerId).trim() !== String(userId)) {
            return popokError(res, 403, 'failure', 'playerId does not match externalToken');
        }

        const ref = `popok:bet:${txId}`;
        const existing = await WalletTransaction.findOne({ userId, referenceId: ref }).lean();
        if (existing) {
            return popokError(res, 400, 'transaction.already.exists', 'Duplicate transaction');
        }

        const updated = await Wallet.findOneAndUpdate(
            { userId, balance: { $gte: debitAmount } },
            { $inc: { balance: -debitAmount } },
            { new: true }
        );
        if (!updated) {
            return popokError(res, 400, 'insufficient.balance', 'Insufficient player balance');
        }

        const tx = await WalletTransaction.create({
            userId,
            type: 'debit',
            amount: debitAmount,
            description: `PopOK bet: gameId:${gameId ?? ''}`,
            referenceId: ref,
        });

        notifyPlayerWalletBalance(userId, 'popok_bet', updated.balance).catch(() => {});

        return res.status(200).json({
            transactionId: txId,
            externalTrxId: String(tx._id),
            balance: round2(updated.balance),
        });
    } catch (err) {
        logger.error('[POPOK] bet failed', { message: err?.message });
        return popokError(res, 500, 'failure', 'Internal server error');
    }
};

/**
 * Shared credit handler for /win, /tournamentWin, and /promoWin.
 */
async function handlePopokCredit(req, res, kind = 'win') {
    try {
        const { externalToken, playerId, gameId, transactionId, amount, externalReferenceId } = req.body || {};
        const txId = String(transactionId || '').trim();
        const winAmount = round2(amount ?? 0);

        if (!txId) {
            return popokError(res, 400, 'invalid.transaction.id', 'Unexpected transaction id');
        }
        if (!Number.isFinite(winAmount) || winAmount < 0) {
            return popokError(res, 400, 'failure', 'amount must be a non-negative number');
        }

        const resolved = await resolveSessionByExternalToken(externalToken);
        if (resolved.error) {
            return popokError(res, resolved.error.status, resolved.error.code, resolved.error.message);
        }

        const userId = resolved.user._id;
        if (playerId && String(playerId).trim() !== String(userId)) {
            return popokError(res, 403, 'failure', 'playerId does not match externalToken');
        }

        const ref = `popok:${kind}:${txId}`;
        const existing = await WalletTransaction.findOne({ userId, referenceId: ref }).lean();
        if (existing) {
            return popokError(res, 400, 'transaction.already.exists', 'Duplicate transaction');
        }

        const updated = winAmount > 0
            ? await Wallet.findOneAndUpdate(
                  { userId },
                  { $inc: { balance: winAmount } },
                  { new: true }
              )
            : await Wallet.findOne({ userId }).select('balance').lean();

        const extRefNote = externalReferenceId ? ` ref:${String(externalReferenceId).trim()}` : '';
        const tx = await WalletTransaction.create({
            userId,
            type: 'credit',
            amount: winAmount,
            description: `PopOK ${kind}: gameId:${gameId ?? ''}${extRefNote}`,
            referenceId: ref,
        });

        if (winAmount > 0) {
            notifyPlayerWalletBalance(userId, `popok_${kind}`, updated?.balance).catch(() => {});
        }

        return res.status(200).json({
            transactionId: txId,
            externalTrxId: String(tx._id),
            balance: round2(updated?.balance || 0),
        });
    } catch (err) {
        logger.error(`[POPOK] ${kind} failed`, { message: err?.message });
        return popokError(res, 500, 'failure', 'Internal server error');
    }
}

/**
 * POST /api/popok/win
 * Body: { externalToken, playerId, gameId, transactionId, amount, currency }
 * Response: { transactionId, externalTrxId, balance }
 */
export const popokWin = (req, res) => handlePopokCredit(req, res, 'win');

/**
 * POST /api/popok/tournamentWin
 * Body: { externalToken, playerId, gameId, transactionId, amount, currency }
 * Response: { transactionId, externalTrxId, balance }
 */
export const popokTournamentWin = (req, res) => handlePopokCredit(req, res, 'tournamentWin');

/**
 * POST /api/popok/promoWin
 * Body: { externalToken, playerId, gameId, transactionId, externalReferenceId?, amount, currency }
 * Response: { transactionId, externalTrxId, balance }
 */
export const popokPromoWin = (req, res) => handlePopokCredit(req, res, 'promoWin');

/**
 * POST /api/popok/generateNewToken
 * Body: { token, newGameId }
 * Response: { newToken }
 */
export const popokGenerateNewToken = async (req, res) => {
    try {
        const { token, newGameId } = req.body || {};
        const gameId = String(newGameId || '').trim();
        if (!token || !gameId) {
            return popokError(res, 400, 'failure', 'token and newGameId are required');
        }

        const resolved = await resolveSessionByExternalToken(token);
        if (resolved.error) {
            return popokError(res, resolved.error.status, resolved.error.code, resolved.error.message);
        }

        const newToken = crypto.randomBytes(16).toString('hex');
        const sessionId = `popok_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

        await GameSession.create({
            userId: resolved.user._id,
            gameId,
            sessionId,
            providerToken: newToken,
            providerUserId: String(resolved.user._id),
            provider: 'popok',
        });

        return res.status(200).json({ newToken });
    } catch (err) {
        logger.error('[POPOK] generateNewToken failed', { message: err?.message });
        return popokError(res, 500, 'failure', 'Internal server error');
    }
};

/**
 * POST /api/popok/cancel
 * Body: { externalToken, playerId, gameId, transactionId }
 * Response: { transactionId, externalTrxId, balance }
 */
export const popokCancel = async (req, res) => {
    try {
        const { externalToken, playerId, gameId, transactionId } = req.body || {};
        const txId = String(transactionId || '').trim();

        if (!txId) {
            return popokError(res, 400, 'invalid.transaction.id', 'Unexpected transaction id');
        }

        const resolved = await resolveSessionByExternalToken(externalToken);
        if (resolved.error) {
            return popokError(res, resolved.error.status, resolved.error.code, resolved.error.message);
        }

        const userId = resolved.user._id;
        if (playerId && String(playerId).trim() !== String(userId)) {
            return popokError(res, 403, 'failure', 'playerId does not match externalToken');
        }

        const cancelRef = `popok:cancel:${txId}`;
        const existingCancel = await WalletTransaction.findOne({ userId, referenceId: cancelRef }).lean();
        if (existingCancel) {
            return popokError(res, 400, 'transaction.already.cancelled', 'Already cancelled');
        }

        // Prohibited: cannot cancel a transaction already marked as Win
        const existingWin = await WalletTransaction.findOne({
            userId,
            referenceId: {
                $in: [
                    `popok:win:${txId}`,
                    `popok:tournamentWin:${txId}`,
                    `popok:promoWin:${txId}`,
                ],
            },
        }).lean();
        if (existingWin) {
            return popokError(res, 400, 'failure', 'Cannot cancel a transaction already marked as Win');
        }

        const betRef = `popok:bet:${txId}`;
        const originalBet = await WalletTransaction.findOne({
            userId,
            referenceId: betRef,
            type: 'debit',
        }).lean();

        if (!originalBet) {
            return popokError(res, 400, 'invalid.transaction.id', 'Unexpected transaction id');
        }

        const refundAmount = round2(originalBet.amount);

        const updated = refundAmount > 0
            ? await Wallet.findOneAndUpdate(
                  { userId },
                  { $inc: { balance: refundAmount } },
                  { new: true }
              )
            : await Wallet.findOne({ userId }).select('balance').lean();

        const cancelTx = await WalletTransaction.create({
            userId,
            type: 'credit',
            amount: refundAmount,
            description: `PopOK cancel: gameId:${gameId ?? ''}`,
            referenceId: cancelRef,
        });

        if (refundAmount > 0) {
            notifyPlayerWalletBalance(userId, 'popok_cancel', updated?.balance).catch(() => {});
        }

        return res.status(200).json({
            transactionId: txId,
            externalTrxId: String(cancelTx._id),
            balance: round2(updated?.balance || 0),
        });
    } catch (err) {
        logger.error('[POPOK] cancel failed', { message: err?.message });
        return popokError(res, 500, 'failure', 'Internal server error');
    }
};

/**
 * POST /api/popok/free-rounds (Admin)
 * Grants fixed-quantity or value-based free rounds via PopOK Service API (`freeRounds`).
 */
export const popokFreeRounds = async (req, res) => {
    try {
        const result = await grantPopokFreeRounds(req.body || {});
        return res.status(200).json({
            success: true,
            code: result.code ?? 0,
            message: result.message || 'ok',
            data: result.data ?? null,
        });
    } catch (err) {
        logger.error('[POPOK] freeRounds failed', {
            message: err?.message,
            popokCode: err?.popokCode,
        });
        return res.status(err?.status >= 400 ? err.status : 400).json({
            success: false,
            popokCode: err?.popokCode ?? null,
            message: err?.message || 'Failed to grant free rounds',
            data: err?.data ?? null,
        });
    }
};

/**
 * POST /api/popok/free-rounds/cancel (Admin)
 * Cancels a free rounds grant via PopOK Service API (`cancelFreeRounds`).
 */
export const popokCancelFreeRounds = async (req, res) => {
    try {
        const result = await cancelPopokFreeRounds(req.body || {});
        return res.status(200).json({
            success: true,
            code: result.code ?? 0,
            message: result.message || 'ok',
            data: result.data ?? null,
        });
    } catch (err) {
        logger.error('[POPOK] cancelFreeRounds failed', {
            message: err?.message,
            popokCode: err?.popokCode,
        });
        return res.status(err?.status >= 400 ? err.status : 400).json({
            success: false,
            popokCode: err?.popokCode ?? null,
            message: err?.message || 'Failed to cancel free rounds',
            data: err?.data ?? null,
        });
    }
};

/**
 * GET /api/popok/rounds/:roundId?logMonth=0&renderHtml=0 (Admin)
 * Fetches round actions via PopOK Service API (`getGameRound`).
 */
export const popokGetGameRound = async (req, res) => {
    try {
        const roundId = req.params.roundId ?? req.query.roundId;
        const logMonth = req.query.logMonth !== undefined ? Number(req.query.logMonth) : 0;
        const renderHtml = String(req.query.renderHtml || '') === '1' || req.query.renderHtml === 'true';

        const result = await getPopokGameRound({ roundId, logMonth, renderHtml });
        if (renderHtml && typeof result?.raw === 'string') {
            return res.status(200).type('text/html').send(result.raw);
        }
        return res.status(200).json({
            success: true,
            code: result.code ?? 0,
            message: result.message || 'ok',
            data: result.data ?? [],
        });
    } catch (err) {
        logger.error('[POPOK] getGameRound failed', {
            message: err?.message,
            popokCode: err?.popokCode,
        });
        return res.status(err?.status >= 400 ? err.status : 400).json({
            success: false,
            popokCode: err?.popokCode ?? null,
            message: err?.message || 'Failed to fetch round info',
            data: err?.data ?? null,
        });
    }
};

/**
 * GET /api/popok/rounds/:roundId/replay (Admin)
 * Fetches slot round replay link via PopOK Service API (`roundReplayInfo`).
 */
export const popokRoundReplayInfo = async (req, res) => {
    try {
        const roundId = req.params.roundId ?? req.query.roundId;
        const result = await getPopokRoundReplayInfo({ roundId });
        return res.status(200).json({
            success: true,
            code: result.code ?? 0,
            message: result.message || 'ok',
            data: result.data ?? null,
        });
    } catch (err) {
        logger.error('[POPOK] roundReplayInfo failed', {
            message: err?.message,
            popokCode: err?.popokCode,
        });
        return res.status(err?.status >= 400 ? err.status : 400).json({
            success: false,
            popokCode: err?.popokCode ?? null,
            message: err?.message || 'Failed to fetch round replay info',
            data: err?.data ?? null,
        });
    }
};

/**
 * GET /api/popok/transactions/:roundId?date=yyyy-mm-dd (Admin)
 * Fetches single bet transaction reconciliation info (`getTransactionInfo`).
 */
export const popokGetTransactionInfo = async (req, res) => {
    try {
        const roundId = req.params.roundId ?? req.query.roundId;
        const date = req.query.date;
        const result = await getPopokTransactionInfo({ roundId, date });
        return res.status(200).json({
            success: true,
            code: result.code ?? 0,
            message: result.message || 'ok',
            data: result.data ?? null,
        });
    } catch (err) {
        logger.error('[POPOK] getTransactionInfo failed', {
            message: err?.message,
            popokCode: err?.popokCode,
        });
        return res.status(err?.status >= 400 ? err.status : 400).json({
            success: false,
            popokCode: err?.popokCode ?? null,
            message: err?.message || 'Failed to fetch transaction info',
            data: err?.data ?? null,
        });
    }
};
