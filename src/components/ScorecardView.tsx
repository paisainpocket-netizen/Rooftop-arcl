import React, { useState, useMemo } from 'react';
import { Match, Innings, BallOutcome } from '../types/cricket';
import { calculateMatchMVP } from '../utils/mvp';
import { Printer, Award, Sparkles, HelpCircle, Copy, Check, Share2 } from 'lucide-react';
import { cricketAudio } from '../utils/audio';
import { PointsSystemModal } from './PointsSystemModal';
import { WagonWheelView } from './WagonWheelView';

interface ScorecardViewProps {
  match: Match;
  onClose?: () => void;
  // Used only to look up player photos (already loaded in the app: no extra reads/writes).
  allPlayers?: { id: string; avatar?: string }[];
  // Tap on a player name opens his profile (profile is already loaded in the app: no extra reads).
  onOpenPlayer?: (playerId: string) => void;
}

type TabNo = 1 | 2 | 3 | 4;
type SubTab = 'scorecard' | 'partnerships' | 'overs' | 'mvp' | 'balls' | 'wagon';

const EMPTY_INN: any = {
  totalRuns: 0,
  totalWickets: 0,
  oversCompleted: 0,
  ballsInCurrentOver: 0,
  battingStats: {},
  bowlingStats: {},
  fallOfWickets: [],
  balls: [],
  extras: { total: 0 },
};

const ovText = (inn: any) => `${inn?.oversCompleted ?? 0}.${inn?.ballsInCurrentOver ?? 0}`;
const ordinal = (n: number) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : '4th');

// Round photo (player photo / team logo) with a coloured ring; falls back to initials.
const Photo: React.FC<{ src?: string; label: string; color: string; size?: number }> = ({ src, label, color, size = 32 }) => {
  const ok = !!src && (src.startsWith('data:') || src.startsWith('http'));
  return (
    <div
      className="rounded-full flex-none overflow-hidden flex items-center justify-center bg-slate-800 text-white font-black"
      style={{ width: size, height: size, border: `2px solid ${color}`, fontSize: Math.max(9, size * 0.34) }}
    >
      {ok ? (
        <img src={src} alt="" loading="lazy" className="w-full h-full object-cover" />
      ) : (
        <span>{(label || '?').replace(/[^A-Za-z0-9 ]/g, '').trim().slice(0, 2).toUpperCase() || '?'}</span>
      )}
    </div>
  );
};

// ---- Match poster (canvas, built on the phone; only photos stored as data URLs are drawn) ----
const loadImg = (src?: string): Promise<HTMLImageElement | null> =>
  new Promise((resolve) => {
    if (!src || !src.startsWith('data:')) return resolve(null);
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);
    im.src = src;
  });

const circleImg = (ctx: CanvasRenderingContext2D, im: HTMLImageElement, cx: number, cy: number, r: number) => {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  const sc = Math.max((2 * r) / im.width, (2 * r) / im.height);
  const w = im.width * sc;
  const h = im.height * sc;
  ctx.drawImage(im, cx - w / 2, cy - h / 2, w, h);
  ctx.restore();
};

const shareCanvas = async (canvas: HTMLCanvasElement, fileName: string, title: string) => {
  const blob: Blob = await new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('no blob'))), 'image/png')
  );
  const file = new File([blob], fileName, { type: 'image/png' });
  const nav: any = navigator;
  if (nav.canShare && nav.canShare({ files: [file] })) {
    await nav.share({ files: [file], title });
  } else {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  }
};

interface PosterPerson { name: string; line: string; team?: string; avatar?: string; color: string }
interface PosterTeam { name: string; color: string; logo?: string; scores: string[]; overs: string }

async function buildScorecardPoster(o: {
  tournament: string;
  where: string;
  teams: PosterTeam[];
  result: string;
  toss: string;
  pom: PosterPerson | null;
  bat: PosterPerson | null;
  bowl: PosterPerson | null;
}): Promise<HTMLCanvasElement> {
  const [l0, l1, pomI, batI, bowlI] = await Promise.all([
    loadImg(o.teams[0]?.logo),
    loadImg(o.teams[1]?.logo),
    loadImg(o.pom?.avatar),
    loadImg(o.bat?.avatar),
    loadImg(o.bowl?.avatar),
  ]);
  const W = 1080;
  const H = 1350;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  const fit = (t: string, maxW: number) => {
    if (ctx.measureText(t).width <= maxW) return t;
    let d = t;
    while (d.length > 3 && ctx.measureText(d + '…').width > maxW) d = d.slice(0, -1);
    return d.trim() + '…';
  };
  const initials = (n: string) => (n || '?').replace(/[^A-Za-z0-9 ]/g, '').trim().slice(0, 2).toUpperCase() || '?';
  const disc = (im: HTMLImageElement | null, label: string, cx: number, cy: number, r: number, ring: string) => {
    ctx.fillStyle = '#1e293b';
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    if (im) circleImg(ctx, im, cx, cy, r);
    else {
      ctx.fillStyle = '#fff';
      ctx.font = `900 ${Math.round(r * 0.7)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(initials(label), cx, cy + r * 0.25);
    }
    ctx.strokeStyle = ring;
    ctx.lineWidth = Math.max(5, r * 0.07);
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
  };

  // background, glow, frame
  ctx.fillStyle = '#04060b';
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W / 2, 0, 30, W / 2, 0, 820);
  glow.addColorStop(0, 'rgba(245,158,11,0.28)');
  glow.addColorStop(1, 'transparent');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, 900);
  ctx.strokeStyle = 'rgba(245,158,11,0.55)';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(22, 22, W - 44, H - 44);
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(36, 36, W - 72, H - 72);

  // header
  ctx.textAlign = 'center';
  ctx.save();
  ctx.fillStyle = '#e2e8f0';
  ctx.font = '900 24px sans-serif';
  ctx.letterSpacing = '6px';
  ctx.fillText('AMRITSAR ROOFTOP CRICKET LEAGUE', W / 2, 106);
  ctx.restore();
  ctx.fillStyle = '#fbbf24';
  ctx.font = '900 46px sans-serif';
  ctx.fillText(fit((o.tournament || '').toUpperCase(), W - 160), W / 2, 170);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '700 24px sans-serif';
  ctx.fillText(fit(o.where, W - 160), W / 2, 212);

  // teams
  const xs = [270, 810];
  const ims = [l0, l1];
  o.teams.slice(0, 2).forEach((t, i) => {
    disc(ims[i], t.name, xs[i], 360, 100, t.color);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f8fafc';
    ctx.font = '900 34px sans-serif';
    ctx.fillText(fit(t.name, 420), xs[i], 506);
    ctx.fillStyle = t.color;
    t.scores.slice(0, 2).forEach((sc, k) => {
      ctx.font = `900 ${t.scores.length > 1 ? 52 : 76}px monospace`;
      ctx.fillText(sc, xs[i], 580 + k * 62);
    });
    if (t.overs) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '700 26px sans-serif';
      ctx.fillText(t.overs, xs[i], 622);
    }
  });
  ctx.fillStyle = '#475569';
  ctx.font = '900 40px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('VS', W / 2, 380);

  // result
  if (o.result) {
    ctx.font = '900 32px sans-serif';
    const txt = fit(o.result, W - 200);
    const w = ctx.measureText(txt).width + 80;
    ctx.fillStyle = 'rgba(6,78,59,0.75)';
    ctx.beginPath(); ctx.roundRect(W / 2 - w / 2, 670, w, 70, 35); ctx.fill();
    ctx.strokeStyle = 'rgba(16,185,129,0.7)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.roundRect(W / 2 - w / 2, 670, w, 70, 35); ctx.stroke();
    ctx.fillStyle = '#6ee7b7';
    ctx.fillText(txt, W / 2, 715);
  }
  if (o.toss) {
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 24px sans-serif';
    ctx.fillText(fit(o.toss, W - 160), W / 2, 780);
  }

  // player of the match
  let y = 820;
  if (o.pom) {
    ctx.fillStyle = 'rgba(120,53,15,0.45)';
    ctx.beginPath(); ctx.roundRect(60, y, W - 120, 170, 32); ctx.fill();
    ctx.strokeStyle = 'rgba(245,158,11,0.6)';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.roundRect(60, y, W - 120, 170, 32); ctx.stroke();
    disc(pomI, o.pom.name, 190, y + 85, 60, o.pom.color);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fbbf24';
    ctx.font = '900 22px sans-serif';
    ctx.fillText('PLAYER OF THE MATCH', 290, y + 52);
    ctx.fillStyle = '#fff';
    ctx.font = '900 44px sans-serif';
    ctx.fillText(fit(o.pom.name, 700), 290, y + 104);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '700 26px sans-serif';
    ctx.fillText(fit([o.pom.team, o.pom.line].filter(Boolean).join('  ·  '), 700), 290, y + 142);
    y += 195;
  }

  // top scorer / best bowler
  const cards: [string, PosterPerson | null, HTMLImageElement | null][] = [
    ['TOP SCORER', o.bat, batI],
    ['BEST BOWLER', o.bowl, bowlI],
  ];
  cards.forEach(([label, pr, im], i) => {
    if (!pr) return;
    const x0 = 60 + i * 490;
    ctx.fillStyle = 'rgba(15,23,42,0.85)';
    ctx.beginPath(); ctx.roundRect(x0, y, 470, 160, 28); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.roundRect(x0, y, 470, 160, 28); ctx.stroke();
    disc(im, pr.name, x0 + 80, y + 80, 50, pr.color);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '900 20px sans-serif';
    ctx.fillText(label, x0 + 150, y + 50);
    ctx.fillStyle = '#fff';
    ctx.font = '900 32px sans-serif';
    ctx.fillText(fit(pr.name, 305), x0 + 150, y + 92);
    ctx.fillStyle = '#fbbf24';
    ctx.font = '900 36px monospace';
    ctx.fillText(pr.line, x0 + 150, y + 134);
  });

  // footer
  ctx.textAlign = 'center';
  ctx.strokeStyle = 'rgba(245,158,11,0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(300, H - 150); ctx.lineTo(W - 300, H - 150); ctx.stroke();
  ctx.fillStyle = '#e2e8f0';
  ctx.font = '900 28px sans-serif';
  ctx.fillText('@amritsarrooftopcricket', W / 2, H - 100);
  ctx.fillStyle = '#64748b';
  ctx.font = '700 20px sans-serif';
  ctx.fillText('ARCL ROOFTOP LEAGUE  ·  OFFICIAL SCORECARD', W / 2, H - 66);
  return c;
}

export const ScorecardView: React.FC<ScorecardViewProps> = ({ match, onClose, allPlayers, onOpenPlayer }) => {
  const m: any = match;
  const [activeInningsTab, setActiveInningsTab] = useState<TabNo>(1);
  const [selectedSubTab, setSelectedSubTab] = useState<SubTab>('scorecard');
  const [wagonBatterId, setWagonBatterId] = useState<string>('');
  const [selectedBallDetail, setSelectedBallDetail] = useState<BallOutcome | null>(null);
  const [showMvpRules, setShowMvpRules] = useState(false);
  const [copied, setCopied] = useState(false);
  const [posterBusy, setPosterBusy] = useState(false);

  const teamA: any = m?.teamA || { id: 'team-a', name: 'Team A', shortName: 'TMA', color: '#10b981', players: [] };
  const teamB: any = m?.teamB || { id: 'team-b', name: 'Team B', shortName: 'TMB', color: '#f59e0b', players: [] };
  const colorA = teamA.color || '#10b981';
  const colorB = teamB.color || '#f59e0b';

  const avatarMap = useMemo(() => {
    const mp = new Map<string, string>();
    (allPlayers || []).forEach((p) => {
      if (p && p.id && p.avatar) mp.set(p.id, p.avatar);
    });
    return mp;
  }, [allPlayers]);

  const isTeamABattingFirst =
    m?.tossWinnerTeamId === teamA.id ? m?.tossDecision === 'bat' : m?.tossDecision === 'bowl';
  const battingTeam1: any = isTeamABattingFirst ? teamA : teamB;
  const bowlingTeam1: any = battingTeam1.id === teamA.id ? teamB : teamA;
  const colorOf = (t: any) => (t?.id === teamA.id ? colorA : colorB);

  const followOn = m?.followOnDecision === 'enforce_follow_on';
  const isTest =
    !!m?.innings3 || m?.matchFormat === 'test' || String(m?.settings?.matchType || '').includes('Test');

  // Who bats in each innings (follow-on aware: after a follow-on the 2nd-innings team bats again).
  const teamForTab = (n: TabNo): any => {
    if (n === 1) return battingTeam1;
    if (n === 2) return bowlingTeam1;
    if (n === 3) return followOn ? bowlingTeam1 : battingTeam1;
    return followOn ? battingTeam1 : bowlingTeam1;
  };
  const innOf = (n: TabNo): any => (m?.[`innings${n}`] as any) || null;

  const tabs: TabNo[] = isTest ? [1, 2, ...(m?.innings3 ? [3 as TabNo] : []), ...(m?.innings4 ? [4 as TabNo] : [])] : [1, 2];

  const currentTabInnings: Innings = (innOf(activeInningsTab) || EMPTY_INN) as Innings;
  const cur: any = currentTabInnings;
  const currentTabBattingTeam = teamForTab(activeInningsTab);
  const currentColor = colorOf(currentTabBattingTeam);
  const fieldingTeam = currentTabBattingTeam.id === teamA.id ? teamB : teamA;

  const battingStatsList: any[] = Object.values(cur.battingStats || {}).sort(
    (a: any, b: any) => a.battingOrder - b.battingOrder
  );
  const bowlingStatsList: any[] = Object.values(cur.bowlingStats || {});
  const mvpScores = calculateMatchMVP(match);

  const handlePrint = () => window.print();

  // ---------- extras breakdown, boundaries (from ball-by-ball already on the phone) ----------
  const extrasBreak = useMemo(() => {
    const e = { wd: 0, nb: 0, b: 0, lb: 0, total: 0 };
    (cur.balls || []).forEach((bl: any) => {
      const r = Number(bl.extraRuns) || 0;
      if (bl.extraType === 'wide') e.wd += r;
      else if (bl.extraType === 'noBall') e.nb += r;
      else if (bl.extraType === 'bye') e.b += r;
      else if (bl.extraType === 'legBye') e.lb += r;
    });
    e.total = e.wd + e.nb + e.b + e.lb;
    return e;
  }, [cur.balls]);
  const boundaryStat = useMemo(() => {
    const f = battingStatsList.reduce((a: number, b: any) => a + (Number(b.fours) || 0), 0);
    const x = battingStatsList.reduce((a: number, b: any) => a + (Number(b.sixes) || 0), 0);
    const runs = f * 4 + x * 6;
    const total = Number(cur.totalRuns) || 0;
    return { f, x, runs, pct: total > 0 ? Math.round((runs / total) * 100) : 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur.battingStats, cur.totalRuns]);
  const extrasTotal = Math.max(Number(cur.extras?.total) || 0, extrasBreak.total);

  // ---------- did not bat ----------
  const didNotBat: string[] = useMemo(() => {
    const isA = currentTabBattingTeam.id === teamA.id;
    const squadIds: string[] | undefined = isA ? m?.playingSquadA : m?.playingSquadB;
    const all: any[] = currentTabBattingTeam.players || [];
    const pool = squadIds && squadIds.length ? squadIds.map((id) => all.find((p) => p.id === id)).filter(Boolean) : all;
    const batted = new Set(battingStatsList.map((b: any) => b.playerId));
    return pool.filter((p: any) => !batted.has(p.id)).map((p: any) => p.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTabBattingTeam.id, cur.battingStats, m?.playingSquadA, m?.playingSquadB]);

  // ---------- over-by-over + partnerships for the selected innings ----------
  const oversData = useMemo(() => {
    const map = new Map<number, { runs: number; wkts: number }>();
    (cur.balls || []).forEach((bl: any) => {
      const k = Number(bl.overNumber) || 0;
      const o = map.get(k) || { runs: 0, wkts: 0 };
      o.runs += (Number(bl.runsBat) || 0) + (Number(bl.extraRuns) || 0);
      if (bl.isWicket) o.wkts += 1;
      map.set(k, o);
    });
    return Array.from(map.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([over, v]) => ({ over: over + 1, ...v }));
  }, [cur.balls]);

  const stands = useMemo(() => {
    type Stand = { ids: string[]; names: string[]; runs: number; balls: number; r: number[]; wktBefore: number; ended: boolean };
    const out: Stand[] = [];
    let wk = 0;
    let curS: Stand | null = null;
    const flush = () => {
      if (curS) out.push(curS);
      curS = null;
    };
    (cur.balls || []).forEach((bl: any) => {
      if (!bl.strikerId || !bl.nonStrikerId || bl.strikerId === bl.nonStrikerId) {
        flush();
        return;
      }
      const key = [bl.strikerId, bl.nonStrikerId].sort().join('|');
      if (!curS || [curS.ids[0], curS.ids[1]].sort().join('|') !== key) {
        flush();
        curS = { ids: [bl.strikerId, bl.nonStrikerId], names: [String(bl.strikerName || ''), String(bl.nonStrikerName || '')], runs: 0, balls: 0, r: [0, 0], wktBefore: wk, ended: false };
      }
      const bat = Number(bl.runsBat) || 0;
      curS.runs += bat + (Number(bl.extraRuns) || 0);
      if (bl.isLegalDelivery) curS.balls += 1;
      const idx = curS.ids[0] === bl.strikerId ? 0 : 1;
      curS.r[idx] += bat;
      if (bl.isWicket) {
        wk += 1;
        curS.ended = true;
        flush();
      }
    });
    flush();
    return out.filter((s) => s.runs > 0 || s.balls > 0);
  }, [cur.balls]);

  // ---------- per-over snapshots for Ball by Ball (unchanged logic) ----------
  const overGroupsForBalls = useMemo(() => {
    const groups = new Map<number, any[]>();
    (cur.balls || []).forEach((b: any) => {
      const key = b.overNumber;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(b);
    });
    return groups;
  }, [cur.balls]);

  const overEndSnapshotsForBalls = useMemo(() => {
    const snapshots = new Map<number, any>();
    const batRuns: Record<string, number> = {};
    const batBalls: Record<string, number> = {};
    const bowlLegalBalls: Record<string, number> = {};
    const bowlRuns: Record<string, number> = {};
    const bowlWickets: Record<string, number> = {};
    const bowlMaidens: Record<string, number> = {};
    let teamLegalBalls = 0;
    let teamRuns = 0;
    let teamWickets = 0;
    let legalBallsSinceOverStart = 0;
    let runsThisOverForBowler = 0;

    (cur.balls || []).forEach((b: any) => {
      batRuns[b.strikerId] = (batRuns[b.strikerId] || 0) + b.runsBat;
      batBalls[b.strikerId] = (batBalls[b.strikerId] || 0) + (b.extraType === 'wide' ? 0 : 1);
      const bowlerRunsAdded = b.extraType === 'bye' || b.extraType === 'legBye' ? 0 : b.runsBat + b.extraRuns;
      bowlRuns[b.bowlerId] = (bowlRuns[b.bowlerId] || 0) + bowlerRunsAdded;
      runsThisOverForBowler += bowlerRunsAdded;
      if (b.isWicket && !['runout', 'timed_out', 'retired'].includes(b.wicketType || '')) {
        bowlWickets[b.bowlerId] = (bowlWickets[b.bowlerId] || 0) + 1;
      }
      teamRuns += b.runsBat + b.extraRuns;
      if (b.isWicket) teamWickets += 1;
      if (b.isLegalDelivery) {
        teamLegalBalls += 1;
        bowlLegalBalls[b.bowlerId] = (bowlLegalBalls[b.bowlerId] || 0) + 1;
        legalBallsSinceOverStart += 1;
        if (legalBallsSinceOverStart === 6) {
          if (runsThisOverForBowler === 0) bowlMaidens[b.bowlerId] = (bowlMaidens[b.bowlerId] || 0) + 1;
          const bOvers = Math.floor((bowlLegalBalls[b.bowlerId] || 0) / 6);
          const bBalls = (bowlLegalBalls[b.bowlerId] || 0) % 6;
          snapshots.set(b.overNumber, {
            strikerName: b.strikerName,
            strikerRuns: batRuns[b.strikerId] || 0,
            strikerBalls: batBalls[b.strikerId] || 0,
            nonStrikerName: b.nonStrikerName,
            nonStrikerRuns: batRuns[b.nonStrikerId] || 0,
            nonStrikerBalls: batBalls[b.nonStrikerId] || 0,
            bowlerName: b.bowlerName,
            bowlerFigure: `${bOvers}.${bBalls}-${bowlMaidens[b.bowlerId] || 0}-${bowlRuns[b.bowlerId] || 0}-${bowlWickets[b.bowlerId] || 0}`,
            teamOvers: Math.floor(teamLegalBalls / 6),
            teamRuns,
            teamWickets,
          });
          legalBallsSinceOverStart = 0;
          runsThisOverForBowler = 0;
        }
      }
    });
    return snapshots;
  }, [cur.balls]);

  // ---------- header numbers ----------
  const teamScores = (team: any) =>
    tabs
      .filter((n) => teamForTab(n).id === team.id)
      .map((n) => ({ n, inn: innOf(n) }))
      .filter((x) => x.inn && (x.n <= 2 || x.inn.totalRuns > 0 || (x.inn.balls || []).length > 0));

  const isLive = m?.status === 'live';

  const sumTeam = (team: any, upTo: number) =>
    tabs
      .filter((n) => n <= upTo && teamForTab(n).id === team.id)
      .reduce((s, n) => s + (Number(innOf(n)?.totalRuns) || 0), 0);

  // Chase / lead-trail line shown in the innings summary bar
  const situationLine = useMemo((): string => {
    const t = activeInningsTab;
    const team = teamForTab(t);
    const opp = team.id === teamA.id ? teamB : teamA;
    if (!isTest) {
      if (t === 2) {
        const target = (Number(innOf(1)?.totalRuns) || 0) + 1;
        const inn2 = innOf(2) || EMPTY_INN;
        if (isLive) {
          const need = target - (Number(inn2.totalRuns) || 0);
          const ballsLeft = Math.max(0, (Number(m?.totalOvers) || 0) * 6 - ((inn2.oversCompleted || 0) * 6 + (inn2.ballsInCurrentOver || 0)));
          if (need > 0) return `${team.name} need ${need} runs in ${ballsLeft} balls`;
        }
        return `Target: ${target}`;
      }
      return '';
    }
    if (t === 1) return '';
    const mine = sumTeam(team, t);
    const theirs = sumTeam(opp, t - 1);
    if (t === 4) {
      const target = theirs - sumTeam(team, 3) + 1;
      if (isLive) {
        const need = theirs - mine + 1;
        return need > 0 ? `${team.name} need ${need} runs to win` : `Target: ${target}`;
      }
      return `Target: ${target}`;
    }
    const diff = mine - theirs;
    return diff >= 0 ? `${team.name} lead by ${diff}` : `${team.name} trail by ${-diff}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeInningsTab, m, isLive, isTest, followOn]);

  // ---------- top performers + player of the match ----------
  const topBat = useMemo(() => {
    let best: any = null;
    tabs.forEach((n) => {
      Object.values(innOf(n)?.battingStats || {}).forEach((b: any) => {
        if (!best || b.runs > best.runs || (b.runs === best.runs && b.balls < best.balls)) best = { ...b, tab: n };
      });
    });
    return best && best.runs > 0 ? best : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m, tabs.length]);
  const topBowl = useMemo(() => {
    let best: any = null;
    tabs.forEach((n) => {
      Object.values(innOf(n)?.bowlingStats || {}).forEach((b: any) => {
        if (!best || b.wickets > best.wickets || (b.wickets === best.wickets && b.runs < best.runs)) best = { ...b, tab: n };
      });
    });
    return best && best.wickets > 0 ? best : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m, tabs.length]);

  const teamOfPlayer = (id: string, tab: number) => teamForTab(tab as TabNo);

  const pom = m?.result?.playerOfTheMatch;
  const pomLine = useMemo(() => {
    if (!pom) return '';
    let runs = 0, balls = 0, wk = 0, bat = false, bowl = false;
    tabs.forEach((n) => {
      const bs: any = Object.values(innOf(n)?.battingStats || {}).find((x: any) => x.playerId === pom.playerId);
      if (bs) { runs += bs.runs || 0; balls += bs.balls || 0; bat = true; }
      const bw: any = Object.values(innOf(n)?.bowlingStats || {}).find((x: any) => x.playerId === pom.playerId);
      if (bw) { wk += bw.wickets || 0; bowl = true; }
    });
    const parts: string[] = [];
    if (bat) parts.push(`${runs} (${balls})`);
    if (bowl && wk > 0) parts.push(`${wk} wkt${wk === 1 ? '' : 's'}`);
    return parts.join(' · ');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m, pom?.playerId]);

  const pomTeamColor = pom ? (pom.teamName === teamA.name ? colorA : pom.teamName === teamB.name ? colorB : '#f59e0b') : '#f59e0b';

  // "Kings 86/4 beat Avengers 74/7 by 12 runs"
  const matchLine = useMemo(() => {
    const res = m?.result;
    if (!res?.summary) return '';
    const sc = (t: any) => {
      const arr = teamScores(t);
      return arr.length ? arr.map((x) => `${x.inn.totalRuns}/${x.inn.totalWickets}`).join(' & ') : '';
    };
    const win = res.winnerTeamId === teamA.id ? teamA : res.winnerTeamId === teamB.id ? teamB : null;
    if (!win) return `${teamA.name} ${sc(teamA)} vs ${teamB.name} ${sc(teamB)} · ${res.summary}`;
    const lose = win.id === teamA.id ? teamB : teamA;
    const k = String(res.summary).indexOf(' by ');
    const margin = k >= 0 ? String(res.summary).slice(k) : '';
    return `${win.name} ${sc(win)} beat ${lose.name} ${sc(lose)}${margin}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m]);

  // One-line text summary that can be pasted to WhatsApp
  const summaryText = () => {
    const f = (t: any) => {
      const sc = teamScores(t);
      return sc.map((x) => `${x.inn.totalRuns}/${x.inn.totalWickets}`).join(' & ') || '-';
    };
    let txt = `🏏 ${teamA.name} ${f(teamA)} vs ${teamB.name} ${f(teamB)}`;
    if (matchLine) txt += `\n🏆 ${matchLine}`;
    else if (m?.result?.summary) txt += `\n🏆 ${m.result.summary}`;
    if (pom) txt += `\n⭐ Player of the Match: ${pom.playerName}${pomLine ? ` (${pomLine})` : ''}`;
    if (topBat) txt += `\n🏏 Top Scorer: ${topBat.playerName} ${topBat.runs} (${topBat.balls})`;
    if (topBowl) txt += `\n🎯 Best Bowler: ${topBowl.playerName} ${topBowl.wickets}/${topBowl.runs}`;
    return txt;
  };
  const copySummary = async () => {
    try {
      await navigator.clipboard.writeText(summaryText());
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Copy this summary:', summaryText());
    }
  };

  const sharePoster = async () => {
    try {
      setPosterBusy(true);
      cricketAudio.playClick();
      const tm = (t: any, col: string): PosterTeam => {
        const sc = teamScores(t);
        return {
          name: t.name,
          color: col,
          logo: t.logoUrl,
          scores: sc.map((x) => `${x.inn.totalRuns}/${x.inn.totalWickets}`),
          overs: sc.length === 1 ? `(${ovText(sc[0].inn)} ov)` : '',
        };
      };
      const canvas = await buildScorecardPoster({
        tournament: m?.tournamentName || 'ARCL Rooftop Cricket League',
        where: [m?.venue, m?.date].filter(Boolean).join('  ·  '),
        teams: [tm(teamA, colorA), tm(teamB, colorB)],
        result: matchLine || m?.result?.summary || '',
        toss: tossTeam ? `Toss: ${tossTeam.name} chose to ${m?.tossDecision === 'bat' ? 'bat' : 'bowl'}` : '',
        pom: pom ? { name: pom.playerName, line: pomLine, team: pom.teamName, avatar: avatarMap.get(pom.playerId), color: pomTeamColor } : null,
        bat: topBat
          ? { name: topBat.playerName, line: `${topBat.runs} (${topBat.balls})`, avatar: avatarMap.get(topBat.playerId), color: colorOf(teamOfPlayer(topBat.playerId, topBat.tab)) }
          : null,
        bowl: topBowl
          ? {
              name: topBowl.playerName,
              line: `${topBowl.wickets}/${topBowl.runs}`,
              avatar: avatarMap.get(topBowl.playerId),
              color: colorOf(teamOfPlayer(topBowl.playerId, topBowl.tab).id === teamA.id ? teamB : teamA),
            }
          : null,
      });
      await shareCanvas(canvas, `ARCL_${teamA.name}_vs_${teamB.name}.png`.replace(/\s+/g, '_'), `${teamA.name} vs ${teamB.name}`);
    } catch (e: any) {
      if (e?.name !== 'AbortError') {
        alert('Poster share nahi ho paya. Dobara try karo.');
      }
    } finally {
      setPosterBusy(false);
    }
  };

  const subTabs: { id: SubTab; label: string }[] = [
    { id: 'scorecard', label: 'Scorecard' },
    { id: 'partnerships', label: 'Partners' },
    { id: 'overs', label: 'Overs' },
    { id: 'mvp', label: 'MVP' },
    { id: 'balls', label: 'Ball by Ball' },
    { id: 'wagon', label: 'Wagon' },
  ];

  const maxOverRuns = Math.max(1, ...oversData.map((o) => o.runs));

  const InningsPicker = (
    <div className={`grid gap-2 ${tabs.length > 2 ? 'grid-cols-2' : 'grid-cols-2'}`}>
      {tabs.map((n) => {
        const inn = innOf(n) || EMPTY_INN;
        const tm = teamForTab(n);
        const on = activeInningsTab === n;
        return (
          <button
            key={n}
            onClick={() => setActiveInningsTab(n)}
            style={on ? { borderColor: colorOf(tm) } : undefined}
            className={`text-left rounded-xl px-3 py-2 border transition cursor-pointer ${
              on ? 'bg-slate-800' : 'bg-slate-900 border-slate-800 hover:border-slate-700'
            }`}
          >
            <span className={`block text-[11px] font-black truncate ${on ? 'text-white' : 'text-slate-400'}`}>
              {ordinal(n)} · {tm.name}
              {isTest && followOn && n === 3 ? ' (F/O)' : ''}
            </span>
            <span className="block font-mono font-black text-white text-sm">
              {inn.totalRuns}/{inn.totalWickets}{' '}
              <span className="text-[10px] text-slate-400 font-bold">({ovText(inn)})</span>
            </span>
          </button>
        );
      })}
    </div>
  );

  const TeamHead: React.FC<{ team: any; color: string }> = ({ team, color }) => {
    const sc = teamScores(team);
    const multi = sc.length > 1;
    return (
      <div className="flex-1 min-w-0 text-center">
        <div className="mx-auto mb-1.5 flex justify-center">
          <Photo src={team.logoUrl} label={team.shortName || team.name} color={color} size={56} />
        </div>
        <div className="text-xs sm:text-sm font-black text-white truncate">
          {team.name}
          {isTest && followOn && team.id === bowlingTeam1.id && (
            <span className="ml-1 align-middle text-[9px] font-black bg-orange-900 text-orange-300 rounded px-1.5 py-0.5">F/O</span>
          )}
        </div>
        {sc.length === 0 ? (
          <div className="font-mono text-slate-500 text-lg">-</div>
        ) : multi ? (
          sc.map((x) => (
            <div key={x.n} className="font-mono font-black text-sm sm:text-base leading-snug" style={{ color }}>
              <span className="text-[10px] text-slate-400 mr-1">{ordinal(x.n)}</span>
              {x.inn.totalRuns}/{x.inn.totalWickets}
            </div>
          ))
        ) : (
          <>
            <div className="font-mono font-black text-2xl sm:text-3xl leading-tight" style={{ color }}>
              {sc[0].inn.totalRuns}/{sc[0].inn.totalWickets}
            </div>
            <div className="font-mono text-[11px] text-slate-400">
              ({ovText(sc[0].inn)}{!isTest && m?.totalOvers ? ` / ${m.totalOvers}` : ''} ov)
            </div>
          </>
        )}
      </div>
    );
  };

  const tossTeam = m?.tossWinnerTeamId === teamA.id ? teamA : m?.tossWinnerTeamId === teamB.id ? teamB : null;

  return (
    <div className="sc-print space-y-4 text-slate-100 font-sans">
      <style>{`
        @media print {
          @page { margin: 10mm; }
          body * { visibility: hidden !important; }
          .sc-print, .sc-print * { visibility: visible !important; }
          *:has(.sc-print) { overflow: visible !important; max-height: none !important; position: static !important; transform: none !important; }
          .sc-print { position: absolute !important; left: 0; top: 0; width: 100%; background: #fff; filter: invert(1) hue-rotate(180deg); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          .sc-print img { filter: invert(1) hue-rotate(180deg); }
          .sc-noprint { display: none !important; }
        }
      `}</style>
      {/* Top bar */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] uppercase font-black px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 truncate">
          {isLive ? '● Live' : 'Official Match Centre'} · {m?.tournamentName || 'ARCL Rooftop Cricket League'}
        </span>
        <div className="sc-noprint flex items-center gap-2 flex-none">
          <button
            onClick={sharePoster}
            disabled={posterBusy}
            className="px-3 py-2 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 text-slate-950 text-xs font-black flex items-center gap-1.5 transition cursor-pointer disabled:opacity-60"
          >
            <Share2 className="w-4 h-4" />
            <span>{posterBusy ? 'Wait...' : 'Poster'}</span>
          </button>
          <button
            onClick={copySummary}
            className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
          >
            {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
            <span className="hidden sm:inline">{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <button
            onClick={handlePrint}
            className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span className="hidden sm:inline">Print</span>
          </button>
          {onClose && (
            <button
              onClick={onClose}
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold cursor-pointer"
            >
              ✕ Close
            </button>
          )}
        </div>
      </div>

      {/* Hero: both teams, result, toss */}
      <div className="rounded-3xl overflow-hidden border border-slate-800 bg-slate-900">
        <div className="h-1.5 flex"><div className="flex-1" style={{ background: colorA }} /><div className="flex-1" style={{ background: colorB }} /></div>
        <div className="p-4" style={{ background: `linear-gradient(135deg, ${colorA}30 0%, #0f172a 48%, ${colorB}30 100%)` }}>
          <div className="flex items-start justify-between gap-2">
            <TeamHead team={teamA} color={colorA} />
            <div className="pt-6 text-[11px] font-black text-slate-500">VS</div>
            <TeamHead team={teamB} color={colorB} />
          </div>
          {m?.result?.summary && (
            <div className="mt-3 rounded-xl bg-emerald-900/50 border border-emerald-500/40 px-3 py-2 text-center text-xs sm:text-sm font-black text-emerald-300">
              🏆 {m.result.summary}
            </div>
          )}
          {matchLine && (
            <p className="mt-2 text-center text-[11px] font-bold text-slate-300 leading-snug">{matchLine}</p>
          )}
          {m?.result?.summary && (topBat || topBowl) && (
            <p className="mt-2 text-center text-[11px] text-slate-400 leading-relaxed">
              {topBat && (
                <>
                  <span className="font-bold text-slate-200">{topBat.playerName}</span> top scored with{' '}
                  <span className="font-bold text-slate-200">{topBat.runs} ({topBat.balls})</span>.{' '}
                </>
              )}
              {topBowl && (
                <>
                  <span className="font-bold text-slate-200">{topBowl.playerName}</span> was the best bowler with{' '}
                  <span className="font-bold text-slate-200">{topBowl.wickets}/{topBowl.runs}</span>.
                </>
              )}
            </p>
          )}
          <p className="mt-2 text-center text-[10.5px] text-slate-400 leading-relaxed">
            {tossTeam ? `Toss: ${tossTeam.name} chose to ${m?.tossDecision === 'bat' ? 'bat' : 'bowl'} · ` : ''}
            {m?.venue || 'Rooftop Arena'} · {m?.date}
            {isTest && followOn ? ' · Follow-on enforced' : ''}
            {!isTest && m?.settings?.matchType ? ` · ${m.settings.matchType} (${m.totalOvers} Ov)` : ''}
          </p>
        </div>

        {pom && (
          <div className="flex items-center gap-3 px-4 py-3 border-t border-slate-800 bg-amber-950/30">
            <Photo src={avatarMap.get(pom.playerId)} label={pom.playerName} color={pomTeamColor} size={42} />
            <div className="min-w-0">
              <div className="text-[10px] font-black text-amber-300 flex items-center gap-1 uppercase tracking-wide">
                <Award className="w-3.5 h-3.5" /> Player of the Match
              </div>
              <div className="font-black text-white text-sm truncate">{pom.playerName}</div>
              <div className="text-[11px] text-slate-400 truncate">
                {pom.teamName}{pomLine ? ` · ${pomLine}` : ''}
              </div>
            </div>
          </div>
        )}

        {(topBat || topBowl) && (
          <div className="grid grid-cols-2 border-t border-slate-800 divide-x divide-slate-800">
            {topBat ? (
              <div className="flex items-center gap-2 p-3 min-w-0">
                <Photo src={avatarMap.get(topBat.playerId)} label={topBat.playerName} color={colorOf(teamOfPlayer(topBat.playerId, topBat.tab))} size={34} />
                <div className="min-w-0">
                  <div className="text-[9px] font-black text-slate-500 uppercase">Top Scorer</div>
                  <div className="text-xs font-black text-white truncate">{topBat.playerName}</div>
                  <div className="text-[11px] font-mono text-emerald-400">{topBat.runs} ({topBat.balls})</div>
                </div>
              </div>
            ) : <div />}
            {topBowl ? (
              <div className="flex items-center gap-2 p-3 min-w-0">
                <Photo src={avatarMap.get(topBowl.playerId)} label={topBowl.playerName} color={colorOf(teamOfPlayer(topBowl.playerId, topBowl.tab).id === teamA.id ? teamB : teamA)} size={34} />
                <div className="min-w-0">
                  <div className="text-[9px] font-black text-slate-500 uppercase">Best Bowler</div>
                  <div className="text-xs font-black text-white truncate">{topBowl.playerName}</div>
                  <div className="text-[11px] font-mono text-emerald-400">{topBowl.wickets}/{topBowl.runs}</div>
                </div>
              </div>
            ) : <div />}
          </div>
        )}
      </div>

      {/* Main tabs */}
      <div className="sc-noprint flex items-center gap-1 bg-slate-950 p-1 rounded-2xl border border-slate-800 overflow-x-auto">
        {subTabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setSelectedSubTab(t.id)}
            className={`flex-1 px-2.5 py-2 rounded-xl text-[10.5px] sm:text-xs font-black transition cursor-pointer whitespace-nowrap ${
              selectedSubTab === t.id
                ? 'bg-emerald-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Innings picker for the tabs that depend on an innings */}
      {(selectedSubTab === 'scorecard' || selectedSubTab === 'partnerships' || selectedSubTab === 'overs' || selectedSubTab === 'balls' || selectedSubTab === 'wagon') && InningsPicker}

      {/* ---------------- SCORECARD ---------------- */}
      {selectedSubTab === 'scorecard' && (
        <div className="space-y-4">
          {situationLine && (
            <div className="rounded-xl bg-amber-950/30 border border-amber-500/30 px-3 py-2 text-center text-xs font-black text-amber-300">
              {situationLine}
            </div>
          )}

          <div className="rounded-2xl border border-slate-800 bg-slate-950 overflow-hidden">
            <div className="px-3 py-2.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between">
              <span className="font-black text-[11px] uppercase tracking-wider text-slate-300">
                Batting · {currentTabBattingTeam.name}
              </span>
              <span className="text-[11px] font-mono text-slate-400">
                RR{' '}
                {cur.oversCompleted > 0 || cur.ballsInCurrentOver > 0
                  ? (cur.totalRuns / (cur.oversCompleted + cur.ballsInCurrentOver / 6)).toFixed(2)
                  : '0.00'}
              </span>
            </div>
            <div className="grid grid-cols-[1fr_34px_34px_26px_26px_42px] gap-x-1 px-3 py-1.5 bg-slate-900/60 text-[9.5px] uppercase font-black text-slate-500 border-b border-slate-800">
              <span>Batter</span>
              <span className="text-right">R</span>
              <span className="text-right">B</span>
              <span className="text-right">4s</span>
              <span className="text-right">6s</span>
              <span className="text-right">SR</span>
            </div>
            {battingStatsList.length === 0 ? (
              <p className="p-4 text-center text-slate-500 italic text-xs">No batting data recorded yet.</p>
            ) : (
              battingStatsList.map((b: any) => (
                <div
                  key={b.playerId}
                  className="grid grid-cols-[1fr_34px_34px_26px_26px_42px] gap-x-1 items-center px-3 py-2 border-b border-slate-800/60 last:border-b-0 text-xs font-mono"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Photo src={avatarMap.get(b.playerId)} label={b.playerName} color={currentColor} size={30} />
                    <div className="min-w-0 font-sans">
                      <div
                        className={`font-bold text-slate-100 text-[12.5px] truncate ${onOpenPlayer ? 'cursor-pointer active:text-emerald-300' : ''}`}
                        onClick={onOpenPlayer ? () => onOpenPlayer(b.playerId) : undefined}
                      >
                        {b.playerName} {!b.isOut && <span className="text-emerald-400">*</span>}
                        {onOpenPlayer && <span className="text-slate-500 font-normal"> ›</span>}
                      </div>
                      <div className={`text-[10px] truncate ${b.isOut ? 'text-rose-300' : 'text-emerald-400 font-black'}`}>
                        {b.isOut ? b.dismissalText || 'out' : 'not out'}
                      </div>
                      {Number(b.balls) > 0 && (
                        <div className="mt-1 h-[3px] w-full max-w-[120px] rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-emerald-500"
                            style={{ width: `${Math.max(4, Math.min(100, Number(b.strikeRate) / 2))}%` }}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                  <span className="text-right font-black text-white">{b.runs}</span>
                  <span className="text-right text-slate-400">{b.balls}</span>
                  <span className="text-right text-slate-300">{b.fours}</span>
                  <span className="text-right text-slate-100 font-bold">{b.sixes}</span>
                  <span className="text-right text-slate-300">{b.strikeRate}</span>
                </div>
              ))
            )}
            <div className="px-3 py-2 text-[11px] text-slate-400 border-t border-slate-800 bg-slate-900/40 leading-relaxed">
              <span className="font-black text-slate-200">Extras {extrasTotal}</span>{' '}
              (wd {extrasBreak.wd}, nb {extrasBreak.nb}, b {extrasBreak.b}, lb {extrasBreak.lb})
              {boundaryStat.runs > 0 && (
                <div className="mt-0.5">
                  <span className="font-black text-slate-200">Boundaries:</span> {boundaryStat.f} fours, {boundaryStat.x} sixes ·{' '}
                  {boundaryStat.runs} runs ({boundaryStat.pct}%)
                </div>
              )}
              {didNotBat.length > 0 && (
                <div className="mt-0.5">
                  <span className="font-black text-slate-200">Did not bat:</span> {didNotBat.join(', ')}
                </div>
              )}
            </div>
            <div className="flex items-center justify-between px-3 py-2.5 bg-slate-900 border-t border-slate-800">
              <span className="font-black text-xs text-white">
                TOTAL
                {cur.isDeclared && (
                  <span className="ml-2 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[9px] font-black align-middle">DECLARED</span>
                )}
              </span>
              <span className="font-mono font-black text-sm" style={{ color: currentColor }}>
                {cur.totalRuns}/{cur.totalWickets}{cur.isDeclared ? ' d' : ''} ({ovText(cur)}{!isTest && m?.totalOvers ? ` / ${m.totalOvers}` : ''} ov)
              </span>
            </div>
          </div>

          {Array.isArray(cur.fallOfWickets) && cur.fallOfWickets.length > 0 && (
            <div className="p-3 rounded-2xl bg-slate-950 border border-slate-800">
              <span className="text-[11px] uppercase font-black text-slate-400 block mb-2">Fall of Wickets</span>
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {cur.fallOfWickets.map((fow: any) => (
                  <span key={fow.wicketNumber} className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-300">
                    <strong className="text-rose-400 font-mono">{fow.score}-{fow.wicketNumber}</strong> {fow.playerName} ({fow.over} ov)
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-2xl border border-slate-800 bg-slate-950 overflow-hidden">
            <div className="px-3 py-2.5 bg-slate-900 border-b border-slate-800 font-black text-[11px] uppercase tracking-wider text-slate-300">
              Bowling · {fieldingTeam.name}
            </div>
            <div className="grid grid-cols-[1fr_38px_24px_32px_24px_42px] gap-x-1 px-3 py-1.5 bg-slate-900/60 text-[9.5px] uppercase font-black text-slate-500 border-b border-slate-800">
              <span>Bowler</span>
              <span className="text-right">O</span>
              <span className="text-right">M</span>
              <span className="text-right">R</span>
              <span className="text-right">W</span>
              <span className="text-right">Econ</span>
            </div>
            {bowlingStatsList.length === 0 ? (
              <p className="p-4 text-center text-slate-500 italic text-xs">No bowling data recorded yet.</p>
            ) : (
              bowlingStatsList.map((bw: any) => (
                <div
                  key={bw.playerId}
                  className="grid grid-cols-[1fr_38px_24px_32px_24px_42px] gap-x-1 items-center px-3 py-2 border-b border-slate-800/60 last:border-b-0 text-xs font-mono"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Photo src={avatarMap.get(bw.playerId)} label={bw.playerName} color={colorOf(fieldingTeam)} size={30} />
                    <div className="min-w-0 font-sans">
                      <div
                        className={`font-bold text-slate-100 text-[12.5px] truncate ${onOpenPlayer ? 'cursor-pointer active:text-emerald-300' : ''}`}
                        onClick={onOpenPlayer ? () => onOpenPlayer(bw.playerId) : undefined}
                      >
                        {bw.playerName}
                        {onOpenPlayer && <span className="text-slate-500 font-normal"> ›</span>}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {(() => {
                          const legal = Number(bw.overs) * 6 + Number(bw.balls);
                          const pct = legal > 0 ? Math.round((Number(bw.dots) * 100) / legal) : 0;
                          return `0s ${bw.dots}${legal > 0 ? ` (${pct}%)` : ''} · wd ${bw.wides} · nb ${bw.noBalls}`;
                        })()}
                      </div>
                    </div>
                  </div>
                  <span className="text-right text-slate-300">{bw.overs}.{bw.balls}</span>
                  <span className="text-right text-slate-400">{bw.maidens}</span>
                  <span className="text-right text-slate-200">{bw.runs}</span>
                  <span className="text-right font-black text-emerald-400">{bw.wickets}</span>
                  <span className="text-right text-slate-300">{bw.economy}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ---------------- PARTNERSHIPS ---------------- */}
      {selectedSubTab === 'partnerships' && (
        <div className="rounded-2xl border border-slate-800 bg-slate-950 overflow-hidden">
          <div className="px-3 py-2.5 bg-slate-900 border-b border-slate-800 font-black text-[11px] uppercase tracking-wider text-slate-300">
            Partnerships · {currentTabBattingTeam.name}
          </div>
          {stands.length === 0 ? (
            <p className="p-4 text-center text-slate-500 italic text-xs">No partnership yet.</p>
          ) : (
            stands.map((s, i) => {
              const extra = Math.max(0, s.runs - s.r[0] - s.r[1]);
              const tot = Math.max(1, s.r[0] + s.r[1] + extra);
              return (
                <div key={i} className="px-3 py-3 border-b border-slate-800/60 last:border-b-0">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-black text-white truncate pr-2">
                      {s.names[0]} & {s.names[1]}
                    </span>
                    <span className="font-mono font-black text-white flex-none">
                      {s.runs} <span className="text-slate-400 font-bold">({s.balls})</span>
                    </span>
                  </div>
                  <div className="flex h-2.5 rounded-full overflow-hidden bg-slate-800 mt-1.5">
                    <div style={{ width: `${(s.r[0] / tot) * 100}%`, background: currentColor }} />
                    <div style={{ width: `${(s.r[1] / tot) * 100}%`, background: currentColor, opacity: 0.45 }} />
                    <div style={{ width: `${(extra / tot) * 100}%` }} className="bg-slate-500" />
                  </div>
                  <div className="flex justify-between text-[10px] font-mono text-slate-400 mt-1">
                    <span>{s.names[0]} {s.r[0]}</span>
                    <span className="text-slate-500">{s.ended ? `${s.wktBefore + 1}${['st','nd','rd'][s.wktBefore] || 'th'} wkt` : 'not out'}{extra > 0 ? ` · extras ${extra}` : ''}</span>
                    <span>{s.names[1]} {s.r[1]}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* ---------------- OVERS ---------------- */}
      {/* ---------------- WAGON WHEEL ---------------- */}
      {selectedSubTab === 'wagon' && (() => {
        const allBalls: any[] = Array.isArray(cur?.balls) ? cur.balls : [];
        // only shots where a direction was recorded are drawn
        const shots = allBalls.filter((b) => b && b.shotZone);
        const batters = Object.values(cur?.battingStats || {}).filter((b: any) =>
          shots.some((x) => x.strikerId === b.playerId)
        ) as any[];
        const chosen = batters.find((b) => b.playerId === wagonBatterId) ? wagonBatterId : '';
        const chosenName = batters.find((b) => b.playerId === chosen)?.playerName;
        return (
          <div className="space-y-2">
            {batters.length > 0 && (
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                <button
                  onClick={() => setWagonBatterId('')}
                  className={`flex-shrink-0 px-3 py-1.5 rounded-full text-[11px] font-black border ${
                    !chosen ? 'bg-emerald-600 text-white border-emerald-500' : 'bg-slate-900 text-slate-300 border-slate-700'
                  }`}
                >
                  All batters
                </button>
                {batters.map((b: any) => (
                  <button
                    key={b.playerId}
                    onClick={() => setWagonBatterId(b.playerId)}
                    className={`flex-shrink-0 px-3 py-1.5 rounded-full text-[11px] font-black border ${
                      chosen === b.playerId ? 'bg-emerald-600 text-white border-emerald-500' : 'bg-slate-900 text-slate-300 border-slate-700'
                    }`}
                  >
                    {b.playerName}
                  </button>
                ))}
              </div>
            )}
            {shots.length === 0 ? (
              <p className="p-4 text-center text-slate-500 italic text-xs rounded-2xl border border-slate-800 bg-slate-950">
                No shot direction recorded yet.
              </p>
            ) : (
              <WagonWheelView balls={shots} batterId={chosen || undefined} batterName={chosenName} isDarkMode={true} />
            )}
            <p className="text-[10px] text-slate-500 text-center">Only shots with a selected direction are shown.</p>
          </div>
        );
      })()}

      {selectedSubTab === 'overs' && (
        <div className="rounded-2xl border border-slate-800 bg-slate-950 overflow-hidden">
          <div className="px-3 py-2.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between">
            <span className="font-black text-[11px] uppercase tracking-wider text-slate-300">Over by over · {currentTabBattingTeam.name}</span>
            <span className="text-[10px] text-slate-500">runs · 🔴 wicket</span>
          </div>
          {oversData.length === 0 ? (
            <p className="p-4 text-center text-slate-500 italic text-xs">No over yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <div className="flex items-end gap-1.5 px-3 pt-8 pb-1" style={{ height: 150, minWidth: oversData.length * 26 + 24 }}>
                {oversData.map((o) => (
                  <div key={o.over} className="flex-1 min-w-[20px] h-full flex flex-col justify-end items-center relative">
                    <span className="text-[9px] font-mono text-slate-400 mb-0.5">{o.runs}{o.wkts > 0 ? '🔴'.repeat(Math.min(o.wkts, 3)) : ''}</span>
                    <div
                      className="w-full rounded-t"
                      style={{ height: `${Math.max(4, (o.runs / maxOverRuns) * 88)}px`, background: currentColor }}
                    />
                  </div>
                ))}
              </div>
              <div className="flex gap-1.5 px-3 pb-3" style={{ minWidth: oversData.length * 26 + 24 }}>
                {oversData.map((o) => (
                  <div key={o.over} className="flex-1 min-w-[20px] text-center text-[9px] font-mono text-slate-500">{o.over}</div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ---------------- MVP ---------------- */}
      {selectedSubTab === 'mvp' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h3 className="font-black text-sm text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-amber-400" />
                <span>Super Stars • Match MVP</span>
              </h3>
              <button
                onClick={() => setShowMvpRules(true)}
                className="text-xs text-amber-400 underline font-bold cursor-pointer flex items-center gap-1"
              >
                <HelpCircle className="w-3.5 h-3.5" />
                <span>Rules</span>
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-950 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-sans">
                <thead className="bg-slate-900 text-slate-400 uppercase text-[10px] border-b border-slate-800">
                  <tr>
                    <th className="p-3 w-12 text-center">#</th>
                    <th className="p-3">Player</th>
                    <th className="p-3 text-right font-mono">Bat</th>
                    <th className="p-3 text-right font-mono">Bowl</th>
                    <th className="p-3 text-right font-mono">Field</th>
                    <th className="p-3 text-right font-mono font-black text-amber-400">Pts</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {mvpScores.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-4 text-center text-slate-500 italic">
                        No match performance recorded yet.
                      </td>
                    </tr>
                  ) : (
                    mvpScores.map((p: any, idx: number) => {
                      const isMom = m?.result?.playerOfTheMatch?.playerId === p.playerId;
                      const tc = p.teamName === teamA.name ? colorA : p.teamName === teamB.name ? colorB : '#64748b';
                      return (
                        <tr key={p.playerId} className={`hover:bg-slate-900/60 transition ${idx === 0 ? 'bg-amber-500/10' : isMom ? 'bg-emerald-500/10' : ''}`}>
                          <td className="p-3 text-center">
                            {idx === 0 ? (
                              <span className="w-6 h-6 rounded-full bg-amber-400 text-slate-950 font-black text-xs inline-flex items-center justify-center shadow">1</span>
                            ) : idx === 1 ? (
                              <span className="w-6 h-6 rounded-full bg-slate-300 text-slate-950 font-black text-xs inline-flex items-center justify-center">2</span>
                            ) : idx === 2 ? (
                              <span className="w-6 h-6 rounded-full bg-amber-700 text-white font-black text-xs inline-flex items-center justify-center">3</span>
                            ) : (
                              <span className="text-slate-500 font-mono font-bold">#{idx + 1}</span>
                            )}
                          </td>
                          <td className="p-3">
                            <div className="flex items-center gap-2">
                              <Photo src={avatarMap.get(p.playerId)} label={p.playerName} color={tc} size={32} />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-bold text-white text-xs truncate">{p.playerName}</span>
                                  {isMom && (
                                    <span className="px-1.5 rounded bg-amber-400 text-slate-950 font-black text-[9px]">MOM</span>
                                  )}
                                </div>
                                <span className="text-[10px] text-slate-400 block">
                                  {p.teamName} • {p.battingSummary || '0 runs'} • {p.bowlingSummary || '0 wkts'}
                                </span>
                              </div>
                            </div>
                          </td>
                          <td className="p-3 text-right font-mono text-slate-200 font-bold">{p.battingPoints}</td>
                          <td className="p-3 text-right font-mono text-slate-200 font-bold">{p.bowlingPoints}</td>
                          <td className="p-3 text-right font-mono text-slate-200 font-bold">{p.fieldingPoints}</td>
                          <td className="p-3 text-right font-mono font-black text-amber-400 text-sm">{p.totalPoints}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ---------------- BALL BY BALL ---------------- */}
      {selectedSubTab === 'balls' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-black text-sm text-white">Ball by Ball History</h3>
            <span className="text-xs text-slate-400 font-mono">{(cur.balls || []).length} deliveries</span>
          </div>

          <div className="space-y-3 max-h-[32rem] overflow-y-auto pr-1">
            {(cur.balls || []).length === 0 ? (
              <p className="text-center text-slate-500 italic py-6">No deliveries in this innings yet.</p>
            ) : (
              (() => {
                const sortedOverNumbers = Array.from(overGroupsForBalls.keys()).sort((a, b) => b - a);
                return sortedOverNumbers.map((overNum) => {
                  const ballsInOver = overGroupsForBalls.get(overNum)!;
                  const snap = overEndSnapshotsForBalls.get(overNum);
                  return (
                    <div key={overNum} className="space-y-1.5">
                      {snap && (
                        <div className="rounded-2xl bg-slate-900/60 border border-slate-800 p-3 space-y-2">
                          <div className="flex flex-wrap gap-1.5">
                            {ballsInOver.map((b: any) => (
                              <span
                                key={b.id}
                                className={`w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-mono font-black ${
                                  b.isWicket
                                    ? 'bg-rose-600 text-white'
                                    : b.isSix
                                    ? 'bg-purple-600 text-white'
                                    : b.isFour
                                    ? 'bg-blue-600 text-white'
                                    : b.extraType !== 'none'
                                    ? 'bg-transparent border border-slate-500 text-slate-300'
                                    : 'bg-slate-700 text-slate-200'
                                }`}
                              >
                                {b.isWicket
                                  ? 'W'
                                  : b.extraType === 'wide'
                                  ? 'Wd'
                                  : b.extraType === 'noBall'
                                  ? 'Nb'
                                  : b.extraType === 'bye'
                                  ? 'B'
                                  : b.extraType === 'legBye'
                                  ? 'Lb'
                                  : b.runsBat}
                              </span>
                            ))}
                          </div>
                          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs border-t border-slate-800 pt-2">
                            <span className="text-slate-200 font-bold truncate">
                              {snap.strikerName} <span className="text-slate-400 font-mono">{snap.strikerRuns}({snap.strikerBalls})</span>
                            </span>
                            <span className="text-slate-200 font-bold truncate text-right">{snap.bowlerName}</span>
                            <span className="text-slate-200 font-bold truncate">
                              {snap.nonStrikerName} <span className="text-slate-400 font-mono">{snap.nonStrikerRuns}({snap.nonStrikerBalls})</span>
                            </span>
                            <span className="text-slate-400 font-mono text-right">{snap.bowlerFigure}</span>
                          </div>
                          <div className="flex items-center justify-between border-t border-slate-800 pt-2 text-[11px] font-black">
                            <span className="text-emerald-400">Overs {snap.teamOvers}</span>
                            <span className="text-emerald-400">Runs {snap.teamRuns}</span>
                            <span className="text-emerald-400">Score {snap.teamRuns}-{snap.teamWickets}</span>
                          </div>
                        </div>
                      )}

                      {[...ballsInOver].reverse().map((b: any) => (
                        <div
                          key={b.id}
                          onClick={() => setSelectedBallDetail(b)}
                          className={`p-3 rounded-2xl border flex items-center justify-between transition cursor-pointer ${
                            b.isWicket
                              ? 'bg-rose-950/30 border-rose-800/60 hover:bg-rose-950/50'
                              : b.isSix
                              ? 'bg-purple-950/30 border-purple-800/60 hover:bg-purple-950/50'
                              : b.isFour
                              ? 'bg-emerald-950/30 border-emerald-800/60 hover:bg-emerald-950/50'
                              : 'bg-slate-950 border-slate-800 hover:bg-slate-900'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="w-8 h-8 flex-none rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center font-mono font-black text-xs text-white">
                              {b.displayOver}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-bold text-white truncate">{b.bowlerName} to {b.strikerName}</span>
                                {b.isWicket && (
                                  <span className="px-1.5 rounded bg-rose-600 text-white font-black text-[9px] uppercase">Wicket</span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-400 max-w-md">{b.commentary}</p>
                            </div>
                          </div>
                          <div className="text-right flex-none pl-2">
                            <span className={`text-base font-black font-mono ${b.isWicket ? 'text-rose-400' : b.isSix ? 'text-purple-400' : b.isFour ? 'text-emerald-400' : 'text-white'}`}>
                              {b.isWicket ? 'W' : b.extraType === 'wide' ? `${b.extraRuns}wd` : b.extraType === 'noBall' ? `${b.runsBat + b.extraRuns}nb` : b.extraType === 'bye' ? `${b.extraRuns}b` : b.extraType === 'legBye' ? `${b.extraRuns}lb` : b.runsBat}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                });
              })()
            )}
          </div>
        </div>
      )}

      {/* BALL DETAIL MODAL */}
      {selectedBallDetail && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-3xl bg-slate-900 border border-slate-800 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="font-black text-white text-base">Ball Detail • Over {selectedBallDetail.displayOver}</h4>
              <button onClick={() => setSelectedBallDetail(null)} className="text-slate-400 hover:text-white font-bold">✕</button>
            </div>
            <div className="space-y-2 text-xs">
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-slate-400 block text-[10px] uppercase font-bold">Commentary</span>
                <p className="font-bold text-white text-sm mt-0.5">{selectedBallDetail.commentary}</p>
              </div>
              <div className="grid grid-cols-2 gap-2 font-mono">
                <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                  <span className="text-slate-400 text-[10px] block font-sans">Bowler</span>
                  <span className="font-bold text-slate-100 text-xs">{selectedBallDetail.bowlerName}</span>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                  <span className="text-slate-400 text-[10px] block font-sans">Striker</span>
                  <span className="font-bold text-emerald-400 text-xs">{selectedBallDetail.strikerName}</span>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                  <span className="text-slate-400 text-[10px] block font-sans">Runs Off Bat</span>
                  <span className="font-bold text-white text-xs">{selectedBallDetail.runsBat}</span>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                  <span className="text-slate-400 text-[10px] block font-sans">Extras</span>
                  <span className="font-bold text-amber-400 text-xs">
                    {selectedBallDetail.extraType !== 'none' ? `${selectedBallDetail.extraRuns} (${selectedBallDetail.extraType})` : '0'}
                  </span>
                </div>
              </div>
            </div>
            <button
              onClick={() => setSelectedBallDetail(null)}
              className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* MVP RULES MODAL */}
      <PointsSystemModal isOpen={showMvpRules} onClose={() => setShowMvpRules(false)} />
    </div>
  );
};
