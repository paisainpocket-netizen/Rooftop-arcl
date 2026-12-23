import React, { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Match, Team, Player } from '../types/cricket';
import { 
  Plus, 
  Play, 
  Trophy, 
  Settings, 
  Trash2, 
  Calendar, 
  MapPin, 
  Clock, 
  AlertTriangle, 
  X, 
  ChevronRight, 
  Radio, 
  Zap, 
  Activity,
  Flame,
  BatteryMedium,
  Share2
} from 'lucide-react';
import { cricketAudio } from '../utils/audio';
import { ShareMatchCard } from './ShareMatchCard';
import { MatchMomModal } from './MatchMomModal';
import { MatchPostersModal } from './MatchPostersModal';


// ---------------------------------------------------------------------------
// Date-wise ordering: newest match on top. The order depends ONLY on the
// match's own date (then its creation time, then its "Match N" number) and
// never on when it was last opened/updated, so a match no longer jumps to the
// top just because someone clicked or scored it.
// ---------------------------------------------------------------------------
const MONTH_INDEX: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

export const parseMatchDate = (raw?: string | number | null): number => {
  if (raw === undefined || raw === null || raw === '') return 0;
  if (typeof raw === 'number') return raw;
  const s = String(raw).trim();

  // 2026-11-09 or 2026-11-09T18:30 / "2026-11-09 18:30"
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2}))?/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)).getTime();

  // 09/11/2026, 9-11-26, 09.11.2026  (day first, as used in India)
  m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
  if (m) {
    let y = +m[3];
    if (y < 100) y += 2000;
    return new Date(y, +m[2] - 1, +m[1]).getTime();
  }

  // "9 Nov 2026", "Nov 9, 2026", "Mon, 9th November 2026"
  const mon = s.match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/i);
  if (mon) {
    const d = s.match(/\b(\d{1,2})(?:st|nd|rd|th)?\b/);
    const y = s.match(/\b(20\d{2})\b/);
    if (d) {
      const year = y ? +y[1] : new Date().getFullYear();
      return new Date(year, MONTH_INDEX[mon[1].toLowerCase()], +d[1]).getTime();
    }
  }

  const t = Date.parse(s);
  return Number.isNaN(t) ? 0 : t;
};

// Creation time: the match's own createdAt, else the timestamp inside its id
// (e.g. "match-1731150000000").
const creationTime = (m: Match): number => {
  const c = Number((m as any).createdAt);
  if (c) return c;
  const t = (m.id || '').match(/\d{13}/);
  return t ? Number(t[0]) : 0;
};

// "Match 16" -> 16
const matchNumberFromName = (name?: string): number => {
  const n = (name || '').match(/(\d+)\s*$/);
  return n ? Number(n[1]) : 0;
};

// The date used for ordering. If a match has no readable date, fall back to
// when it was created so it still lands in a sensible place.
const matchSortTime = (m: Match): number => parseMatchDate(m.date) || creationTime(m);

const startOfDay = (ms: number): number => {
  if (!ms) return 0;
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

export const compareMatchesNewestFirst = (a: Match, b: Match): number => {
  const ta = matchSortTime(a);
  const tb = matchSortTime(b);
  // 1) newer day first
  const da = startOfDay(ta);
  const db = startOfDay(tb);
  if (da !== db) return db - da;
  // 2) same day: later time first (matches saved with a time)
  if (ta !== tb) return tb - ta;
  // 3) same day and time: the one created later first
  const ca = creationTime(a);
  const cb = creationTime(b);
  if (ca !== cb) return cb - ca;
  // 4) "Match 16" above "Match 15"
  const na = matchNumberFromName(a.name);
  const nb = matchNumberFromName(b.name);
  if (na !== nb) return nb - na;
  return (b.id || '').localeCompare(a.id || '');
};

interface MatchesListViewProps {
  matches: Match[];
  currentMatch: Match | null;
  teams: Team[];
  loggedInPlayer?: Player | null;
  allPlayers?: { id: string; avatar?: string }[];
  onSelectMatch: (match: Match) => void;
  onOpenCreateMatch: () => void;
  onOpenMatchSquad: (match: Match) => void;
  onOpenScorecard: (match: Match) => void;
  onOpenMatchSettings: (match: Match) => void;
  onDeleteMatch: (matchId: string) => void;
  onLoadOlderMatches?: () => void;
  isLoadingOlderMatches?: boolean;
  hasMoreOlderMatches?: boolean;
  onEditCompletedMatch?: (match: Match) => void;
  onEditMatchDetails?: (match: Match) => void;
  onUpdateMatchResult?: (match: Match) => void;
  onOpenTournament?: (tournamentId: string) => void;
  isDarkMode: boolean;
  onOpenLoginModal?: () => void;
}

export const MatchesListView: React.FC<MatchesListViewProps> = ({
  matches,
  teams,
  loggedInPlayer,
  allPlayers,
  onSelectMatch,
  onOpenCreateMatch,
  onOpenScorecard,
  onOpenMatchSettings,
  onDeleteMatch,
  onLoadOlderMatches,
  isLoadingOlderMatches = false,
  hasMoreOlderMatches = true,
  onEditCompletedMatch,
  onEditMatchDetails,
  onUpdateMatchResult,
  onOpenTournament,
  isDarkMode,
  onOpenLoginModal,
}) => {
  const [filter, setFilter] = useState<'all' | 'my' | 'fixtures' | 'live' | 'completed'>(() =>
    loggedInPlayer ? 'my' : 'all'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [matchToDelete, setMatchToDelete] = useState<Match | null>(null);
  const [deletedIds, setDeletedIds] = useState<Set<string>>(new Set());
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [openActionsForMatchId, setOpenActionsForMatchId] = useState<string | null>(null);
  // Screen position of the open actions menu. The menu is drawn in a portal on
  // document.body so the match card's overflow-hidden can never cut it off.
  const [menuPos, setMenuPos] = useState<{
    top?: number;
    bottom?: number;
    right: number;
    maxHeight: number;
  } | null>(null);

  useEffect(() => {
    if (!openActionsForMatchId) return;
    const close = (e?: Event) => {
      // Scrolling inside the menu itself must not close it
      if (e && e.target instanceof Element && e.target.closest('[data-actions-menu]')) return;
      setOpenActionsForMatchId(null);
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [openActionsForMatchId]);
  // Which match's "Share Squad / Poster" modal is currently open (null = closed)
  const [shareMatch, setShareMatch] = useState<Match | null>(null);
  const [momMatch, setMomMatch] = useState<Match | null>(null);
  const [posterMatch, setPosterMatch] = useState<{ match: Match; mode: 'graph' | 'card' } | null>(null);
  const [tieMatch, setTieMatch] = useState<Match | null>(null);

  const isUserAdmin = Boolean(
    loggedInPlayer &&
    (loggedInPlayer.profileId === 'ARCL-001')
  );

  const rawMatchesList = useMemo(() => {
    return (matches || []).filter(m => !deletedIds.has(m.id));
  }, [matches, deletedIds]);

  const myMatchesList = useMemo(() => {
    if (!loggedInPlayer) return [];
    const pid = loggedInPlayer.id;
    const profId = loggedInPlayer.profileId?.toLowerCase();
    const phone = loggedInPlayer.phoneNumber?.toLowerCase();
    const pName = loggedInPlayer.name?.toLowerCase();

    return rawMatchesList.filter((m) => {
      if (isUserAdmin) return true;
      const isCreator = Boolean(
        (m.creatorId && m.creatorId === pid) ||
        (m.creatorProfileId && profId && m.creatorProfileId.toLowerCase() === profId) ||
        (m.creatorProfileId && phone && m.creatorProfileId.toLowerCase() === phone) ||
        (m.creatorName && pName && m.creatorName.toLowerCase() === pName) ||
        (!m.creatorId && !m.creatorProfileId)
      );
      const isDelegated = Boolean(
        (m.delegatedScorerProfileId && profId && m.delegatedScorerProfileId.toLowerCase() === profId) ||
        (m.delegatedScorerProfileId && phone && m.delegatedScorerProfileId.toLowerCase() === phone)
      );
      const inSquadA = m.playingSquadA?.includes(pid);
      const inSquadB = m.playingSquadB?.includes(pid);
      const inTeamA = m.teamA?.players?.some((p) => p.id === pid || (profId && p.profileId?.toLowerCase() === profId));
      const inTeamB = m.teamB?.players?.some((p) => p.id === pid || (profId && p.profileId?.toLowerCase() === profId));
      const inStats = Boolean(
        m.innings1?.battingStats?.[pid] ||
        m.innings1?.bowlingStats?.[pid] ||
        m.innings2?.battingStats?.[pid] ||
        m.innings2?.bowlingStats?.[pid]
      );

      return isCreator || isDelegated || inSquadA || inSquadB || inTeamA || inTeamB || inStats;
    });
  }, [rawMatchesList, loggedInPlayer, isUserAdmin]);

  const activeBaseList = useMemo(() => {
    if (filter === 'my' && loggedInPlayer) {
      return myMatchesList;
    }
    if (filter === 'fixtures') {
      return isUserAdmin
        ? rawMatchesList.filter((m) => m.status === 'setup')
        : myMatchesList.filter((m) => m.status === 'setup');
    }
    return rawMatchesList.filter((m) => m.status !== 'setup');
  }, [filter, loggedInPlayer, myMatchesList, rawMatchesList, isUserAdmin]);

  const filteredMatches = useMemo(() => {
    const filtered = activeBaseList.filter((m) => {
      if (filter === 'fixtures' && m.status !== 'setup') return false;
      if (filter === 'live' && m.status !== 'live') return false;
      if (filter === 'completed' && m.status !== 'completed') return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        return (
          (m.name || '').toLowerCase().includes(q) ||
          (m.id || '').toLowerCase().includes(q) ||
          (m.tournamentName || '').toLowerCase().includes(q) ||
          (m.teamA?.name || '').toLowerCase().includes(q) ||
          (m.teamB?.name || '').toLowerCase().includes(q) ||
          (m.venue || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
    // Newest match (by its own date) on top; independent of last update.
    return [...filtered].sort(compareMatchesNewestFirst);
  }, [activeBaseList, filter, searchQuery]);

  const handleConfirmDelete = () => {
    if (!matchToDelete) return;
    const mId = matchToDelete.id;
    const deletedName = matchToDelete.name || `${matchToDelete.teamA.name} vs ${matchToDelete.teamB.name}`;

    setDeletedIds((prev) => new Set([...prev, mId]));
    onDeleteMatch(mId);
    cricketAudio.playClick('Match deleted');
    setMatchToDelete(null);
    setToastMessage(`"${deletedName}" deleted successfully!`);
    setTimeout(() => setToastMessage(null), 3000);
  };

  const getMatchBattingDetails = (m: Match) => {
    const isTeamABattingFirst =
      m?.tossWinnerTeamId === m.teamA.id
        ? m?.tossDecision === 'bat'
        : m?.tossDecision === 'bowl';
    
    const innNum = m.currentInningsNumber || 1;
    const isTeamABatting = innNum % 2 !== 0 ? isTeamABattingFirst : !isTeamABattingFirst;
    const activeInnings = innNum === 1 ? m.innings1 : innNum === 2 ? m.innings2 : innNum === 3 ? m.innings3 : m.innings4;

    return {
      currentBattingTeamId: isTeamABatting ? m.teamA.id : m.teamB.id,
      activeInnings
    };
  };

  const buildScoreLine = (m: Match, teamId: string): { runs: number; wickets: number; overs: string; isBattingNow: boolean } | null => {
    const inningsList = [m.innings1, m.innings2, m.innings3, m.innings4].filter(
      (inn): inn is NonNullable<typeof inn> => Boolean(inn) && inn!.teamId === teamId
    );
    const reached = inningsList.filter((inn) => (inn.balls?.length || 0) > 0 || m.status === 'completed');
    if (reached.length === 0) return null;
    
    const latestInn = reached[reached.length - 1];
    const { currentBattingTeamId } = getMatchBattingDetails(m);

    return {
      runs: latestInn.totalRuns,
      wickets: latestInn.totalWickets,
      overs: `${latestInn.oversCompleted}.${latestInn.ballsInCurrentOver}`,
      isBattingNow: m.status === 'live' && currentBattingTeamId === teamId
    };
  };

  return (
    <div className="space-y-4 relative select-none">
      {toastMessage && (
        <div className="fixed top-20 right-4 sm:right-8 z-50 p-4 rounded-2xl bg-rose-600 text-white font-bold text-xs shadow-2xl flex items-center gap-2 border border-rose-400 animate-in fade-in duration-200">
          <Trash2 className="w-4 h-4" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Broadcast Header Banner */}
      <div className={`p-4 sm:p-6 rounded-3xl border shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4 transition-all ${
        isDarkMode ? 'bg-gradient-to-r from-slate-900 via-slate-900/95 to-slate-950 border-slate-800' : 'bg-white border-slate-200'
      }`}>
        <div>
          <div className="flex items-center gap-2">
            <span className="flex h-2.5 w-2.5 relative">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-500 opacity-75" />
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-rose-500" />
            </span>
            <span className="text-[11px] uppercase font-black tracking-widest text-rose-500 flex items-center gap-1">
              <Radio className="w-3.5 h-3.5 inline" /> ARCL Broadcast Feed
            </span>
          </div>
          <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight mt-1 flex items-center gap-2">
            <span>Rooftop Cricket Matches</span>
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Live terrace ball-by-ball scorecards, fixtures, and local championships.
          </p>
        </div>

        <button
          onClick={() => {
            if (!loggedInPlayer) {
              alert('Please login first to create and score a match.');
              if (onOpenLoginModal) onOpenLoginModal();
              return;
            }
            onOpenCreateMatch();
            cricketAudio.playClick();
          }}
          className="flex items-center justify-center gap-2 px-5 py-3 rounded-2xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-black text-xs sm:text-sm shadow-xl shadow-orange-500/20 transition cursor-pointer active:scale-95 shrink-0"
        >
          <Plus className="w-4 h-4 stroke-[3]" />
          <span>New Match</span>
        </button>
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-2.5">
        <div className="flex items-center gap-1.5 p-1 rounded-2xl border border-slate-800 bg-slate-950 overflow-x-auto w-full sm:w-auto scrollbar-none">
          {[
            { id: 'all', label: 'All Matches' },
            ...(loggedInPlayer ? [{ id: 'my', label: 'My Matches' }] : []),
            { id: 'live', label: '🔴 Live Now' },
            { id: 'fixtures', label: '📅 Fixtures' },
            { id: 'completed', label: '🏆 Completed' },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => {
                setFilter(tab.id as any);
                cricketAudio.playClick();
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer whitespace-nowrap ${
                filter === tab.id
                  ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <input
          type="text"
          placeholder="Search by team, venue or tournament..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="w-full sm:w-72 px-3.5 py-2 rounded-xl border border-slate-800 bg-slate-950 text-white text-xs placeholder-slate-500 focus:outline-none focus:border-amber-500"
        />
      </div>

      {/* Broadcast Styled Match Cards Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        {filteredMatches.length === 0 ? (
          <div className="col-span-full py-16 text-center rounded-3xl border border-dashed border-slate-800 bg-slate-950/40 space-y-3">
            <Trophy className="w-12 h-12 text-slate-600 mx-auto" />
            <h3 className="text-sm font-bold text-slate-300">No matches found in this view</h3>
            <p className="text-xs text-slate-500">Create a new match to start live broadcast scoring.</p>
          </div>
        ) : (
          filteredMatches.map((m) => {
            const isLive = m.status === 'live';
            const isCompleted = m.status === 'completed';
            const isScheduled = m.status === 'setup';

            const isCreator = Boolean(
              loggedInPlayer &&
              ((m.creatorId && m.creatorId === loggedInPlayer.id) ||
               (m.creatorProfileId && m.creatorProfileId.toLowerCase() === loggedInPlayer.profileId?.toLowerCase()) ||
               isUserAdmin)
            );
            const isDelegated = Boolean(
              loggedInPlayer &&
              m.delegatedScorerProfileId &&
              (m.delegatedScorerProfileId.toLowerCase() === loggedInPlayer.profileId?.toLowerCase() ||
               m.delegatedScorerProfileId.toLowerCase() === loggedInPlayer.id.toLowerCase())
            );
            const canScore = isCreator || isDelegated || isUserAdmin;
            const canUserDelete = isCreator || isUserAdmin;

            const scoreA = buildScoreLine(m, m.teamA.id);
            const scoreB = buildScoreLine(m, m.teamB.id);
            const actionsOpen = openActionsForMatchId === m.id;
            // Two separate labels, always shown together: the match's own
            // number/name (e.g. "Match 16") never disappears, and the
            // league/tournament name shows alongside it whenever the match
            // belongs to one — neither one replaces the other.
            const matchNumberLabel = m.name || '';
            const leagueTitle = m.tournamentName || `${m.teamA.name} vs ${m.teamB.name}`;

            const inn1Total = m.innings1?.totalRuns || 0;
            const inn2Total = m.innings2?.totalRuns || 0;
            const targetRuns = m.targetRuns || (m.innings1 ? m.innings1.totalRuns + 1 : null);
            const currentInnNum = m.currentInningsNumber || 1;
            const liveInnings = currentInnNum === 1 ? m.innings1 : m.innings2;

            const totalLegalBalls = (liveInnings?.oversCompleted || 0) * 6 + (liveInnings?.ballsInCurrentOver || 0);
            const totalOversDec = (liveInnings?.oversCompleted || 0) + (liveInnings?.ballsInCurrentOver || 0) / 6;
            const crr = totalOversDec > 0 ? ((liveInnings?.totalRuns || 0) / totalOversDec).toFixed(2) : '0.00';

            return (
              <div
                key={m.id}
                className={`rounded-2xl border transition-all duration-200 overflow-hidden shadow-lg relative ${
                  isLive
                    ? 'bg-slate-900 border-amber-500/40 shadow-amber-500/5 ring-1 ring-amber-500/20'
                    : isCompleted
                    ? 'bg-slate-900/90 border-slate-800 hover:border-slate-700'
                    : 'bg-slate-900/60 border-slate-800/80'
                }`}
              >
                {/* Header: status pill + full match/league name + share + settings */}
                <div className="px-3.5 pt-3 pb-2 flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`inline-flex px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider items-center gap-1 ${
                        isLive
                          ? 'bg-rose-600 text-white animate-pulse'
                          : isCompleted
                          ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                          : 'bg-slate-800 text-slate-300'
                      }`}>
                        {isLive && <span className="w-1.5 h-1.5 rounded-full bg-white animate-ping" />}
                        {isLive ? 'LIVE ON AIR' : isCompleted ? 'RESULT' : 'UPCOMING'}
                      </span>
                      {matchNumberLabel && (
                        <span className="px-2 py-0.5 rounded-full text-[9px] font-black bg-cyan-950/70 text-cyan-300 border border-cyan-800/60">
                          {matchNumberLabel}
                        </span>
                      )}
                    </div>
                    <h3 className="text-sm font-black text-amber-400 leading-snug break-words">
                      {leagueTitle}
                    </h3>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        cricketAudio.playClick();
                        setShareMatch(m);
                      }}
                      title={isScheduled ? 'Share Squad Poster' : 'Share Match Card'}
                      className="p-1.5 rounded-lg bg-emerald-900/60 hover:bg-emerald-800 text-emerald-300 transition"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                    </button>

                    <div className="relative">
                      <button
                        onClick={(e) => {
                          cricketAudio.playClick();
                          if (actionsOpen) {
                            setOpenActionsForMatchId(null);
                            return;
                          }
                          const rect = e.currentTarget.getBoundingClientRect();
                          const gap = 6;
                          const reserveBottom = 96; // keep clear of the bottom nav bar
                          const spaceBelow = window.innerHeight - rect.bottom - reserveBottom;
                          const spaceAbove = rect.top - 12;
                          const right = Math.max(8, window.innerWidth - rect.right);
                          if (spaceBelow < 280 && spaceAbove > spaceBelow) {
                            // Not enough room below: open upwards
                            setMenuPos({
                              bottom: window.innerHeight - rect.top + gap,
                              right,
                              maxHeight: Math.max(160, spaceAbove - gap),
                            });
                          } else {
                            setMenuPos({
                              top: rect.bottom + gap,
                              right,
                              maxHeight: Math.max(160, spaceBelow - gap),
                            });
                          }
                          setOpenActionsForMatchId(m.id);
                        }}
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition"
                      >
                        <Settings className="w-3.5 h-3.5" />
                      </button>

                      {actionsOpen && menuPos && createPortal(
                        <>
                          <div className="fixed inset-0 z-[80]" onClick={() => setOpenActionsForMatchId(null)} />
                          <div
                            data-actions-menu
                            style={{
                              position: 'fixed',
                              top: menuPos.top,
                              bottom: menuPos.bottom,
                              right: menuPos.right,
                              maxHeight: menuPos.maxHeight,
                            }}
                            className="w-48 overflow-y-auto overscroll-contain rounded-2xl bg-slate-950 border border-slate-800 shadow-2xl z-[90] py-1"
                          >
                            <button
                              onClick={() => {
                                setOpenActionsForMatchId(null);
                                onSelectMatch(m);
                              }}
                              className="w-full text-left px-3.5 py-2 text-xs font-bold text-slate-200 hover:bg-slate-900"
                            >
                              {canScore ? '⚡ Resume Scoring' : '👁 Watch Live'}
                            </button>
                            <button
                              onClick={() => {
                                setOpenActionsForMatchId(null);
                                onOpenScorecard(m);
                              }}
                              className="w-full text-left px-3.5 py-2 text-xs font-bold text-slate-200 hover:bg-slate-900"
                            >
                              📄 View Scorecard
                            </button>
                            <button
                              onClick={() => {
                                setOpenActionsForMatchId(null);
                                setShareMatch(m);
                              }}
                              className="w-full text-left px-3.5 py-2 text-xs font-bold text-emerald-400 hover:bg-slate-900"
                            >
                              📤 {isScheduled ? 'Share Squad Poster' : 'Share Match Card'}
                            </button>
                            {isCompleted && canUserDelete && onEditCompletedMatch && (
                              <button
                                onClick={() => {
                                  setOpenActionsForMatchId(null);
                                  onEditCompletedMatch(m);
                                }}
                                className="w-full text-left px-3.5 py-2 text-xs font-bold text-amber-400 hover:bg-slate-900"
                              >
                                ✏️ Edit Completed Match
                              </button>
                            )}
                            {canUserDelete && onEditMatchDetails && (
                              <button
                                onClick={() => {
                                  setOpenActionsForMatchId(null);
                                  onEditMatchDetails(m);
                                }}
                                className="w-full text-left px-3.5 py-2 text-xs font-bold text-amber-400 hover:bg-slate-900"
                              >
                                ✏️ Edit Match Details
                              </button>
                            )}
                            {canUserDelete && (
                              <button
                                onClick={() => {
                                  setOpenActionsForMatchId(null);
                                  onOpenMatchSettings(m);
                                }}
                                className="w-full text-left px-3.5 py-2 text-xs font-bold text-slate-200 hover:bg-slate-900"
                              >
                                ⚙️ Match Settings
                              </button>
                            )}
                            {canUserDelete && (
                              <button
                                onClick={() => {
                                  setOpenActionsForMatchId(null);
                                  setMatchToDelete(m);
                                }}
                                className="w-full text-left px-3.5 py-2 text-xs font-bold text-rose-400 hover:bg-rose-950/40 border-t border-slate-800 mt-1"
                              >
                                🗑 Delete Match
                              </button>
                            )}
                          </div>
                        </>,
                        document.body
                      )}
                    </div>
                  </div>
                </div>

                {/* Compact score rows — click anywhere to open the match */}
                <div
                  onClick={() => {
                    if (!actionsOpen) {
                      onSelectMatch(m);
                      cricketAudio.playClick();
                    }
                  }}
                  className="px-3.5 pb-2.5 cursor-pointer space-y-1"
                >
                  {(() => {
                    const isTestMatch = m.matchFormat === 'test' || m.settings?.matchType?.includes('Test');
                    const allInnings = [m.innings1, m.innings2, m.innings3, m.innings4].filter(Boolean);

                    const renderRow = (team, scoreInfo, isBatting) => {
                      const teamInns = isTestMatch ? allInnings.filter((i) => i.teamId === team.id) : [];
                      const hasWinner = isCompleted && !!m.result?.winnerTeamId;
                      const isWinner = hasWinner && m.result?.winnerTeamId === team.id;
                      const isLoser = hasWinner && !isWinner;
                      const lg = team.logoUrl && (team.logoUrl.startsWith('data:') || team.logoUrl.startsWith('http')) ? team.logoUrl : '';
                      const ringCls = team.id === m.teamA.id ? 'border-emerald-500/70' : 'border-cyan-500/70';
                      return (
                        <div
                          className={`flex items-center justify-between gap-2 text-[13px] ${
                            isWinner
                              ? 'font-black text-emerald-300'
                              : isLoser
                              ? 'font-bold text-slate-400'
                              : isBatting
                              ? 'font-black text-amber-300'
                              : 'font-bold text-slate-200'
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0 truncate">
                            <span
                              className={`w-6 h-6 rounded-full shrink-0 overflow-hidden border bg-slate-800 flex items-center justify-center text-[9px] font-black text-slate-200 ${ringCls} ${
                                isBatting ? 'animate-pulse' : ''
                              }`}
                            >
                              {lg ? (
                                <img src={lg} alt="" loading="lazy" className="w-full h-full object-cover" />
                              ) : (
                                (team.shortName || team.name || '?').slice(0, 2).toUpperCase()
                              )}
                            </span>
                            <span className="truncate">{team.name}</span>
                            {isWinner && <span className="shrink-0">🏆</span>}
                            {isBatting && <span className="text-[8px] text-amber-500 shrink-0">●</span>}
                          </span>

                          <span className="font-mono shrink-0 text-right">
                            {isTestMatch ? (
                              teamInns.length > 0 ? (
                                teamInns
                                  .map((ti) => `${ti.totalRuns}-${ti.totalWickets}`)
                                  .join(' & ')
                              ) : (
                                <span className="text-slate-500 italic font-sans font-medium">Yet to bat</span>
                              )
                            ) : scoreInfo ? (
                              <>
                                {scoreInfo.runs}-{scoreInfo.wickets}
                                <span className="text-slate-500 font-sans"> ({scoreInfo.overs})</span>
                              </>
                            ) : (
                              <span className="text-slate-500 italic font-sans font-medium">Yet to bat</span>
                            )}
                          </span>
                        </div>
                      );
                    };

                    return (
                      <>
                        {renderRow(m.teamA, scoreA, scoreA?.isBattingNow)}
                        {renderRow(m.teamB, scoreB, scoreB?.isBattingNow)}
                      </>
                    );
                  })()}

                  {/* Venue • full date/time • live situation / result */}
                  <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400 pt-1.5 mt-1 border-t border-slate-800/60">
                    <span className="flex items-center gap-1 min-w-0 truncate">
                      <MapPin className="w-3 h-3 text-emerald-500 shrink-0" />
                      <span className="truncate">{m.venue || 'Rooftop Arena'}</span>
                      <span className="text-slate-600">•</span>
                      <span className="truncate">{m.date || 'Today'}</span>
                    </span>

                    {isLive && currentInnNum === 2 && targetRuns ? (
                      <span className="font-mono font-bold text-amber-400 shrink-0">
                        Need {Math.max(0, targetRuns - (liveInnings?.totalRuns || 0))} (CRR {crr})
                      </span>
                    ) : isLive ? (
                      <span className="font-mono font-bold text-emerald-400 shrink-0">CRR {crr}</span>
                    ) : null}
                  </div>

                  {isCompleted && m.result?.summary && (
                    <div className="mt-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-950/60 border border-emerald-800/50 text-center text-[11px] font-black text-emerald-300 leading-snug">
                      🏆 {m.result.summary}
                    </div>
                  )}

                  {isCompleted && m.result?.isTie && canUserDelete && onUpdateMatchResult && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        cricketAudio.playClick();
                        setTieMatch(m);
                      }}
                      className="mt-1.5 w-full flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-200 text-[11px] font-black hover:bg-amber-500/25 transition"
                    >
                      <span>🏆</span>
                      <span>Super Over winner chuno</span>
                    </button>
                  )}

                  {isCompleted && m.result?.playerOfTheMatch && (() => {
                    const pm = m.result.playerOfTheMatch;
                    const av = allPlayers?.find((g) => g.id === pm.playerId)?.avatar;
                    const okAv = av && (av.startsWith('data:') || av.startsWith('http')) ? av : '';
                    return (
                      <div className="flex items-center gap-2 pt-1.5 text-[11px] font-bold">
                        <span className="w-6 h-6 rounded-full overflow-hidden shrink-0 border border-amber-500/60 bg-slate-800 flex items-center justify-center text-[9px] font-black text-amber-300">
                          {okAv ? (
                            <img src={okAv} alt="" loading="lazy" className="w-full h-full object-cover" />
                          ) : (
                            (pm.playerName || '?').slice(0, 1).toUpperCase()
                          )}
                        </span>
                        <span className="text-slate-400">POTM</span>
                        <span className="truncate text-amber-300">{pm.playerName}</span>
                      </div>
                    );
                  })()}

                  {isCompleted && ((m.innings1?.balls?.length || 0) + (m.innings2?.balls?.length || 0) > 0 || m.result?.playerOfTheMatch) && (
                    <div className="flex items-center gap-1.5 pt-2">
                      {(m.innings1?.balls?.length || 0) + (m.innings2?.balls?.length || 0) > 0 && (
                        <>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              cricketAudio.playClick();
                              setPosterMatch({ match: m, mode: 'graph' });
                            }}
                            className="flex-1 flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-slate-800/70 border border-slate-700 text-slate-200 text-[10px] font-black hover:bg-slate-700 transition"
                          >
                            <span>📈</span>
                            <span>Run Graph</span>
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              cricketAudio.playClick();
                              setPosterMatch({ match: m, mode: 'card' });
                            }}
                            className="flex-1 flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-slate-800/70 border border-slate-700 text-slate-200 text-[10px] font-black hover:bg-slate-700 transition"
                          >
                            <span>🧾</span>
                            <span className="whitespace-nowrap">Score Poster</span>
                          </button>
                        </>
                      )}
                      {m.result?.playerOfTheMatch && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            cricketAudio.playClick();
                            setMomMatch(m);
                          }}
                          className="flex-1 flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-slate-800/70 border border-slate-700 text-slate-200 text-[10px] font-black hover:bg-slate-700 transition"
                        >
                          <span>⭐</span>
                          <span>MoM Poster</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Footer: creator + primary action */}
                <div className="px-3.5 py-2 bg-slate-950/80 border-t border-slate-800 flex items-center justify-between gap-2">
                  <span className="text-[10px] text-slate-500 font-mono truncate font-medium">
                    {m.delegatedScorerProfileId ? (
                      <span className="text-amber-500 font-bold flex items-center gap-1">
                        <BatteryMedium className="w-3 h-3" /> {m.delegatedScorerName || m.delegatedScorerProfileId}
                      </span>
                    ) : (
                      <span>By {m.creatorName || m.creatorProfileId || 'Official'}</span>
                    )}
                  </span>

                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectMatch(m);
                      cricketAudio.playClick();
                    }}
                    className={`px-3.5 py-1.5 rounded-lg text-[11px] font-black flex items-center gap-1.5 shadow-md transition-all cursor-pointer active:scale-95 shrink-0 ${
                      canScore && !isCompleted
                        ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-slate-950'
                        : 'bg-slate-800 hover:bg-slate-700 text-white'
                    }`}
                  >
                    <Play className="w-3 h-3 fill-current" />
                    <span>{isCompleted ? 'Scorecard' : canScore ? 'Score Match' : 'Watch Live'}</span>
                  </button>
                </div>
              </div>
            );

          })
        )}
      </div>

      {/* Older Matches Pagination Button */}
      {onLoadOlderMatches && filteredMatches.length > 0 && hasMoreOlderMatches && (
        <div className="flex justify-center py-4">
          <button
            onClick={onLoadOlderMatches}
            disabled={isLoadingOlderMatches}
            className="px-5 py-2.5 rounded-2xl bg-slate-900 border border-slate-800 text-slate-300 text-xs font-bold hover:bg-slate-800 cursor-pointer disabled:opacity-50"
          >
            {isLoadingOlderMatches ? 'Loading Matches...' : 'Load Older Matches'}
          </button>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {matchToDelete && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150">
          <div className="w-full max-w-sm rounded-3xl bg-slate-900 border border-slate-800 text-slate-100 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center gap-3 text-rose-400">
              <div className="w-10 h-10 rounded-2xl bg-rose-950/60 border border-rose-800/50 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5 text-rose-400" />
              </div>
              <div>
                <h3 className="font-black text-base text-white">Delete Match?</h3>
                <p className="text-[10px] text-slate-400">Realtime deletion</p>
              </div>
            </div>

            <div className="p-3 rounded-2xl bg-slate-950 border border-slate-800 text-xs space-y-1">
              <p className="font-bold text-white truncate">
                {matchToDelete.name || `${matchToDelete.teamA.name} vs ${matchToDelete.teamB.name}`}
              </p>
              <p className="text-rose-400 text-[11px] font-semibold flex items-center gap-1 mt-1">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>Scorecard data will be permanently erased.</span>
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setMatchToDelete(null)}
                className="py-2.5 rounded-xl bg-slate-800 text-slate-300 font-bold text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                className="py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-black text-xs cursor-pointer shadow-lg shadow-rose-600/30 flex items-center justify-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Share Squad / Match Card Modal — reuses the same ShareMatchCard
          component used inside live scoring. ShareMatchCard already
          detects match.status !== 'live' && !== 'completed' internally
          and renders the squad-lineup poster instead of a score poster,
          so no extra logic is needed here — just open it with the picked match. */}
      {tieMatch && onUpdateMatchResult && (
        <div className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl bg-slate-900 border border-slate-700 p-4 space-y-3 shadow-2xl">
            <div className="text-center space-y-1">
              <div className="text-sm font-black text-amber-300">Super Over winner chuno</div>
              <div className="text-[11px] text-slate-400">
                Match tie tha. Jo team Super Over jeeti, uspe dabao. Usko 2 point milenge aur doosri team ko 0.
              </div>
            </div>
            {[tieMatch.teamA, tieMatch.teamB].map((t) => (
              <button
                key={t.id}
                onClick={() => {
                  cricketAudio.playClick();
                  onUpdateMatchResult({
                    ...tieMatch,
                    result: {
                      ...tieMatch.result,
                      isTie: false,
                      winnerTeamId: t.id,
                      winnerTeamName: t.name,
                      summary: `Match TIED. ${t.name} won the Super Over! 🏆`,
                    },
                  });
                  setTieMatch(null);
                }}
                className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-sm cursor-pointer"
              >
                {t.name}
              </button>
            ))}
            <button
              onClick={() => setTieMatch(null)}
              className="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {momMatch && <MatchMomModal isOpen={true} onClose={() => setMomMatch(null)} match={momMatch} />}
      {posterMatch && (
        <MatchPostersModal
          isOpen={true}
          onClose={() => setPosterMatch(null)}
          match={posterMatch.match}
          initialMode={posterMatch.mode}
        />
      )}
      {shareMatch && (
        <ShareMatchCard
          isOpen={true}
          onClose={() => setShareMatch(null)}
          match={shareMatch}
          allPlayers={allPlayers}
        />
      )}
    </div>
  );
};
