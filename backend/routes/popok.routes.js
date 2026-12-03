import express from 'express';
import {
    popokActionProxy,
    popokBet,
    popokCancel,
    popokCancelFreeRounds,
    popokCurrencyList,
    popokFreeRounds,
    popokGameList,
    popokGenerateNewToken,
    popokGetGameRound,
    popokGetTransactionInfo,
    popokHealth,
    popokLaunchGame,
    popokPlayerInfo,
    popokPromoWin,
    popokRoundReplayInfo,
    popokTournamentWin,
    popokWin,
    verifyPopokCallbackSignature,
} from '../controllers/popok.controller.js';
import { verifyAdmin } from '../middleware/adminAuth.js';

const router = express.Router();

router.get('/health', popokHealth);
router.get('/games', popokGameList);
router.get('/currencies', popokCurrencyList);
router.post('/launch', popokLaunchGame);
router.post('/service', verifyAdmin, popokActionProxy);
router.post('/free-rounds', verifyAdmin, popokFreeRounds);
router.post('/free-rounds/cancel', verifyAdmin, popokCancelFreeRounds);
router.get('/rounds/:roundId', verifyAdmin, popokGetGameRound);
router.get('/rounds/:roundId/replay', verifyAdmin, popokRoundReplayInfo);
router.get('/transactions/:roundId', verifyAdmin, popokGetTransactionInfo);

// PopOK Gaming Platform Callbacks (signed with POPOK_PARTNER_PRIVATE_KEY)
router.post('/playerInfo', verifyPopokCallbackSignature, popokPlayerInfo);
router.post('/bet', verifyPopokCallbackSignature, popokBet);
router.post('/win', verifyPopokCallbackSignature, popokWin);
router.post('/cancel', verifyPopokCallbackSignature, popokCancel);
router.post('/tournamentWin', verifyPopokCallbackSignature, popokTournamentWin);
router.post('/promoWin', verifyPopokCallbackSignature, popokPromoWin);
router.post('/generateNewToken', verifyPopokCallbackSignature, popokGenerateNewToken);

export default router;
