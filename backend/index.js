import './bootstrapAsyncRoutes.js';
import express from 'express';
import http from 'http';
import dotenv from 'dotenv';
import cron from 'node-cron';
import connectDB, { isDbReady } from './config/db_Connection.js';
import { initAppCache } from './utils/appCache.js';
import { requireDevToolsAccess } from './utils/devToolsGate.js';
import { computeDailyStatsForDate, getYesterdayStatsDateKey } from './utils/computeDailyStats.js';
import marketRoutes from './routes/market/marketRoutes.js';
import adminRoutes from './routes/admin/adminRoutes.js';
import bookieRoutes from './routes/bookie/bookieRoutes.js';
import userRoutes from './routes/user/userRoutes.js';
import betRoutes from './routes/bet/betRoutes.js';
import paymentRoutes from './routes/payment/paymentRoutes.js';
import walletRoutes from './routes/wallet/walletRoutes.js';
import gapWalletRoutes from './routes/wallet.routes.js';
import reportRoutes from './routes/report/reportRoutes.js';
import helpDeskRoutes from './routes/helpDesk/helpDeskRoutes.js';
import dashboardRoutes from './routes/dashboard/dashboardRoutes.js';
import rateRoutes from './routes/rate/rateRoutes.js';
import gameRoutes, { adminGameRoutes } from './routes/game.routes.js';
import popokRoutes from './routes/popok.routes.js';
import orengRoutes from './routes/oreng.routes.js';
import { casinoProviderCallback } from './controllers/game.controller.js';
import bankDetailRoutes from './routes/bankDetail/bankDetailRoutes.js';
import commissionRoutes from './routes/commission/commissionRoutes.js';
import settlementRoutes from './routes/settlement/settlementRoutes.js';
import telecallerRoutes from './routes/telecaller/telecallerRoutes.js';
import callRoutes from './routes/call/callRoutes.js';
import operatorRoutes, {
    operatorServiceRouter,
    operatorUserRootRouter,
} from './routes/operator/operatorRoutes.js';
import { getIceConfigStatus } from './config/iceServers.js';
import { isWebPushConfigured } from './services/callPushService.js';
import { getClientIp } from './utils/activityLogger.js';
import { ensureResultsResetForNewDay } from './utils/resultReset.js';
import Market from './models/market/market.js';
import cors from 'cors';
import compression from 'compression';
import helmet from 'helmet';
import path from 'path';
import { getCorsOptions, logCorsConfig, parseAllowedOrigins } from './config/cors.js';
import { initPlayerSocket } from './socket/playerSocket.js';
import { limitApiConcurrency } from './middleware/dbConcurrency.js';
import { requireDbReady, apiRequestTimeout } from './middleware/apiMiddleware.js';
import { fileURLToPath } from 'url';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();
const app = express();
const PORT = process.env.PORT || 3010;

const isProd = String(process.env.NODE_ENV || '').toLowerCase() === 'production';
const signatureEnabled = String(process.env.GAP_SIGNATURE_ENABLED || 'false').toLowerCase() === 'true';

function validateEnvConfig() {
    const warnings = [];
    const mongoUri = process.env.MONGODB_URI || process.env.MONGO_URI;
    if (!mongoUri) warnings.push('Missing MONGODB_URI (or MONGO_URI)');
    if (!process.env.PORT) warnings.push('PORT not set (using default 3010)');

    if (!process.env.GAP_BASE_URL) warnings.push('Missing GAP_BASE_URL');
    if (!process.env.OPERATOR_ID) warnings.push('Missing OPERATOR_ID');
    if (signatureEnabled) {
        const hasInline = String(process.env.GAP_PUBLIC_KEY || '').trim().length > 0;
        const hasPath = String(process.env.GAP_PUBLIC_KEY_PATH || '').trim().length > 0;
        if (!hasInline && !hasPath) {
            warnings.push('GAP_SIGNATURE_ENABLED=true but GAP_PUBLIC_KEY or GAP_PUBLIC_KEY_PATH is missing');
        }
    }

    const corsOrigins = parseAllowedOrigins();
    if (corsOrigins.length === 0 && isProd) {
        warnings.push('CORS_ORIGINS not set (and no FRONTEND_BASE_URL) — browser API calls may fail');
    }
    for (const o of corsOrigins) {
        if (/localhost:\d{1,2}$/.test(o) || /localhost:517$/.test(o)) {
            warnings.push(`CORS origin looks invalid (typo?): ${o} — did you mean localhost:5173?`);
        }
    }

    const jwtSecret = process.env.JWT_SECRET || '';
    if (isProd && (!jwtSecret || jwtSecret === 'default-secret-change-in-production')) {
        warnings.push('JWT_SECRET is missing or still the default — set a strong secret in production');
    }
    if (isProd && String(process.env.ALLOW_BOOTSTRAP_ADMIN || '').toLowerCase() === 'true') {
        warnings.push('ALLOW_BOOTSTRAP_ADMIN=true in production — disable after initial admin setup');
    }
    if (isProd && String(process.env.GAP_LOOKUP_SECRET || '').trim()) {
        warnings.push('GAP_LOOKUP_SECRET is set but x-gap-secret bypass is disabled in production (admin JWT required)');
    }

    if (warnings.length > 0) {
        const level = isProd ? '[WARN][PROD]' : '[WARN]';
        for (const w of warnings) console.warn(`${level} ${w}`);
    }
}

validateEnvConfig();
logCorsConfig({ isProd });

app.set('trust proxy', 1);
app.set('etag', false);

app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: false,
}));
app.use(cors(getCorsOptions({ isProd })));
app.use(compression({
  threshold: 1024,
  filter: (req, res) => {
    if (String(req.originalUrl || '').includes('/markets/live-updates')
      || String(req.originalUrl || '').includes('/markets/revision')) {
      return false;
    }
    return compression.filter(req, res);
  },
}));
app.use(express.json({
    limit: '100kb',
    verify: (req, _res, buf) => {
        const url = String(req.originalUrl || '');
        if (url.startsWith('/api/popok') || url.startsWith('/api/v1/popok')) {
            req.rawBody = buf.toString('utf8');
        }
    },
}));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(limitApiConcurrency);

// ── Chimera Hub request spy ────────────────────────────────────────────────
// Logs EVERY request from the provider IP so we can see exactly what
// path/method they call for balance/credit callbacks.
const CHIMERA_IP = '144.48.177.154';
app.use((req, res, next) => {
    const ip = req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.ip || '';
    if (String(ip).includes(CHIMERA_IP)) {
        import('mongoose').then(({ default: mongoose }) => {
            mongoose.connection.collection('chimera_requests').insertOne({
                timestamp: new Date(),
                method: req.method,
                path: req.originalUrl,
                headers: req.headers,
                body: req.body,
                query: req.query,
            }).catch(() => {});
        }).catch(() => {});
        console.log(`[CHIMERA-SPY] ${req.method} ${req.originalUrl} | body:${JSON.stringify(req.body)}`);
    }
    next();
});
// ─────────────────────────────────────────────────────────────────────────────


// Serve uploaded files
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Serve downloadable files (e.g. APK) from public folder at /downloads
const publicDir = path.join(__dirname, 'public');
app.use('/downloads', express.static(publicDir));
app.get('/downloads/myapp.apk', (req, res) => {
  const filePath = path.join(publicDir, 'myapp.apk');
  res.download(filePath, 'myapp.apk', (err) => {
    if (err && !res.headersSent) res.status(404).send('File not found');
  });
});

app.get('/', (req, res) => {
    res.send('Hello World!');
});

app.get('/health', (req, res) => {
    const ready = isDbReady();
    return res.status(ready ? 200 : 503).json({
        success: ready,
        status: ready ? 'ok' : 'degraded',
        service: 'games-backend',
        dbReady: ready,
        timestamp: new Date().toISOString(),
    });
});

app.get('/test-ip', requireDevToolsAccess, (req, res) => {
    res.json({
        'req.ip': req.ip ?? null,
        'req.headers[\'x-forwarded-for\']': req.headers['x-forwarded-for'] ?? null,
        getClientIp: getClientIp(req),
    });
});

app.get('/test-reset', requireDevToolsAccess, async (req, res) => {
    const now = new Date();
    const istTime = now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

    try {
        await ensureResultsResetForNewDay(Market);
        res.json({
            success: true,
            message: 'Market reset executed successfully',
            timestamp: now.toISOString(),
            istTime: istTime
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

app.use('/api', requireDbReady);
app.use('/api', apiRequestTimeout());

// Operator callbacks (PotLudo, Teen Patti) — APP_OPERATOR_BASE_URL=https://api.aakda.in
// GET  /service/user/detail (+ header token)
// POST /service/operator/user/balance/v2 (+ header token)
// POST /operator/user/login (optional)
app.use('/operator', requireDbReady, apiRequestTimeout(), operatorRoutes);
app.use('/service', requireDbReady, apiRequestTimeout(), operatorServiceRouter);
app.use('/user', requireDbReady, apiRequestTimeout(), operatorUserRootRouter);
app.use('/api/operator', requireDbReady, apiRequestTimeout(), operatorRoutes);
app.use('/api/service', requireDbReady, apiRequestTimeout(), operatorServiceRouter);
app.use('/api/v1/operator', operatorRoutes);
app.use('/api/v1/service', operatorServiceRouter);

app.use('/api/v1/markets', marketRoutes);
app.use('/api/v1/admin', adminRoutes);
app.use('/api/v1/bookie', bookieRoutes);
app.use('/api/v1/users', userRoutes);
app.use('/api/v1/bets', betRoutes);
app.use('/api/v1/payments', paymentRoutes);
app.use('/api/v1/wallet', walletRoutes);
app.use('/api/wallet', gapWalletRoutes);
app.use('/api/game', gameRoutes);
app.use('/api/v1/game', gameRoutes);
app.use('/api/popok', popokRoutes);
app.use('/api/v1/popok', popokRoutes);
app.use('/api/oreng', orengRoutes);
app.use('/api/v1/oreng', orengRoutes);

// ── Chimera Hub callback aliases ──────────────────────────────────────────
// Chimera Hub was given https://api.aakda.in as base URL.
// They may append any of these standard paths for wallet callbacks.
// All routes below forward to the same casinoProviderCallback handler.
const CHIMERA_CB_PATHS = [
    '/callback',
    '/wallet',
    '/wallet/callback',
    '/balance',
    '/credit',
    '/debit',
    '/casino/callback',
    '/game/callback',
    '/provider/callback',
    '/api/callback',
    '/api/balance',
    '/api/credit',
    '/api/debit',
];
for (const p of CHIMERA_CB_PATHS) {
    app.post(p, casinoProviderCallback);
}
// ─────────────────────────────────────────────────────────────────────────────

app.use('/api/admin/game', adminGameRoutes);
app.use('/api/v1/admin/game', adminGameRoutes);
app.use('/api/v1/reports', reportRoutes);
app.use('/api/v1/help-desk', helpDeskRoutes);
app.use('/api/v1/dashboard', dashboardRoutes);
app.use('/api/v1/rates', rateRoutes);
app.use('/api/v1/bank-details', bankDetailRoutes);
app.use('/api/v1/commission', commissionRoutes);
app.use('/api/v1/settlements', settlementRoutes);
app.use('/api/v1/telecaller', telecallerRoutes);
app.use('/api/v1/call', callRoutes);

app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    if (!res.headersSent) {
        res.status(500).json({
            success: false,
            message: isProd ? 'Internal server error' : (err.message || 'Internal server error'),
        });
    }
});

cron.schedule('30 18 * * *', async () => {
    try {
        await ensureResultsResetForNewDay(Market);
    } catch (error) {
        console.error('[CRON] Market reset job failed:', error.message);
    }
}, {
    timezone: 'UTC',
});

cron.schedule('45 18 * * *', async () => {
    try {
        const dateKey = getYesterdayStatsDateKey();
        await computeDailyStatsForDate(dateKey);
        console.log(`[CRON] Daily stats computed for IST day ${dateKey}`);
    } catch (error) {
        console.error('[CRON] Daily stats job failed:', error.message);
    }
}, {
    timezone: 'UTC',
});

process.on('unhandledRejection', (reason) => {
    console.error('[process] unhandledRejection:', reason);
});

process.on('uncaughtException', (err) => {
    console.error('[process] uncaughtException:', err?.message || err);
});

async function startServer() {
    try {
        await connectDB();
        await initAppCache();

        const httpServer = http.createServer(app);
        httpServer.requestTimeout = 120000;
        httpServer.headersTimeout = 65000;
        httpServer.keepAliveTimeout = 60000;
        initPlayerSocket(httpServer, { isProd });
        httpServer.listen(PORT, () => {
            console.log(`Server is running on port ${PORT}`);
            getIceConfigStatus().then((ice) => {
                if (ice.turnConfigured) {
                    console.log(`[ice] WebRTC TURN ready (source: ${ice.source}) — cross-network calls enabled`);
                } else {
                    console.warn(
                        '[ice] TURN not configured — calls fail on different internet. '
                        + 'Self-host coturn: backend/turn-server/README.md — then npm run check-turn',
                    );
                }
            }).catch((err) => console.warn('[ice] config check failed:', err.message));
            if (isWebPushConfigured()) {
                console.log('[push] Web Push (VAPID) ready — incoming call notifications without Firebase');
            } else {
                console.warn('[push] WEB_PUSH_VAPID_* not set — run: node scripts/generateVapidKeys.js');
            }
        });
    } catch (error) {
        console.error('Failed to start server:', error?.message || error);
        process.exit(1);
    }
}

startServer();
