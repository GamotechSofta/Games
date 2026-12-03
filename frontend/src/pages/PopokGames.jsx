import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FaGamepad, FaPlay, FaSearch, FaTimes } from 'react-icons/fa';
import { iconBtn, textPrimary } from '../styles/appTheme';
import { BACKEND_BASE_URL } from '../config/api';
import { getApiErrorMessage } from '../utils/apiErrorMessage';
import { getUserToken } from '../utils/auth';

const POPOK_CATEGORIES = [
  { id: 'ALL', label: 'All' },
  { id: 'SLOTS', label: 'Slots' },
  { id: 'LIVE', label: 'Live Casino' },
  { id: 'MINI', label: 'Mini Games' },
  { id: 'CRASH', label: 'Crash' },
];

export default function PopokGames() {
  const navigate = useNavigate();

  const [games, setGames] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [launchingKey, setLaunchingKey] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const loadGames = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${BACKEND_BASE_URL}/api/popok/games?currency=INR`);
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.message || 'Failed to load PopOK games');
      }
      const list = Array.isArray(data?.games) ? data.games : [];
      setGames(list);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load PopOK games'));
      setGames([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadGames();
  }, [loadGames]);

  const filteredGames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return games.filter((g) => {
      if (selectedCategory !== 'ALL' && g.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        String(g.name || g.gameName || '').toLowerCase().includes(q) ||
        String(g.id || '').includes(q)
      );
    });
  }, [games, selectedCategory, searchQuery]);

  const launchPopok = async (game, gameMode) => {
    const gameId = String(game?.id ?? game?.gameId ?? '').trim();
    if (!gameId) return;

    const authToken = String(getUserToken() || '').trim();
    if (gameMode === 'real' && !authToken) {
      setError('Please login to play in Real mode (or try Demo).');
      window.dispatchEvent(new Event('openAuthModal'));
      return;
    }

    const busyKey = `${gameId}_${gameMode}`;
    setLaunchingKey(busyKey);
    setError('');

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;

      const res = await fetch(`${BACKEND_BASE_URL}/api/popok/launch`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          gameId,
          gameMode,
          lang: 'en',
          currency: 'INR',
          exitURL: `${window.location.origin}/popok-games`,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success || !data?.launchUrl) {
        throw new Error(data?.message || 'Failed to launch PopOK game');
      }

      const gameTitle = game?.name || game?.gameName || `Game #${gameId}`;
      try {
        sessionStorage.setItem(`game_title_${gameId}`, gameTitle);
      } catch (_) {}

      navigate(`/games/play/${encodeURIComponent(gameId)}`, {
        state: {
          launchUrl: data.launchUrl,
          game: {
            id: gameId,
            name: gameTitle,
            provider: 'PopOK Gaming',
          },
        },
      });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to launch PopOK game'));
    } finally {
      setLaunchingKey('');
    }
  };

  return (
    <div className="w-full text-gray-900 dark:text-white px-3 py-4 min-h-[60vh] flex flex-col max-w-7xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className={`w-10 h-10 flex items-center justify-center ${iconBtn}`}
            aria-label="Back"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <div>
            <h1 className={`text-xl font-bold ${textPrimary}`}>PopOK Gaming</h1>
            {!loading && games.length > 0 && (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {games.length.toLocaleString()} games available
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-1 sm:max-w-md justify-end">
          <button
            type="button"
            onClick={() => navigate('/games')}
            className="shrink-0 px-3 py-2 rounded-xl text-xs font-semibold bg-gray-100 hover:bg-gray-200 dark:bg-white/10 dark:hover:bg-white/15 text-gray-800 dark:text-white transition"
          >
            Old Games
          </button>

          <div className="relative flex-1 min-w-[180px]">
            <FaSearch className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500 text-xs" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search PopOK games..."
              className="w-full rounded-xl border border-gray-200 dark:border-white/10 bg-white dark:bg-[#1a1a1c] pl-9 pr-8 py-2 text-sm text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-[#d32f2f]/50 transition"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              >
                <FaTimes className="text-xs" />
              </button>
            )}
          </div>
        </div>
      </div>

      {!loading && games.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-3 mb-4 scrollbar-hidden">
          {POPOK_CATEGORIES.map((cat) => {
            const active = selectedCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCategory(cat.id)}
                className={`whitespace-nowrap px-4 py-1.5 rounded-full text-xs font-semibold transition active:scale-95 ${
                  active
                    ? 'bg-[#d32f2f] text-white shadow-sm'
                    : 'bg-gray-100 dark:bg-white/10 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-white/15'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
      )}

      {error && (
        <div className="mb-4 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/40 dark:bg-red-950/40 dark:text-red-200">
          {error}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
          {Array.from({ length: 15 }).map((_, i) => (
            <div key={i} className="h-48 rounded-2xl bg-gray-200/80 animate-pulse dark:bg-white/10" />
          ))}
        </div>
      ) : filteredGames.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center text-center px-4 py-12">
          <FaGamepad className="mb-3 h-10 w-10 text-gray-400 dark:text-white/30" />
          <p className="text-lg font-semibold text-gray-700 dark:text-white/80">
            No PopOK games found
          </p>
          <button
            type="button"
            onClick={loadGames}
            className="mt-4 rounded-xl bg-[#d32f2f] px-4 py-2 text-sm font-semibold text-white"
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 pb-8">
          {filteredGames.map((game) => {
            const gid = String(game.id ?? game.gameId);
            const thumb = game.thumbnail440x310 || game.thumbnail300x300 || game.thumbnail || '';
            const busyDemo = launchingKey === `${gid}_fun`;
            const busyReal = launchingKey === `${gid}_real`;
            return (
              <div
                key={gid}
                className="overflow-hidden rounded-2xl border border-gray-200 dark:border-white/10 bg-white dark:bg-[#1a1a1c] shadow-sm flex flex-col justify-between p-2"
              >
                <div>
                  <div className="relative w-full aspect-[4/3] overflow-hidden rounded-xl bg-black/20">
                    {thumb ? (
                      <img
                        src={thumb}
                        alt={game.name || game.gameName}
                        className="h-full w-full object-cover"
                        loading="lazy"
                        referrerPolicy="no-referrer"
                      />
                    ) : null}
                    <span className="absolute top-2 left-2 rounded-md bg-black/65 backdrop-blur-sm px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white">
                      {game.category || 'GAME'}
                    </span>
                  </div>
                  <p className="mt-2 truncate text-xs sm:text-sm font-bold text-gray-900 dark:text-white" title={game.name || game.gameName}>
                    {game.name || game.gameName}
                  </p>
                  <p className="truncate text-[10px] text-gray-500 dark:text-white/45">
                    ID: {gid} • PopOK Gaming
                  </p>
                </div>

                <div className="mt-2.5 flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyDemo || busyReal}
                    onClick={() => launchPopok(game, 'fun')}
                    className="flex-1 rounded-lg bg-gray-100 hover:bg-gray-200 dark:bg-white/10 dark:hover:bg-white/20 py-1.5 text-[11px] font-semibold text-gray-800 dark:text-white transition disabled:opacity-50"
                  >
                    {busyDemo ? 'Opening...' : 'Demo'}
                  </button>
                  <button
                    type="button"
                    disabled={busyDemo || busyReal}
                    onClick={() => launchPopok(game, 'real')}
                    className="flex-1 flex items-center justify-center gap-1 rounded-lg bg-[#d32f2f] hover:bg-[#b71c1c] py-1.5 text-[11px] font-semibold text-white transition disabled:opacity-50"
                  >
                    <FaPlay className="text-[9px]" />
                    <span>{busyReal ? 'Opening...' : 'Play'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
