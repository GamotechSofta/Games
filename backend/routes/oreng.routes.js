import express from 'express';
import {
    orengCallback,
    orengGameList,
    orengHealth,
    orengLaunchGame,
} from '../controllers/oreng.controller.js';

const router = express.Router();

// Diagnostics & catalog
router.get('/health', orengHealth);
router.get('/games', orengGameList);

// Authenticated player launch
router.post('/launch', orengLaunchGame);

// Oreng Seamless Wallet Callback (opType 2051 Balance, opType 2052 Credit Transfer)
router.post('/callback', orengCallback);

export default router;
