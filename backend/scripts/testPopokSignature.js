import assert from 'assert';
import crypto from 'crypto';
import dotenv from 'dotenv';
import popokRoutes from '../routes/popok.routes.js';
import { verifyPopokCallbackSignature } from '../controllers/popok.controller.js';
import {
    buildPopokHash,
    formatPopokTime,
    getPopokGameList,
    serializePopokData,
} from '../services/popokGaming.service.js';

dotenv.config();

const SAMPLE_KEY = 'utj3Gfrr0W';
const SAMPLE_TIME = '28-11-2026 11:47:24';

// 1. Time format dd-mm-yyyy hh:mm:ss
const formatted = formatPopokTime(new Date(2026, 10, 28, 11, 47, 24));
assert.strictEqual(formatted, SAMPLE_TIME, `Expected ${SAMPLE_TIME}, got ${formatted}`);

// 2. Serialization keeps slashes unescaped and escapes non-ASCII as \uXXXX
const serialized = serializePopokData({
    url: 'https://aakda.in/games',
    label: 'Café',
});
assert.strictEqual(
    serialized,
    '{"url":"https://aakda.in/games","label":"Caf\\u00e9"}',
    `Unexpected serialization: ${serialized}`
);

// 3. Hash without data: sha256(privateKey + time)
const noDataHash = buildPopokHash({ privateKey: SAMPLE_KEY, time: SAMPLE_TIME });
const expectedNoData = crypto
    .createHash('sha256')
    .update(`${SAMPLE_KEY}${SAMPLE_TIME}`, 'utf8')
    .digest('hex');
assert.strictEqual(noDataHash, expectedNoData);
assert.match(noDataHash, /^[0-9a-f]{64}$/);

// 4. Hash with data: sha256(privateKey + time + json(data))
const sampleData = { gameId: 101, exitUrl: 'https://aakda.in/games' };
const withDataHash = buildPopokHash({
    privateKey: SAMPLE_KEY,
    time: SAMPLE_TIME,
    data: sampleData,
});
const expectedWithData = crypto
    .createHash('sha256')
    .update(`${SAMPLE_KEY}${SAMPLE_TIME}{"gameId":101,"exitUrl":"https://aakda.in/games"}`, 'utf8')
    .digest('hex');
assert.strictEqual(withDataHash, expectedWithData);

// 5. Exact doc reference test vector from Get Launcher URL page
const docData = {
    gameMode: 'real',
    gameId: '1',
    lang: 'en',
    token: '80bfefc4344e78f7dc13745c0efe5',
    playerId: '24429392',
    currency: 'EUR',
    country: 'GB',
    ip: '203.0.113.10',
    exitURL: 'https://example.com/lobby',
};
const docHash = buildPopokHash({
    privateKey: SAMPLE_KEY,
    time: SAMPLE_TIME,
    data: docData,
});
assert.strictEqual(
    docHash,
    '49e5a0e2c926ecd28fdf9c5e79d01de234864a35bfa7af150941d520894367e5',
    `Doc reference hash mismatch: got ${docHash}`
);

// 6. Exact Partner Callback /bet hash vector with X-Request-Time
const partnerKey = 'dLiEcrauvU7NfLNXqbHRh8ebdLsWMevJ8CjRd7GJRc';
const requestTime = '2026-04-13T08:51:05Z';
const betBody = {
    externalToken: '2KsY41SY1jZRbYKPaqLWdbIhc9xsSgVK40FLEmbi8h',
    playerId: '12345678',
    gameId: '5',
    transactionId: '1234',
    amount: 200.05,
    currency: 'USD',
};
const callbackHash = crypto
    .createHash('sha256')
    .update(`${partnerKey}${requestTime}${serializePopokData(betBody)}`, 'utf8')
    .digest('hex');
assert.strictEqual(
    callbackHash,
    '50bfd17973cfb345df64c831944737f464563999ef7039dd7c07dcf1ec02a1d7',
    `Callback hash mismatch: got ${callbackHash}`
);

// 7. Exact doc reference test vector for freeRounds
const freeRoundsTime = '28-11-2026 11:03:04';
const freeRoundsData = {
    playerId: '24429392',
    externalReferenceId: '41d5-ae4a-48a83e6321a0',
    freeRoundValidity: '13-12-2026 11:04:04',
    numberOfFreeRounds: 40,
    betLevel: 0,
    gameIds: ['2', '28'],
};
const freeRoundsHash = buildPopokHash({
    privateKey: SAMPLE_KEY,
    time: freeRoundsTime,
    data: freeRoundsData,
});
assert.strictEqual(
    freeRoundsHash,
    '4251a9ae3db237726e550edcfb3f721d5be72bb7887677f165a31ebca94db829',
    `freeRounds hash mismatch: got ${freeRoundsHash}`
);

// 8. Exact doc reference test vector for freeRounds by bet
const freeRoundsByBetData = {
    playerId: '24429392',
    externalReferenceId: '41d5-ae4a-48a83e6321a0',
    freeRoundValidity: '13-12-2026 11:04:04',
    numberOfFreeRounds: 40,
    amount: 0.1,
    currency: 'EUR',
    gameIds: ['2'],
};
const freeRoundsByBetHash = buildPopokHash({
    privateKey: SAMPLE_KEY,
    time: freeRoundsTime,
    data: freeRoundsByBetData,
});
assert.strictEqual(
    freeRoundsByBetHash,
    '85a837ea93738a87553f129a50d6de6c91a074aa896c74163be6595c9318853d',
    `freeRounds by bet hash mismatch: got ${freeRoundsByBetHash}`
);

// 9. Exact doc reference test vector for cancelFreeRounds
const cancelFreeRoundsHash = buildPopokHash({
    privateKey: SAMPLE_KEY,
    time: freeRoundsTime,
    data: {
        playerId: '24429392',
        externalReferenceId: '41d5-ae4a-48a83e6321a0',
    },
});
assert.strictEqual(
    cancelFreeRoundsHash,
    'ba18ea5e36f462418bd5ddb83d15a8e8f86c7893d5091adc39e80cbf766697fc',
    `cancelFreeRounds hash mismatch: got ${cancelFreeRoundsHash}`
);

// 10. Exact doc reference test vector for getGameRound
const roundInfoHash = buildPopokHash({
    privateKey: SAMPLE_KEY,
    time: freeRoundsTime,
    data: {
        roundId: 27731,
        logMonth: 0,
    },
});
assert.strictEqual(
    roundInfoHash,
    'cc7c9a52b640974004cb1161b3e4f103bf0d4abcde267f768f612357ecef850b',
    `getGameRound hash mismatch: got ${roundInfoHash}`
);

// 11. Exact doc reference test vector for roundReplayInfo
const replayHash = buildPopokHash({
    privateKey: SAMPLE_KEY,
    time: '11-07-2025 16:14:22',
    data: { roundId: 14134636304 },
});
assert.strictEqual(
    replayHash,
    '162fa50ecd51c929e5bddf8eaf64b5a8056e12cb51888f196981bb2bab2bee35',
    `roundReplayInfo hash mismatch: got ${replayHash}`
);

// 12. Exact doc reference test vector for getTransactionInfo
const txInfoHash = buildPopokHash({
    privateKey: SAMPLE_KEY,
    time: '11-07-2025 16:14:22',
    data: {
        roundId: 14136562241,
        date: '2025-07-11',
    },
});
assert.strictEqual(
    txInfoHash,
    '936acd1a170003f95a6a30d62ab8da6db0ba0e252d3bba1f5b893944f1b10891',
    `getTransactionInfo hash mismatch: got ${txInfoHash}`
);

console.log('[OK] PopOK signature & serialization checks passed.');
console.log('  sample no-data hash :', noDataHash);
console.log('  sample with-data hash:', withDataHash);
console.log('  doc getLauncherURL   :', docHash);
console.log('  doc callback /bet    :', callbackHash);
console.log('  doc freeRounds       :', freeRoundsHash);
console.log('  doc freeRounds by bet:', freeRoundsByBetHash);
console.log('  doc cancelFreeRounds :', cancelFreeRoundsHash);
console.log('  doc getGameRound     :', roundInfoHash);
console.log('  doc roundReplayInfo  :', replayHash);
console.log('  doc getTransactionInf:', txInfoHash);

// 13. Verify all 17 PopOK routes are registered
const registeredRoutes = popokRoutes.stack
    .filter((l) => l.route)
    .map((l) => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`);

const expectedRoutes = [
    'GET /health',
    'GET /games',
    'GET /currencies',
    'POST /launch',
    'POST /service',
    'POST /free-rounds',
    'POST /free-rounds/cancel',
    'GET /rounds/:roundId',
    'GET /rounds/:roundId/replay',
    'GET /transactions/:roundId',
    'POST /playerInfo',
    'POST /bet',
    'POST /win',
    'POST /cancel',
    'POST /tournamentWin',
    'POST /promoWin',
    'POST /generateNewToken',
];
for (const r of expectedRoutes) {
    assert(registeredRoutes.includes(r), `Missing PopOK route: ${r}`);
}

// 14. Verify verifyPopokCallbackSignature middleware (valid, invalid, missing)
const prevPartnerKey = process.env.POPOK_PARTNER_PRIVATE_KEY;
const prevForce = process.env.POPOK_CALLBACK_SIGNATURE_ENABLED;
process.env.POPOK_PARTNER_PRIVATE_KEY = partnerKey;
process.env.POPOK_CALLBACK_SIGNATURE_ENABLED = 'true';

const mkRes = () => {
    const out = { statusCode: 200, body: null };
    return {
        out,
        status(c) {
            out.statusCode = c;
            return this;
        },
        json(b) {
            out.body = b;
            return this;
        },
    };
};

let validNext = false;
verifyPopokCallbackSignature(
    {
        originalUrl: '/api/popok/bet',
        rawBody: JSON.stringify(betBody),
        body: betBody,
        get: (h) => ({ 'x-request-sign': callbackHash, 'x-request-time': requestTime }[h.toLowerCase()] || ''),
    },
    mkRes(),
    () => {
        validNext = true;
    }
);
assert.strictEqual(validNext, true, 'Expected next() on valid X-Request-Sign');

const badRes = mkRes();
let badNext = false;
verifyPopokCallbackSignature(
    {
        originalUrl: '/api/popok/bet',
        rawBody: JSON.stringify(betBody),
        body: betBody,
        get: (h) => ({ 'x-request-sign': '0'.repeat(64), 'x-request-time': requestTime }[h.toLowerCase()] || ''),
    },
    badRes,
    () => {
        badNext = true;
    }
);
assert.strictEqual(badNext, false);
assert.strictEqual(badRes.out.statusCode, 401);
assert.strictEqual(badRes.out.body.code, 'failure');

const missRes = mkRes();
verifyPopokCallbackSignature(
    {
        originalUrl: '/api/popok/bet',
        rawBody: JSON.stringify(betBody),
        body: betBody,
        get: () => '',
    },
    missRes,
    () => {}
);
assert.strictEqual(missRes.out.statusCode, 401);
assert.strictEqual(missRes.out.body.code, 'failure');

process.env.POPOK_PARTNER_PRIVATE_KEY = prevPartnerKey ?? '';
process.env.POPOK_CALLBACK_SIGNATURE_ENABLED = prevForce ?? '';
console.log('[OK] All 17 PopOK routes and callback signature middleware checks passed.');

if (process.argv.includes('--live')) {
    console.log('[LIVE] Calling PopOK gameList...');
    getPopokGameList()
        .then((res) => {
            console.log('[LIVE OK] code:', res?.code, 'message:', res?.message);
        })
        .catch((err) => {
            console.error('[LIVE ERR]', err.message, err.popokCode ?? '', err.data ?? '');
            process.exitCode = 1;
        });
}
