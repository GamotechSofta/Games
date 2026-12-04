import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FaGamepad, FaPlay, FaSearch, FaTimes } from 'react-icons/fa';
import { iconBtn, textPrimary } from '../styles/appTheme';
import { BACKEND_BASE_URL } from '../config/api';
import { getApiErrorMessage } from '../utils/apiErrorMessage';
import { getUserToken } from '../utils/auth';

export default function OrengGames() {
  const navigate = useNavigate();

  const [games, setGames] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [launchingId, setLaunchingId] = useState('');
  const [selectedProvider, setSelectedProvider] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(100);

  const loadGames = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${BACKEND_BASE_URL}/api/oreng/games`);
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.message || 'Failed to load Oreng games');
      }
      const list = Array.isArray(data?.games)
        ? data.games
        : Array.isArray(data?.data)
        ? data.data
        : [];
      setGames(list);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load Oreng games'));
      setGames([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadGames();
  }, [loadGames]);

  const providerTabs = useMemo(() => {
    const counts = new Map();
    for (const g of games) {
      const p = String(g?.provider || '').trim();
      if (p) counts.set(p, (counts.get(p) || 0) + 1);
    }
    const sorted = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 20)
      .map(([name]) => ({ id: name, label: name }));
    return [{ id: 'ALL', label: 'All' }, ...sorted];
  }, [games]);

  const filteredGames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return games.filter((g) => {
      if (selectedProvider !== 'ALL' && String(g?.provider || '').trim() !== selectedProvider) {
        return false;
      }
      if (!q) return true;
      return (
        String(g?.name || '').toLowerCase().includes(q) ||
        String(g?.provider || '').toLowerCase().includes(q) ||
        String(g?.id ?? g?.gid ?? '').toLowerCase().includes(q)
      );
    });
  }, [games, selectedProvider, searchQuery]);

  const displayedGames = useMemo(() => {
    return filteredGames.slice(0, visibleCount);
  }, [filteredGames, visibleCount]);

  const handleLaunch = async (game) => {
    const gid = String(game?.gid ?? game?.id ?? game?.gameId ?? '').trim();
    if (!gid) return;

    const authToken = String(getUserToken() || '').trim();
    if (!authToken) {
      setError('Please login to play.');
      window.dispatchEvent(new Event('openAuthModal'));
      return;
    }

    setLaunchingId(gid);
    setError('');

    try {
      const res = await fetch(`${BACKEND_BASE_URL}/api/oreng/launch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          gid,
          currency: 'INR',
          lang: 'en',
          closeUrl: `${window.location.origin}/oreng-games`,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success || !data?.launchUrl) {
        throw new Error(data?.message || 'Failed to launch game');
      }

      const gameTitle = String(game?.name || `Game #${gid}`).trim();
      try {
        sessionStorage.setItem(`game_title_${gid}`, gameTitle);
        sessionStorage.setItem(
          'active_game_info',
          JSON.stringify({
            id: gid,
            name: gameTitle,
            thumbnail: game?.media || game?.thumbnail || '',
            provider: game?.provider || 'Oreng',
          })
        );
      } catch (_) {}

      navigate(`/games/play/${encodeURIComponent(gid)}`, {
        state: {
          launchUrl: data.launchUrl,
          game: {
            id: gid,
            name: gameTitle,
            provider: game?.provider || 'Oreng',
          },
        },
      });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to launch Oreng game'));
    } finally {
      setLaunchingId('');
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
            <h1 className={`text-xl font-bold ${textPrimary}`}>Oreng Games</h1>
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
            All Games
          </button>

          <div className="relative flex-1 min-w-[180px]">
            <FaSearch className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500 text-xs" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setVisibleCount(100);
              }}
              placeholder="Search Oreng games..."
              className="w-full rounded-xl border border-gray-200 dark:border-white/10 bg-white dark:bg-[#1a1a1c] pl-9 pr-8 py-2 text-sm text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-[#d32f2f]/50 transition"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setVisibleCount(100);
                }}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              >
                <FaTimes className="text-xs" />
              </button>
            )}
          </div>
        </div>
      </div>

      {!loading && providerTabs.length > 2 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-3 mb-4 scrollbar-hidden">
          {providerTabs.map((tab) => {
            const active = selectedProvider === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setSelectedProvider(tab.id);
                  setVisibleCount(100);
                }}
                className={`whitespace-nowrap px-4 py-1.5 rounded-full text-xs font-semibold transition active:scale-95 ${
                  active
                    ? 'bg-[#d32f2f] text-white shadow-sm'
                    : 'bg-gray-100 dark:bg-white/10 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-white/15'
                }`}
              >
                {tab.label}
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
      ) : displayedGames.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center text-center px-4 py-12">
          <FaGamepad className="mb-3 h-10 w-10 text-gray-400 dark:text-white/30" />
          <p className="text-lg font-semibold text-gray-700 dark:text-white/80">
            No Oreng games found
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
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 pb-6">
            {displayedGames.map((game) => {
              const gid = String(game?.gid ?? game?.id ?? game?.gameId);
              const thumb = String(game?.media || game?.thumbnail || '').trim();
              const busy = launchingId === gid;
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
                          alt={game.name}
                          className="h-full w-full object-cover"
                          loading="lazy"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <div className="h-full w-full flex items-center justify-center">
                          <FaGamepad className="h-8 w-8 text-gray-400 dark:text-white/30" />
                        </div>
                      )}
                      {game.provider && (
                        <span className="absolute top-2 left-2 rounded-md bg-black/65 backdrop-blur-sm px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white">
                          {game.provider}
                        </span>
                      )}
                    </div>
                    <p
                      className="mt-2 truncate text-xs sm:text-sm font-bold text-gray-900 dark:text-white"
                      title={game.name}
                    >
                      {game.name}
                    </p>
                    <p className="truncate text-[10px] text-gray-500 dark:text-white/45">
                      ID: {gid} • {game.provider || 'Oreng'}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={Boolean(launchingId)}
                    onClick={() => handleLaunch(game)}
                    className="mt-2.5 w-full flex items-center justify-center gap-1.5 rounded-lg bg-[#d32f2f] hover:bg-[#b71c1c] py-1.5 text-[11px] font-semibold text-white transition disabled:opacity-50"
                  >
                    <FaPlay className="text-[9px]" />
                    <span>{busy ? 'Opening...' : 'Play'}</span>
                  </button>
                </div>
              );
            })}
          </div>

          {visibleCount < filteredGames.length && (
            <div className="mt-2 flex flex-col items-center pb-8">
              <button
                type="button"
                onClick={() => setVisibleCount((prev) => prev + 100)}
                className="rounded-xl border border-gray-300 dark:border-white/20 bg-white dark:bg-[#1a1a1c] px-6 py-2.5 text-sm font-semibold text-gray-900 dark:text-white shadow-sm hover:bg-gray-50 dark:hover:bg-white/5 transition"
              >
                Load More ({displayedGames.length} of {filteredGames.length.toLocaleString()})
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
