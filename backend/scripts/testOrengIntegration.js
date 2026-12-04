import assert from 'assert';
import crypto from 'crypto';
import {
    ORENG_OP_TYPES,
    buildOrengLaunchUrl,
    buildOrengMd5,
    getOrengConfig,
} from '../services/orengProvider.service.js';

// Backup & set deterministic test env
const origEnv = {
    ORENG_PARTNER_CODE: process.env.ORENG_PARTNER_CODE,
    ORENG_API_KEY: process.env.ORENG_API_KEY,
    ORENG_BASE_URL: process.env.ORENG_BASE_URL,
    ORENG_HOST: process.env.ORENG_HOST,
    ORENG_LAUNCHER_URL: process.env.ORENG_LAUNCHER_URL,
    ORENG_CALLBACK_URL: process.env.ORENG_CALLBACK_URL,
};

try {
    process.env.ORENG_PARTNER_CODE = 'alpha-test';
    process.env.ORENG_API_KEY = 'TEST_PRIVATE_KEY';
    process.env.ORENG_BASE_URL = 'https://operations.oreng.in';
    process.env.ORENG_HOST = 'operations.oreng.in';
    process.env.ORENG_LAUNCHER_URL = 'https://operations.oreng.in';
    process.env.ORENG_CALLBACK_URL = 'https://api.aakda.in/api/oreng/callback';

    // 1. Config resolution
    const cfg = getOrengConfig();
    assert.strictEqual(cfg.endpointUrl, 'https://operations.oreng.in/alpha-test');
    assert.strictEqual(cfg.launcherOrigin, 'https://operations.oreng.in');
    assert.strictEqual(cfg.host, 'operations.oreng.in');
    assert.strictEqual(cfg.callbackUrl, 'https://api.aakda.in/api/oreng/callback');

    // Also verify no partner_code duplication when ORENG_BASE_URL already includes it
    process.env.ORENG_BASE_URL = 'https://operations.oreng.in/alpha-test/';
    assert.strictEqual(getOrengConfig().endpointUrl, 'https://operations.oreng.in/alpha-test');

    // 2. MD5 signature: md5((user_id || username) + PRIVATE_API_KEY)
    const expectedWithUserId = crypto
        .createHash('md5')
        .update('784401454TEST_PRIVATE_KEY')
        .digest('hex');
    assert.strictEqual(
        buildOrengMd5({ userId: '784401454', username: 'playername' }),
        expectedWithUserId
    );

    const expectedWithUsernameOnly = crypto
        .createHash('md5')
        .update('playernameTEST_PRIVATE_KEY')
        .digest('hex');
    assert.strictEqual(
        buildOrengMd5({ userId: '', username: 'playername' }),
        expectedWithUsernameOnly
    );

    // 3. Launch URL builder (with and without query params)
    const plainLaunch = buildOrengLaunchUrl(1234, '1e5e5ad8-a2b09164-b240b1f1-e1ef5c62');
    assert.strictEqual(
        plainLaunch,
        'https://operations.oreng.in/alpha-test/launch/1234/1e5e5ad8-a2b09164-b240b1f1-e1ef5c62'
    );

    const fullLaunch = buildOrengLaunchUrl(1234, '1e5e5ad8-a2b09164-b240b1f1-e1ef5c62', {
        extsess: 'external_token',
        lang: 'en',
    });
    assert.strictEqual(
        fullLaunch,
        'https://operations.oreng.in/alpha-test/launch/1234/1e5e5ad8-a2b09164-b240b1f1-e1ef5c62?extsess=external_token&lang=en'
    );

    // 4. Operation constants
    assert.strictEqual(ORENG_OP_TYPES.CREATE_TOKEN, '1050');
    assert.strictEqual(ORENG_OP_TYPES.GAME_LIST, 1071);
    assert.strictEqual(ORENG_OP_TYPES.BALANCE, 2051);
    assert.strictEqual(ORENG_OP_TYPES.CREDIT_TRANSFER, 2052);

    console.log('✅ All Oreng provider unit assertions passed!');
} finally {
    for (const [k, v] of Object.entries(origEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
}
