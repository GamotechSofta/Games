import crypto from 'crypto';
import mongoose from 'mongoose';
import User from '../models/user/user.js';
import { Wallet, WalletTransaction } from '../models/wallet/wallet.js';
import GameSession from '../models/gameSession.model.js';
import { verifyOperatorUserToken } from '../utils/jwt.js';
import { notifyPlayerWalletBalance } from '../utils/playerWalletNotify.js';
import logger from '../utils/logger.js';
import {
    ORENG_OP_TYPES,
    buildOrengLaunchUrl,
    createOrengToken,
    getOrengConfig,
    getOrengGameInfoById,
    getOrengGameList,
} from '../services/orengProvider.service.js';

const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(String(id || ''));
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const DEFAULT_CLOSE_URL = () =>
    `${String(process.env.FRONTEND_BASE_URL || 'https://www.aakda.in').replace(/\/+$/, '')}/oreng-games`;

function safeEqual(a, b) {
    const x = Buffer.from(String(a || ''));
    const y = Buffer.from(String(b || ''));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function resolveDisplayName(user) {
    const username = String(user?.username || '').trim();
    if (username) return username;
    const composed = [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim();
    if (composed) return composed;
    const name = String(user?.name || '').trim();
    if (name) return name;
    const phone = String(user?.phone || '').trim();
    if (phone) return `Player_${phone.slice(-4)}`;
    return 'Player';
}

function resolveLaunchUserId(req) {
    const auth = String(req.headers.authorization || '');
    if (auth.toLowerCase().startsWith('bearer ')) {
        const token = auth.slice(7).trim();
        const decoded = verifyOperatorUserToken(token);
        if (decoded?.id) return String(decoded.id);
    }
    return String(req.body?.userId || '').trim();
}

async function getOrCreateWallet(userId, fallbackBalance = 0) {
    let wallet = await Wallet.findOne({ userId }).select('balance').lean();
    if (!wallet) {
        const created = await Wallet.create({
            userId,
            balance: Math.max(0, round2(fallbackBalance || 0)),
        });
        wallet = { balance: round2(created.balance || 0) };
    }
    return wallet;
}

async function resolveCallbackUserId({ token, userId, extsess }) {
    if (token) {
        const session = await GameSession.findOne({
            providerToken: String(token).trim(),
            provider: 'oreng',
        })
            .select('userId')
            .lean();
        if (session?.userId) return String(session.userId);

        const anySession = await GameSession.findOne({
            providerToken: String(token).trim(),
        })
            .select('userId')
            .lean();
        if (anySession?.userId) return String(anySession.userId);
    }

    if (extsess) {
        const extSession = await GameSession.findOne({
            sessionId: String(extsess).trim(),
            provider: 'oreng',
        })
            .select('userId')
            .lean();
        if (extSession?.userId) return String(extSession.userId);
    }

    if (userId && isValidObjectId(userId)) {
        return String(userId).trim();
    }

    return null;
}

/**
 * GET /api/oreng/health
 */
export const orengHealth = (_req, res) => {
    try {
        const cfg = getOrengConfig();
        return res.status(200).json({
            success: true,
            status: 'oreng-api-configured',
            partnerCode: cfg.partnerCode,
            endpointUrl: cfg.endpointUrl,
            launcherOrigin: cfg.launcherOrigin,
            callbackUrl: cfg.callbackUrl,
            defaultCurrency: cfg.defaultCurrency,
        });
    } catch (err) {
        return res.status(200).json({
            success: false,
            status: 'oreng-api-unconfigured',
            message: err.message,
        });
    }
};

/**
 * GET /api/oreng/games
 * Proxies Oreng Games List (opType 1071).
 */
export const orengGameList = async (req, res) => {
    try {
        const currency = req.query?.currency ? String(req.query.currency).trim().toUpperCase() : '';
        const providerFilter = req.query?.provider ? String(req.query.provider).trim().toLowerCase() : '';

        const { games: rawGames } = await getOrengGameList({
            currency: currency && currency !== 'ALL' ? currency : undefined,
        });

        let games = rawGames.map((g, idx) => {
            const id = String(g?.id ?? g?.gid ?? g?.gameId ?? idx).trim();
            const media = String(g?.media || g?.thumbnail || g?.image || '').trim();
            const provider = String(g?.provider || 'Oreng').trim();
            return {
                ...g,
                id,
                gid: id,
                gameId: id,
                name: String(g?.name || g?.title || `Game #${id}`).trim(),
                media,
                thumbnail: media,
                provider,
                device: Array.isArray(g?.device) ? g.device : [],
                currencies: Array.isArray(g?.currencies) ? g.currencies : [],
            };
        });

        if (providerFilter) {
            games = games.filter((g) => g.provider.toLowerCase().includes(providerFilter));
        }

        const total = games.length;
        const parsedLimit = Number.parseInt(String(req.query?.limit || ''), 10);
        const parsedPage = Number.parseInt(String(req.query?.page || ''), 10);
        if (Number.isFinite(parsedLimit) && parsedLimit > 0) {
            const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
            const start = (page - 1) * parsedLimit;
            games = games.slice(start, start + parsedLimit);
        }

        return res.status(200).json({
            success: true,
            provider: 'oreng',
            currency: currency || 'ALL',
            total,
            games,
            data: games,
        });
    } catch (error) {
        logger.error('[ORENG] gameList failed', {
            message: error?.message,
            status: error?.status,
        });
        return res.status(error?.status && error.status >= 400 ? error.status : 502).json({
            success: false,
            message: error?.message || 'Failed to load Oreng games',
        });
    }
};

/**
 * POST /api/oreng/launch
 * Auth: Bearer user token
 * Body: { gid | gameId | gameCode, currency?, lang?, closeUrl? }
 *
 * Step 1: POST operations.oreng.in/<partner_code> (opType "1050") -> session token
 * Step 2: Save GameSession (provider: 'oreng')
 * Step 3: Build https://operations.oreng.in/<partner_code>/launch/<gid>/<token>?extsess=<sessionId>&lang=<lang>
 */
export const orengLaunchGame = async (req, res) => {
    try {
        const { gid, gameId, gameCode, currency, lang, closeUrl, close_url } = req.body || {};
        const userId = resolveLaunchUserId(req);
        const resolvedGid = String(gid ?? gameId ?? gameCode ?? '').trim();

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: 'Authorization token is required',
            });
        }
        if (!resolvedGid) {
            return res.status(400).json({
                success: false,
                message: 'Game ID (gid) is required',
            });
        }
        if (!isValidObjectId(userId)) {
            return res.status(400).json({
                success: false,
                message: 'Invalid user',
            });
        }

        const user = await User.findById(userId)
            .select('_id username phone firstName lastName name +balance isActive')
            .lean();
        if (!user) {
            return res.status(404).json({
                success: false,
                message: 'User not found',
            });
        }
        if (user.isActive === false) {
            return res.status(403).json({
                success: false,
                message: 'Account suspended',
            });
        }

        // Ensure wallet exists before provider sends opType 2051 balance check
        await getOrCreateWallet(user._id, user.balance);

        const cfg = getOrengConfig();
        const username = resolveDisplayName(user);
        const resolvedCurrency = String(currency || cfg.defaultCurrency || 'INR').trim().toUpperCase();
        const resolvedLang = String(lang || cfg.defaultLang || 'en').trim().toLowerCase();
        const resolvedCloseUrl = String(closeUrl || close_url || DEFAULT_CLOSE_URL()).trim();

        const { token: providerToken, raw: authRes } = await createOrengToken({
            username,
            userId: String(user._id),
            currency: resolvedCurrency,
            closeUrl: resolvedCloseUrl,
            callbackUrl: cfg.callbackUrl,
            lang: resolvedLang,
        });

        const sessionId = `oreng_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        const launchUrl = buildOrengLaunchUrl(resolvedGid, providerToken, {
            extsess: sessionId,
            lang: resolvedLang,
        });

        await GameSession.create({
            userId: user._id,
            gameId: resolvedGid,
            sessionId,
            providerToken,
            providerUserId: String(user._id),
            launchUrl,
            provider: 'oreng',
            rawResponse: authRes,
        });

        logger.info('[ORENG] game launched', {
            userId: String(user._id),
            gid: resolvedGid,
            sessionId,
            currency: resolvedCurrency,
        });

        return res.status(200).json({
            success: true,
            provider: 'oreng',
            launchUrl,
            sessionId,
            message: 'Game launch successful',
        });
    } catch (error) {
        logger.error('[ORENG] launch failed', {
            message: error?.message,
            status: error?.status,
        });
        return res.status(502).json({
            success: false,
            message: error?.message || 'Failed to launch Oreng game',
        });
    }
};

/**
 * POST /api/oreng/callback
 * Seamless wallet callback invoked by Oreng (operations.oreng.in):
 *  - Header: Api-Key (must match ORENG_API_KEY)
 *  - opType 2051: Balance lookup
 *  - opType 2052: Credit Transfer (bet / win / refund)
 */
export const orengCallback = async (req, res) => {
    try {
        // Best-effort audit log for incoming provider callbacks
        try {
            await mongoose.connection.collection('oreng_provider_logs').insertOne({
                timestamp: new Date(),
                method: req.method,
                path: req.originalUrl,
                headers: {
                    'content-type': req.headers['content-type'],
                    'user-agent': req.headers['user-agent'],
                    'x-forwarded-for': req.headers['x-forwarded-for'],
                    'has-api-key': Boolean(req.headers['api-key']),
                },
                body: req.body,
            });
        } catch {
            // ignore logging failures
        }

        const expectedApiKey = String(process.env.ORENG_API_KEY || '').trim();
        const incomingApiKey = String(req.headers['api-key'] || '').trim();
        if (!expectedApiKey || !safeEqual(incomingApiKey, expectedApiKey)) {
            return res.status(401).json({ status: false, message: 'Invalid Api-Key' });
        }

        const body = req.body || {};
        const op = Number(body.opType);

        // ── opType 2051: Balance ───────────────────────────────────────────────
        if (op === ORENG_OP_TYPES.BALANCE) {
            const userId = await resolveCallbackUserId({
                token: body.token,
                userId: body.user_id,
                extsess: body.extsess,
            });
            if (!userId) {
                return res.status(400).json({ status: false, message: 'Invalid token or user_id' });
            }

            const user = await User.findById(userId).select('_id +balance isActive').lean();
            if (!user) {
                return res.status(404).json({ status: false, message: 'User not found' });
            }
            if (user.isActive === false) {
                return res.status(403).json({ status: false, message: 'Account suspended' });
            }

            const wallet = await getOrCreateWallet(user._id, user.balance);
            const balance = round2(wallet?.balance || 0);

            return res.status(200).json({
                status: true,
                message: balance,
            });
        }

        // ── opType 2052: Credit Transfer ───────────────────────────────────────
        if (op === ORENG_OP_TYPES.CREDIT_TRANSFER) {
            const {
                token,
                user_id: providerUserId,
                tranid,
                ttype,
                gid,
                game_type: gameTypeRaw,
                roundid,
                extsess,
            } = body;

            const bet = round2(body.bet ?? 0);
            const win = round2(body.win ?? 0);
            const cleanTranId = tranid != null ? String(tranid).trim() : '';

            if (
                !cleanTranId ||
                (!token && !providerUserId && !extsess) ||
                bet < 0 ||
                win < 0 ||
                !Number.isFinite(bet + win)
            ) {
                return res.status(400).json({
                    status: false,
                    message: 'Invalid token, tranid, bet or win',
                });
            }

            const userId = await resolveCallbackUserId({
                token,
                userId: providerUserId,
                extsess,
            });
            if (!userId) {
                return res.status(404).json({ status: false, message: 'Invalid token or user' });
            }

            const user = await User.findById(userId).select('_id +balance isActive').lean();
            if (!user) {
                return res.status(404).json({ status: false, message: 'User not found' });
            }
            if (user.isActive === false) {
                return res.status(403).json({ status: false, message: 'Account suspended' });
            }

            await getOrCreateWallet(user._id, user.balance);

            const ref = `oreng:${cleanTranId}`;
            const returnCurrentBalance = async () => {
                const w = await Wallet.findOne({ userId: user._id }).select('balance').lean();
                return res.status(200).json({
                    status: true,
                    message: round2(w?.balance || 0),
                });
            };

            // Idempotency: provider retries with the same tranid must return current balance
            if (await WalletTransaction.exists({ userId: user._id, referenceId: ref })) {
                return returnCurrentBalance();
            }

            const txType = Number(ttype ?? 1);
            const gameType = String(gameTypeRaw || '').trim().toLowerCase();
            const isRefund = txType === 2 || gameType === 'refund';

            // Normal play (ttype 1): net = win - bet
            // Refund (ttype 2): always credits back (uses win if provided, else bet)
            const refundAmount = isRefund ? round2(win > 0 ? win : bet) : 0;
            const net = isRefund ? refundAmount : round2(win - bet);

            const updated = await Wallet.findOneAndUpdate(
                net < 0 ? { userId: user._id, balance: { $gte: -net } } : { userId: user._id },
                { $inc: { balance: net } },
                { new: true }
            );
            if (!updated) {
                return res.status(200).json({ status: false, message: 'Insufficient funds' });
            }

            let gameInfo = null;
            try {
                if (gid != null && gid !== '') {
                    gameInfo = await getOrengGameInfoById(gid);
                }
            } catch {
                // ignore game metadata lookup failures
            }

            const gameName = gameInfo?.name || '';
            const labelType = gameType || 'spin';
            const roundSuffix = roundid ? ` round:${roundid}` : '';
            const meta = gameName
                ? `${gameName} (${labelType}) gid:${gid ?? ''}${roundSuffix}`
                : `${labelType} gid:${gid ?? ''}${roundSuffix}`;

            const txs = [];
            if (isRefund) {
                txs.push({
                    userId: user._id,
                    type: 'credit',
                    amount: refundAmount,
                    description: `Oreng refund: ${meta}`,
                    referenceId: ref,
                });
            } else {
                if (bet > 0) {
                    txs.push({
                        userId: user._id,
                        type: 'debit',
                        amount: bet,
                        description: `Oreng bet: ${meta}`,
                        referenceId: ref,
                    });
                }
                if (win > 0) {
                    txs.push({
                        userId: user._id,
                        type: 'credit',
                        amount: win,
                        description: `Oreng win: ${meta}`,
                        referenceId: ref,
                    });
                }
                if (txs.length === 0) {
                    txs.push({
                        userId: user._id,
                        type: 'credit',
                        amount: 0,
                        description: `Oreng round: ${meta}`,
                        referenceId: ref,
                    });
                }
            }

            await WalletTransaction.insertMany(txs);

            const newBalance = round2(updated.balance);
            notifyPlayerWalletBalance(user._id, 'oreng_credit_transfer', newBalance).catch(() => {});

            return res.status(200).json({
                status: true,
                message: newBalance,
            });
        }

        return res.status(400).json({
            status: false,
            message: `Unsupported opType ${body.opType}`,
        });
    } catch (error) {
        logger.error('[ORENG] callback failed', { message: error?.message });
        return res.status(500).json({
            status: false,
            message: error?.message || 'Internal error',
        });
    }
};

export default {
    orengHealth,
    orengGameList,
    orengLaunchGame,
    orengCallback,
};
