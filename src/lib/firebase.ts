/**
 * Firebase Integration for Amritsar Rooftop Cricket League (ARCL)
 * Provides real-time cloud database synchronization for live scoring,
 * teams, players, and tournaments with automatic offline fallback and quota protection.
 */

import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentSingleTabManager,
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot,
  getDocs,
  writeBatch,
  query,
  orderBy,
  where,
  limit,
  startAfter,
  getCountFromServer,
  getDocFromServer,
  getDocsFromServer,
  getDocsFromCache,
  deleteField,
  arrayUnion,
  Firestore,
} from 'firebase/firestore';
import { Match, Team, Tournament, Player } from '../types/cricket';
import firebaseConfigJson from '../../firebase-applet-config.json';

// Firebase configuration from auto-generated config
const firebaseConfig = {
  apiKey: firebaseConfigJson.apiKey,
  authDomain: firebaseConfigJson.authDomain,
  projectId: firebaseConfigJson.projectId,
  storageBucket: firebaseConfigJson.storageBucket,
  messagingSenderId: firebaseConfigJson.messagingSenderId,
  appId: firebaseConfigJson.appId,
};

// Initialize Firebase App instance
const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// Initialize Firestore with a SINGLE-TAB persistent local cache (IndexedDB).
// Why single-tab: the multi-tab manager also writes a small note for every
// pending score update into the phone's localStorage (only ~5 MB). When that
// space ran out, Firestore stopped saving scores. The single-tab manager keeps
// everything in IndexedDB only, so a full localStorage can no longer stop
// scoring. If a second tab is opened, Firestore automatically falls back to a
// memory cache in that tab (a few more reads, but nothing breaks).
// (Older note, kept for history) MULTI-TAB persistent local cache. The old
// enableIndexedDbPersistence() only worked in a single browser tab — the
// moment a second tab/window of the same app was opened (very common while
// testing across multiple tabs), persistence silently failed in that second
// tab and EVERY read went straight to the server at full cost. This was a
// major contributor to burning through the daily free quota. The modern
// persistentMultipleTabManager lets any number of open tabs safely share one
// local cache, so reloads and extra tabs stop re-billing full reads.
const dbId = firebaseConfigJson.firestoreDatabaseId;
const useNamedDb = Boolean(dbId && dbId !== '(default)' && dbId.trim() !== '');

let dbInstance: Firestore;
try {
  const settings = {
    localCache: persistentLocalCache({ tabManager: persistentSingleTabManager(undefined) }),
  };
  dbInstance = useNamedDb ? initializeFirestore(app, settings, dbId) : initializeFirestore(app, settings);
} catch (e) {
  // Falls back to a plain (non-persistent) Firestore instance if the
  // browser doesn't support persistence (e.g. some private/incognito modes)
  // or persistence was already initialized elsewhere.
  console.warn('Firestore persistent cache unavailable, using default instance:', e);
  dbInstance = useNamedDb ? getFirestore(app, dbId) : getFirestore(app);
}
export const db: Firestore = dbInstance;

// Collections references
export const COLLECTIONS = {
  MATCHES: 'matches',
  TEAMS: 'teams',
  PLAYERS: 'players',
  TOURNAMENTS: 'tournaments',
  SETTINGS: 'system_settings',
} as const;

// Quota state tracker with daily persistence check
const TODAY_KEY = typeof window !== 'undefined' ? new Date().toDateString() : '';
// Only start "exceeded" if we actually recorded a quota hit earlier TODAY.
// A saved date from a previous day means the daily quota has since reset,
// so we start fresh and let Firebase connect normally.
function readStoredQuotaExceededToday(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    const savedDate = localStorage.getItem('arcl_quota_exceeded_date');
    return savedDate === TODAY_KEY;
  } catch {
    return false;
  }
}
let isQuotaExceeded = readStoredQuotaExceededToday();
const quotaListeners: Array<(exceeded: boolean) => void> = [];

export function isFirestoreQuotaExceeded(): boolean {
  return isQuotaExceeded;
}

export function onQuotaStateChange(listener: (exceeded: boolean) => void) {
  quotaListeners.push(listener);
  return () => {
    const idx = quotaListeners.indexOf(listener);
    if (idx !== -1) quotaListeners.splice(idx, 1);
  };
}

function handleQuotaError(err: any) {
  const errMsg = err?.message || String(err);
  // IMPORTANT: only a genuine daily-quota exhaustion should permanently
  // disable cloud sync for the rest of the day. 'unavailable' is Firestore's
  // generic "couldn't reach the backend right now" code — it fires on
  // ordinary, temporary things like a rooftop WiFi drop or switching from
  // WiFi to mobile data mid-match. Treating it the same as quota-exhaustion
  // used to silently and PERMANENTLY switch that phone to offline-only mode
  // for the rest of the day (even after the network came back), which is
  // exactly why one phone's brief signal drop made scoring/deletes/etc.
  // stop reaching it: real-time sync AND writes were both switched off and
  // never retried. The Firestore SDK already auto-reconnects on 'unavailable'
  // by itself, so we simply let it — no flag, no lockout.
  const isGenuineQuotaExhaustion =
    errMsg.includes('resource-exhausted') ||
    errMsg.includes('Quota limit exceeded') ||
    err?.code === 'resource-exhausted';

  if (isGenuineQuotaExhaustion) {
    if (!isQuotaExceeded) {
      isQuotaExceeded = true;
      try {
        if (typeof window !== 'undefined') {
          localStorage.setItem('arcl_quota_exceeded_date', TODAY_KEY);
        }
      } catch {}
      console.warn('Firestore daily free quota reached. Offline persistence active.');
      quotaListeners.forEach((fn) => {
        try { fn(true); } catch {}
      });
    }
    return true;
  }

  if (err?.code === 'unavailable') {
    // Transient — log only, don't disable sync or unsubscribe listeners.
    console.warn('Firestore temporarily unavailable (network blip) — will auto-retry:', errMsg);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Sync-error diagnostics: surfaces ANY non-quota Firestore error (most
// importantly 'permission-denied', which happens when firestore.rules
// hasn't actually been published to the specific named database this app
// connects to) so it's visible in the UI instead of only ever sitting in a
// console.warn that nobody on a phone will ever see. This is what lets us
// tell, at a glance, whether "sync isn't working across phones" is a rules/
// deployment problem versus something else.
// ---------------------------------------------------------------------------
export interface SyncErrorInfo {
  code: string;
  message: string;
  context: string;
  timestamp: number;
}
let lastSyncError: SyncErrorInfo | null = null;
const syncErrorListeners: Array<(err: SyncErrorInfo | null) => void> = [];

export function getLastSyncError(): SyncErrorInfo | null {
  return lastSyncError;
}

export function onSyncErrorChange(listener: (err: SyncErrorInfo | null) => void) {
  syncErrorListeners.push(listener);
  return () => {
    const idx = syncErrorListeners.indexOf(listener);
    if (idx !== -1) syncErrorListeners.splice(idx, 1);
  };
}

export function clearSyncError() {
  lastSyncError = null;
  syncErrorListeners.forEach((fn) => {
    try { fn(null); } catch {}
  });
}

function reportSyncError(err: any, context: string) {
  const code = err?.code || 'unknown';
  const message = err?.message || String(err);
  lastSyncError = { code, message, context, timestamp: Date.now() };
  if (code === 'permission-denied') {
    console.error(
      `[ARCL] PERMISSION DENIED on ${context}. This almost always means firestore.rules ` +
      `has not been published to the exact database this app is using ` +
      `("${firebaseConfigJson.firestoreDatabaseId}"), not the "(default)" database. ` +
      `Open Firebase Console → Firestore Database → pick that database from the ` +
      `dropdown at the top → Rules tab → publish the rules from firestore.rules there.`,
      err
    );
  } else {
    console.error(`[ARCL] Cloud sync error on ${context}:`, err);
  }
  syncErrorListeners.forEach((fn) => {
    try { fn(lastSyncError); } catch {}
  });
}

// Central place every catch block below routes through: records genuine
// quota exhaustion (existing behaviour) AND now also reports every other
// real error so it's visible in the UI rather than silently swallowed.
function handleSyncFailure(err: any, context: string): boolean {
  const isQuota = handleQuotaError(err);
  if (!isQuota) {
    reportSyncError(err, context);
  }
  return isQuota;
}

/**
 * Recursively strip undefined values from objects/arrays before passing to Firestore
 */
export function sanitizeForFirestore<T>(obj: T): T {
  if (obj === null || obj === undefined) {
    return null as unknown as T;
  }
  if (Array.isArray(obj)) {
    return obj
      .filter((item) => item !== undefined)
      .map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  if (typeof obj === 'object' && !(obj instanceof Date)) {
    const cleaned: Record<string, any> = {};
    for (const [key, value] of Object.entries(obj as Record<string, any>)) {
      if (value !== undefined) {
        cleaned[key] = sanitizeForFirestore(value);
      }
    }
    return cleaned as T;
  }
  return obj;
}

// Throttling / Debouncing for Match Saves
const pendingMatchSaves = new Map<string, { timeout: any; match: Match }>();
// Matches deleted in this session: nothing may write them back to the cloud.
const deletedMatchIds = new Set<string>();
// Match fields that the app removes on purpose (see saveMatch).
const CLEARABLE_MATCH_FIELDS = [
  'delegatedScorerProfileId',
  'delegatedScorerName',
  'result',
  'followOnDecision',
  'targetRuns',
];
// ---------------------------------------------------------------------------
// Ball mirroring bookkeeping.
//
// For every match we remember how many balls per innings are already in the
// `balls` subcollection ("session" counts), so a save only writes the NEW
// balls. Two things make this safe across app restarts and flaky networks:
//  * On the first save of a match in a session we ask the server how many ball
//    docs already exist (getCountFromServer = 1 cheap read per innings), so
//    re-opening the app no longer re-writes every ball of the match. If the
//    server can't be reached we fall back to the count we last saw
//    acknowledged (kept in localStorage), never to 0.
//  * The count moves forward as soon as writes are QUEUED (so a ball isn't
//    queued twice while offline), and is thrown away if a write fails, so the
//    next save re-checks the server and retries. A ball is therefore never
//    skipped; the worst case is re-writing a few balls (same id + same
//    content, so harmless).
// ---------------------------------------------------------------------------
const ballSessions = new Map<string, Record<string, number>>();
const ballSessionInits = new Map<string, Promise<Record<string, number>>>();
/**
 * A random id that identifies THIS phone/browser (used for the "one scorer at a
 * time" lock). It is created once and then remembered on the phone.
 */
export function getDeviceId(): string {
  try {
    let id = localStorage.getItem('arcl_device_id_v1');
    if (!id) {
      id = `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      localStorage.setItem('arcl_device_id_v1', id);
    }
    return id;
  } catch {
    return 'dev-unknown';
  }
}

// Recent matches kept live-synced (older ones are loaded on demand via "Load Older").
const RECENT_MATCHES_LIMIT = 20;
const ACK_KEY = 'arcl_ball_acks_v1';

function readAckCounts(matchId: string): Record<string, number> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const all = JSON.parse(localStorage.getItem(ACK_KEY) || '{}');
    return all[matchId] || {};
  } catch {
    return {};
  }
}

function writeAckCounts(matchId: string, counts: Record<string, number>) {
  try {
    if (typeof localStorage === 'undefined') return;
    const all = JSON.parse(localStorage.getItem(ACK_KEY) || '{}');
    all[matchId] = counts;
    localStorage.setItem(ACK_KEY, JSON.stringify(all));
  } catch {}
}

function clearBallBookkeeping(matchId: string) {
  ballSessions.delete(matchId);
  ballSessionInits.delete(matchId);
  try {
    if (typeof localStorage === 'undefined') return;
    const all = JSON.parse(localStorage.getItem(ACK_KEY) || '{}');
    delete all[matchId];
    localStorage.setItem(ACK_KEY, JSON.stringify(all));
  } catch {}
}

function promiseOrNullAfter<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve(null), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

async function initBallSession(match: any): Promise<Record<string, number>> {
  const base: Record<string, number> = {};
  const remembered = readAckCounts(match.id);
  for (const key of INNINGS_KEYS) {
    const innings = match[key];
    if (!innings) continue;
    let count: number | null = null;
    try {
      const q = query(
        collection(db, COLLECTIONS.MATCHES, match.id, 'balls'),
        where('inningsKey', '==', key)
      );
      const snap = await promiseOrNullAfter(getCountFromServer(q), 4000);
      count = snap ? snap.data().count : null;
    } catch {
      count = null;
    }
    if (count === null) count = remembered[key] || 0;
    // Never trust more than we actually hold locally: if the cloud has MORE
    // balls than this phone, treat the phone's own list as the starting point
    // (same as before) and never delete anything for that reason.
    base[key] = Math.min(count, (innings.balls || []).length);
  }
  return base;
}

// ---------------------------------------------------------------------------
// Sync status: counts writes that were handed to Firestore but not yet
// acknowledged by the server. Lets the UI show Saved / Syncing / Not synced.
// ---------------------------------------------------------------------------
let nextWriteId = 0;
const inflightWrites = new Map<number, number>();
let lastAckAt: number | null = null;

function trackWrite<T>(p: Promise<T>): Promise<T> {
  const id = nextWriteId++;
  inflightWrites.set(id, Date.now());
  const done = () => {
    inflightWrites.delete(id);
  };
  p.then(() => {
    lastAckAt = Date.now();
    done();
  }, done);
  return p;
}

export interface SyncState {
  pending: number;
  oldestPendingMs: number;
  lastAckAt: number | null;
  quotaExceeded: boolean;
  online: boolean;
}

export function getSyncState(): SyncState {
  const now = Date.now();
  let oldest = 0;
  inflightWrites.forEach((started) => {
    oldest = Math.max(oldest, now - started);
  });
  return {
    pending: inflightWrites.size,
    oldestPendingMs: oldest,
    lastAckAt,
    quotaExceeded: isQuotaExceeded,
    online: typeof navigator === 'undefined' ? true : navigator.onLine,
  };
}

const INNINGS_KEYS = ['innings1', 'innings2', 'innings3', 'innings4'] as const;
// Keep Firestore documents comfortably under its 1MB-per-document hard
// limit. Ordinary T10/T20/club matches never come close to this, but a
// long, rain-interrupted 4-innings Test match with heavy commentary text
// per ball theoretically could — this is the safety net for that case, not
// the normal path.
const SAFE_DOC_LIMIT_BYTES = 900_000;

/**
 * Cloud Sync Service for ARCL
 */
export const cloudDb = {
  /**
   * Save or update a match in Firestore with debouncing & quota protection.
   *
   * Every ball is ALSO mirrored into a `matches/{id}/balls` subcollection
   * (delta-only — only balls added since the last successful save are
   * written), independent of what happens to the main document. This means
   * ball-by-ball history is never lost even in the rare case the main
   * document has to be trimmed below for size reasons.
   *
   * BUG FIX: previously, if the local ball count ever SHRANK (the only way
   * that happens is an Undo), this function only ever looked at balls from
   * `prevCount` onward to mirror NEW ones — it never deleted the leftover
   * subcollection doc(s) from before the undo. Those orphaned docs stayed
   * in Firestore forever, and the very next time the live
   * `subscribeToMatchBalls` listener fired (elsewhere, in App.tsx), it saw
   * that stale HIGHER ball count and — trusting its own "only accept an
   * increase" merge rule, designed to stop the active scorer's own taps
   * from flickering — restored the undone ball right back into the match.
   * That's exactly why an Undo looked correct for a moment and then
   * silently reverted a little while later. Now, whenever the local count
   * is lower than what we last saved, the extra doc(s) are explicitly
   * deleted from the subcollection too, so there's nothing stale left for
   * that listener to "helpfully" resurrect.
   */
  async saveMatch(match: Match): Promise<void> {
    if (!match || !match.id) return;
    if (deletedMatchIds.has(match.id)) return; // deleted: never write it back
    if (isQuotaExceeded) {
      return; // Offline local state will preserve data
    }

    // Debounce rapid ball updates (500ms)
    if (pendingMatchSaves.has(match.id)) {
      clearTimeout(pendingMatchSaves.get(match.id)!.timeout);
    }

    return new Promise((resolve) => {
      const timeout = setTimeout(async () => {
        pendingMatchSaves.delete(match.id);
        if (deletedMatchIds.has(match.id)) {
          resolve();
          return;
        }
        try {
          // 1) Work out which balls are NEW since what is already in the cloud
          // (see the bookkeeping notes above) and which stale ones an Undo
          // removed during this session.
          let session = ballSessions.get(match.id);
          if (!session) {
            let init = ballSessionInits.get(match.id);
            if (!init) {
              init = initBallSession(match).then((s) => {
                ballSessions.set(match.id, s);
                return s;
              });
              ballSessionInits.set(match.id, init);
            }
            session = await init;
          }

          const ballWrites: { ref: any; data: any }[] = [];
          const ballDeletes: any[] = [];
          const newCounts: Record<string, number> = {};
          for (const key of INNINGS_KEYS) {
            const innings = (match as any)[key];
            if (!innings) continue;
            const balls: any[] = innings.balls || [];
            const have = session[key] || 0;
            for (let i = have; i < balls.length; i++) {
              ballWrites.push({
                ref: doc(db, COLLECTIONS.MATCHES, match.id, 'balls', `${key}_${i}`),
                data: sanitizeForFirestore({ ...balls[i], inningsKey: key, ballIndex: i }),
              });
            }
            // Undo during this session: remove the now-stale doc(s) so no
            // listener can ever see (and resurrect) them.
            for (let i = balls.length; i < have; i++) {
              ballDeletes.push(doc(db, COLLECTIONS.MATCHES, match.id, 'balls', `${key}_${i}`));
            }
            session[key] = balls.length; // queued from here on, don't queue twice
            newCounts[key] = balls.length;
          }

          // 2) Hand EVERYTHING to Firestore right away, in order (Firestore
          // keeps writes from one client in order and keeps them queued while
          // offline), then wait for the server to acknowledge them.
          const ops: Promise<unknown>[] = [];
          for (let i = 0; i < ballWrites.length; i += 400) {
            const batch = writeBatch(db);
            ballWrites.slice(i, i + 400).forEach(({ ref, data }) => batch.set(ref, data));
            ops.push(trackWrite(batch.commit()));
          }
          for (let i = 0; i < ballDeletes.length; i += 400) {
            const batch = writeBatch(db);
            ballDeletes.slice(i, i + 400).forEach((ref) => batch.delete(ref));
            ops.push(trackWrite(batch.commit()));
          }

          // 3) Main match document (innings totals, stat maps, squads, result,
          // etc). If it is still pushing toward the 1MB limit, drop the ball
          // arrays from the main doc only; they stay in the subcollection.
          const docRef = doc(db, COLLECTIONS.MATCHES, match.id);
          let sanitized: any = sanitizeForFirestore({
            ...match,
            updatedAt: typeof match.updatedAt === 'number' ? match.updatedAt : Date.now(),
          });
          const approxSize = new Blob([JSON.stringify(sanitized)]).size;
          if (approxSize > SAFE_DOC_LIMIT_BYTES) {
            const trimmed: any = { ...sanitized };
            for (const key of INNINGS_KEYS) {
              if (trimmed[key]) {
                trimmed[key] = { ...trimmed[key], ballCount: (trimmed[key].balls || []).length, balls: [] };
              }
            }
            sanitized = trimmed;
            console.warn(
              `[ARCL] Match ${match.id} document was ~${Math.round(approxSize / 1024)}KB — trimmed ball ` +
              `arrays from the main doc to stay under Firestore's 1MB limit. Full ball history is safe in ` +
              `the balls subcollection.`
            );
          }
          // setDoc(..., {merge:true}) never removes a field that is simply missing
          // (sanitizeForFirestore drops undefined values). For fields the app
          // clears on purpose (revoking a scorer, undoing a finished match, going
          // back an innings) the field must be deleted in the cloud explicitly,
          // otherwise other phones keep seeing the old value forever.
          for (const key of CLEARABLE_MATCH_FIELDS) {
            if (!(key in sanitized)) sanitized[key] = deleteField();
          }
          ops.push(trackWrite(setDoc(docRef, sanitized, { merge: true })));

          await Promise.all(ops);
          // Everything acknowledged by the server: remember it for next time.
          writeAckCounts(match.id, newCounts);
          resolve();
        } catch (error) {
          // Forget what we thought was queued so the next save re-checks the
          // server and retries instead of skipping balls.
          ballSessions.delete(match.id);
          ballSessionInits.delete(match.id);
          if (!handleSyncFailure(error, 'saveMatch')) {
            console.warn('Error saving match to Firebase:', error);
          }
          resolve(); // Resolve silently so app doesn't break
        }
      }, 500);

      pendingMatchSaves.set(match.id, { timeout, match });
    });
  },

  /**
   * Delete a match from Firestore, including its `balls` subcollection
   * (Firestore does NOT cascade-delete subcollections when a parent
   * document is deleted — without this cleanup step the ball history would
   * silently linger forever, invisible but still taking up storage).
   */
  async deleteMatch(matchId: string): Promise<void> {
    if (!matchId || isQuotaExceeded) return;
    // A save that is still waiting in the 500ms queue would re-create the match
    // right after it is deleted. Cancel it and block further saves.
    deletedMatchIds.add(matchId);
    const queued = pendingMatchSaves.get(matchId);
    if (queued) {
      clearTimeout(queued.timeout);
      pendingMatchSaves.delete(matchId);
    }
    try {
      // Tell every other phone that this match is deleted (a small shared list), so
      // a phone that still has the match open cannot bring it back.
      try {
        await trackWrite(
          setDoc(
            doc(db, COLLECTIONS.SETTINGS, 'deleted_matches'),
            { ids: arrayUnion(matchId), updatedAt: Date.now() },
            { merge: true }
          )
        );
      } catch (tombErr) {
        console.warn('Could not record deleted match for other phones:', tombErr);
      }
      const docRef = doc(db, COLLECTIONS.MATCHES, matchId);
      await trackWrite(deleteDoc(docRef));
      try {
        const ballsCol = collection(db, COLLECTIONS.MATCHES, matchId, 'balls');
        const ballsSnap = await getDocs(ballsCol);
        const docs = ballsSnap.docs;
        for (let i = 0; i < docs.length; i += 400) {
          const batch = writeBatch(db);
          docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
          await batch.commit();
        }
      } catch (subErr) {
        console.warn('Could not clean up ball subcollection for deleted match:', subErr);
      }
      clearBallBookkeeping(matchId);
    } catch (error) {
      if (!handleSyncFailure(error, 'deleteMatch')) {
        console.warn('Error deleting match from Firebase:', error);
      }
    }
  },

  /**
   * Live, real-time subscription for matches that are ACTUALLY in progress
   * right now (status 'live' or 'innings_break'). Deliberately has NO
   * orderBy and NO limit — ordering a live-listened query by a field that
   * changes on every single ball (like `updatedAt`) is what caused the
   * "~2,100 reads for one over" read-amplification: Firestore has to
   * re-evaluate the sorted window on every change to the sort key, which
   * re-bills reads for documents in that window, not just the one that
   * changed. A plain equality filter on `status` has no such cost — a
   * change to one live match only ever bills a read for that one document,
   * for each connected viewer. The number of matches simultaneously 'live'
   * is always small in practice, so no limit is needed either.
   */
  subscribeToLiveMatches(callback: (matches: Match[]) => void) {
    if (isQuotaExceeded) {
      return () => {};
    }
    try {
      const colRef = collection(db, COLLECTIONS.MATCHES);
      const q = query(colRef, where('status', 'in', ['live', 'innings_break']));
      let unsub: () => void = () => {};
      unsub = onSnapshot(
        q,
        (snapshot) => {
          const matches: Match[] = [];
          snapshot.forEach((docSnap) => {
            matches.push(docSnap.data() as Match);
          });
          callback(matches);
        },
        (error) => {
          if (handleSyncFailure(error, 'subscribeToLiveMatches')) {
            try { unsub(); } catch {}
          }
        }
      );
      return unsub;
    } catch {
      return () => {};
    }
  },

  /**
   * Reads all matches that belong to the given tournaments (one-time read, not a
   * live listener). Used so a tournament's table / leaderboard / MVP / caps are
   * built from ALL its matches and not only the few recent ones kept in memory.
   * Returns null when nothing could be read.
   */
  async fetchMatchesByTournament(tournamentIds: string[]): Promise<Match[] | null> {
    const ids = Array.from(new Set((tournamentIds || []).filter(Boolean)));
    if (ids.length === 0 || isQuotaExceeded) return null;
    try {
      const out = new Map<string, Match>();
      for (let i = 0; i < ids.length; i += 10) {
        const chunk = ids.slice(i, i + 10);
        const snap = await getDocs(
          query(collection(db, COLLECTIONS.MATCHES), where('tournamentId', 'in', chunk))
        );
        snap.forEach((d) => out.set(d.id, d.data() as Match));
      }
      return Array.from(out.values());
    } catch (error) {
      console.warn('fetchMatchesByTournament failed:', error);
      return null;
    }
  },

  /**
   * Reads only the matches that were saved/changed after `since` (milliseconds).
   * Finished matches almost never change, so after the first full read a phone only
   * needs these few. Uses the always-present index on `updatedAt` (no new index).
   * Returns null on failure so the caller can fall back to the full read.
   */
  async fetchMatchesChangedSince(since: number): Promise<Match[] | null> {
    if (!since || isQuotaExceeded) return null;
    try {
      const snap = await getDocs(
        query(collection(db, COLLECTIONS.MATCHES), where('updatedAt', '>', since))
      );
      const out: Match[] = [];
      snap.forEach((d) => out.push(d.data() as Match));
      return out;
    } catch (error) {
      console.warn('fetchMatchesChangedSince failed:', error);
      return null;
    }
  },

  /**
   * Same as fetchMatchesByTournament, but reads ONLY what this phone has already saved
   * (no network, not counted as Firebase reads). Gives correct numbers instantly; the
   * server read then refreshes anything new. Returns null if nothing is saved yet.
   */
  async fetchMatchesByTournamentFromCache(tournamentIds: string[]): Promise<Match[] | null> {
    const ids = Array.from(new Set((tournamentIds || []).filter(Boolean)));
    if (ids.length === 0) return null;
    try {
      const out = new Map<string, Match>();
      for (let i = 0; i < ids.length; i += 10) {
        const chunk = ids.slice(i, i + 10);
        const snap = await getDocsFromCache(
          query(collection(db, COLLECTIONS.MATCHES), where('tournamentId', 'in', chunk))
        );
        snap.forEach((d) => out.set(d.id, d.data() as Match));
      }
      return Array.from(out.values());
    } catch (error) {
      return null;
    }
  },

  /**
   * Reads EVERY completed match from the server (not just the recent ones that are
   * kept live-synced). Used only for rare operations that must see all matches
   * (rebuilding career stats after a delete / correction). Returns null if the
   * server can't be reached, so callers never work from a partial list.
   */
  async fetchAllCompletedMatches(): Promise<Match[] | null> {
    if (isQuotaExceeded) return null;
    try {
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 20000));
      const snap = await Promise.race([
        getDocsFromServer(query(collection(db, COLLECTIONS.MATCHES), where('status', '==', 'completed'))),
        timeout,
      ]);
      const out: Match[] = [];
      snap.forEach((d) => out.push(d.data() as Match));
      return out;
    } catch (error) {
      console.warn('fetchAllCompletedMatches failed:', error);
      return null;
    }
  },

  /**
   * Listens to the shared list of deleted match ids. Every id is also blocked
   * from being saved again by this phone.
   */
  subscribeToDeletedMatches(callback: (ids: string[]) => void) {
    if (isQuotaExceeded) return () => {};
    try {
      let unsub: () => void = () => {};
      unsub = onSnapshot(
        doc(db, COLLECTIONS.SETTINGS, 'deleted_matches'),
        (snap) => {
          const data: any = snap.exists() ? snap.data() : null;
          const ids: string[] = Array.isArray(data?.ids) ? data.ids : [];
          ids.forEach((id) => deletedMatchIds.add(id));
          callback(ids);
        },
        (error) => {
          if (handleSyncFailure(error, 'subscribeToDeletedMatches')) {
            try { unsub(); } catch {}
          }
        }
      );
      return unsub;
    } catch {
      return () => {};
    }
  },

  /**
   * Reads the match document and its balls straight from the SERVER (never
   * from this phone's cache). Used when a phone takes over scoring, so it
   * starts from the newest data. Returns null if the server can't be reached.
   */
  async fetchMatchLatest(
    matchId: string
  ): Promise<{ match: Match | null; ballsByInnings: Record<string, any[]> } | null> {
    if (!matchId || isQuotaExceeded) return null;
    try {
      const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
        new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error('timeout')), ms);
          p.then(
            (v) => { clearTimeout(t); resolve(v); },
            (e) => { clearTimeout(t); reject(e); }
          );
        });
      const [matchSnap, ballsSnap] = await withTimeout(
        Promise.all([
          getDocFromServer(doc(db, COLLECTIONS.MATCHES, matchId)),
          getDocsFromServer(collection(db, COLLECTIONS.MATCHES, matchId, 'balls')),
        ]),
        15000
      );
      const byInnings: Record<string, any[]> = {};
      ballsSnap.forEach((d) => {
        const data: any = d.data();
        const key = data.inningsKey || 'innings1';
        if (!byInnings[key]) byInnings[key] = [];
        byInnings[key].push(data);
      });
      Object.keys(byInnings).forEach((k) => {
        byInnings[k].sort((a, b) => (a.ballIndex ?? 0) - (b.ballIndex ?? 0));
      });
      return { match: matchSnap.exists() ? (matchSnap.data() as Match) : null, ballsByInnings: byInnings };
    } catch (error) {
      console.warn('fetchMatchLatest failed:', error);
      return null;
    }
  },

  /**
   * Live subscription to a SINGLE match's ball-by-ball subcollection.
   * Used only for the one match currently open in the scorer/viewer screen
   * — not for every match in a list — so this never scales with how many
   * matches exist, only with how many balls the one open match has.
   */
  subscribeToMatchBalls(matchId: string, callback: (ballsByInnings: Record<string, any[]>) => void) {
    if (!matchId || isQuotaExceeded) {
      return () => {};
    }
    try {
      const colRef = collection(db, COLLECTIONS.MATCHES, matchId, 'balls');
      let unsub: () => void = () => {};
      unsub = onSnapshot(
        colRef,
        (snapshot) => {
          const byInnings: Record<string, any[]> = {};
          snapshot.forEach((docSnap) => {
            const data: any = docSnap.data();
            const key = data.inningsKey || 'innings1';
            if (!byInnings[key]) byInnings[key] = [];
            byInnings[key].push(data);
          });
          Object.keys(byInnings).forEach((k) => {
            byInnings[k].sort((a, b) => (a.ballIndex ?? 0) - (b.ballIndex ?? 0));
          });
          callback(byInnings);
        },
        (error) => {
          if (handleSyncFailure(error, 'subscribeToMatchBalls')) {
            try { unsub(); } catch {}
          }
        }
      );
      return unsub;
    } catch {
      return () => {};
    }
  },

  /**
   * Subscribe to real-time (LIVE) updates for the most recently-updated
   * matches only — this powers the "recent/completed matches" browsing
   * feed and is capped so it doesn't re-read the entire historical match
   * archive on every load. NOTE: this is intentionally NOT used for
   * actively-scoring matches anymore — see subscribeToLiveMatches() above —
   * because completed/upcoming matches change rarely, the orderBy-on-a-
   * changing-field cost this query still technically carries almost never
   * triggers in practice for them.
   * Older matches are NOT part of this live feed — use fetchOlderMatches()
   * (a one-time, non-listening read) to pull them in on demand, e.g. when a
   * user searches for an older match by team name.
   */
  subscribeToMatches(callback: (matches: Match[]) => void) {
    if (isQuotaExceeded) {
      return () => {};
    }
    try {
      const colRef = collection(db, COLLECTIONS.MATCHES);
      const q = query(colRef, orderBy('updatedAt', 'desc'), limit(RECENT_MATCHES_LIMIT));
      let unsub: () => void = () => {};
      unsub = onSnapshot(
        q,
        (snapshot) => {
          const matches: Match[] = [];
          snapshot.forEach((docSnap) => {
            matches.push(docSnap.data() as Match);
          });
          callback(matches);
        },
        (error) => {
          if (handleSyncFailure(error, 'subscribeToMatches')) {
            try { unsub(); } catch {}
          }
        }
      );
      return unsub;
    } catch {
      return () => {};
    }
  },

  /**
   * One-time (non-listening) fetch of older matches, older than the given
   * `beforeUpdatedAt` cursor. Used for "Load Older Matches" / searching for
   * a match that's outside the live-synced window — this reads Firestore
   * exactly once per call (no ongoing listener), so it doesn't add to the
   * continuous quota drain the way a live subscription would.
   */
  async fetchOlderMatches(beforeUpdatedAt: number, pageSize: number = RECENT_MATCHES_LIMIT): Promise<Match[]> {
    try {
      const colRef = collection(db, COLLECTIONS.MATCHES);
      const q = query(
        colRef,
        orderBy('updatedAt', 'desc'),
        startAfter(beforeUpdatedAt),
        limit(pageSize)
      );
      const snapshot = await getDocs(q);
      const matches: Match[] = [];
      snapshot.forEach((docSnap) => {
        matches.push(docSnap.data() as Match);
      });
      return matches;
    } catch (error) {
      console.error('Error fetching older matches:', error);
      return [];
    }
  },

  /**
   * Save or update a team in Firestore
   */
  async saveTeam(team: Team): Promise<void> {
    if (!team || !team.id || isQuotaExceeded) return;
    try {
      const docRef = doc(db, COLLECTIONS.TEAMS, team.id);
      const sanitized = sanitizeForFirestore(team);
      await trackWrite(setDoc(docRef, sanitized, { merge: true }));
    } catch (error) {
      if (!handleSyncFailure(error, 'saveTeam')) {
        console.warn('Error saving team to Firebase:', error);
      }
    }
  },

  /**
   * Delete a team from Firestore
   */
  async deleteTeam(teamId: string): Promise<void> {
    if (!teamId || isQuotaExceeded) return;
    try {
      const docRef = doc(db, COLLECTIONS.TEAMS, teamId);
      await trackWrite(deleteDoc(docRef));
    } catch (error) {
      if (!handleSyncFailure(error, 'deleteTeam')) {
        console.warn('Error deleting team from Firebase:', error);
      }
    }
  },

  /**
   * Subscribe to real-time updates for teams
   */
  subscribeToTeams(callback: (teams: Team[]) => void) {
    if (isQuotaExceeded) {
      return () => {};
    }
    try {
      const colRef = collection(db, COLLECTIONS.TEAMS);
      let unsub: () => void = () => {};
      unsub = onSnapshot(
        colRef,
        (snapshot) => {
          const teams: Team[] = [];
          snapshot.forEach((docSnap) => {
            teams.push(docSnap.data() as Team);
          });
          callback(teams);
        },
        (error) => {
          if (handleSyncFailure(error, 'subscribeToTeams')) {
            try { unsub(); } catch {}
          }
        }
      );
      return unsub;
    } catch {
      return () => {};
    }
  },

  /**
   * Save or update a player in Firestore
   */
  async savePlayer(player: Player): Promise<void> {
    if (!player || !player.id || isQuotaExceeded) return;
    try {
      const docRef = doc(db, COLLECTIONS.PLAYERS, player.id);
      const sanitized = sanitizeForFirestore(player);
      await trackWrite(setDoc(docRef, sanitized, { merge: true }));
    } catch (error) {
      if (!handleSyncFailure(error, 'savePlayer')) {
        console.warn('Error saving player to Firebase:', error);
      }
    }
  },

  /**
   * Delete a player from Firestore
   */
  async deletePlayer(playerId: string): Promise<void> {
    if (!playerId || isQuotaExceeded) return;
    try {
      const docRef = doc(db, COLLECTIONS.PLAYERS, playerId);
      await trackWrite(deleteDoc(docRef));
    } catch (error) {
      if (!handleSyncFailure(error, 'deletePlayer')) {
        console.warn('Error deleting player from Firebase:', error);
      }
    }
  },

  /**
   * Subscribe to real-time updates for players
   */
  subscribeToPlayers(callback: (players: Player[]) => void) {
    if (isQuotaExceeded) {
      return () => {};
    }
    try {
      const colRef = collection(db, COLLECTIONS.PLAYERS);
      let unsub: () => void = () => {};
      unsub = onSnapshot(
        colRef,
        (snapshot) => {
          const players: Player[] = [];
          snapshot.forEach((docSnap) => {
            players.push(docSnap.data() as Player);
          });
          callback(players);
        },
        (error) => {
          if (handleSyncFailure(error, 'subscribeToPlayers')) {
            try { unsub(); } catch {}
          }
        }
      );
      return unsub;
    } catch {
      return () => {};
    }
  },

  /**
   * Save or update a tournament in Firestore
   */
  async saveTournament(tournament: Tournament): Promise<void> {
    if (!tournament || !tournament.id || isQuotaExceeded) return;
    try {
      const docRef = doc(db, COLLECTIONS.TOURNAMENTS, tournament.id);
      const sanitized = sanitizeForFirestore(tournament);
      await trackWrite(setDoc(docRef, sanitized, { merge: true }));
    } catch (error) {
      if (!handleSyncFailure(error, 'saveTournament')) {
        console.warn('Error saving tournament to Firebase:', error);
      }
    }
  },

  /**
   * Delete a tournament from Firestore
   */
  async deleteTournament(tournamentId: string): Promise<void> {
    if (!tournamentId || isQuotaExceeded) return;
    try {
      const docRef = doc(db, COLLECTIONS.TOURNAMENTS, tournamentId);
      await trackWrite(deleteDoc(docRef));
    } catch (error) {
      if (!handleSyncFailure(error, 'deleteTournament')) {
        console.warn('Error deleting tournament from Firebase:', error);
      }
    }
  },

  /**
   * Subscribe to real-time updates for tournaments
   */
  subscribeToTournaments(callback: (tournaments: Tournament[]) => void) {
    if (isQuotaExceeded) {
      return () => {};
    }
    try {
      const colRef = collection(db, COLLECTIONS.TOURNAMENTS);
      let unsub: () => void = () => {};
      unsub = onSnapshot(
        colRef,
        (snapshot) => {
          const tournaments: Tournament[] = [];
          snapshot.forEach((docSnap) => {
            tournaments.push(docSnap.data() as Tournament);
          });
          callback(tournaments);
        },
        (error) => {
          if (handleSyncFailure(error, 'subscribeToTournaments')) {
            try { unsub(); } catch {}
          }
        }
      );
      return unsub;
    } catch {
      return () => {};
    }
  },

  /**
   * Seed initial data to Firestore ONLY IF collections are completely empty on first run
   */
  async seedInitialDataIfEmpty(
    defaultTeams: Team[],
    defaultTournaments: Tournament[],
    defaultPlayers: Player[],
    defaultMatch: Match
  ): Promise<void> {
    if (isQuotaExceeded) return;
    // SAFETY: the starter (dummy) records are written ONLY when the SERVER itself
    // says a collection is empty. The old version used getDocs(), which on a phone
    // with an empty/new/cleared cache (or a weak network) answered "empty" from the
    // phone's own cache, and then wrote the dummy teams and the dummy admin over the
    // real, edited ones. getDocsFromServer() fails when the server can't be reached,
    // and then we simply do nothing. It also reads at most 1 document per collection.
    const serverSaysEmpty = async (name: string): Promise<boolean> => {
      try {
        const snap = await getDocsFromServer(query(collection(db, name), limit(1)));
        return snap.empty && !snap.metadata.fromCache;
      } catch {
        return false;
      }
    };
    try {
      if (await serverSaysEmpty(COLLECTIONS.PLAYERS)) {
        console.log('Seeding initial ARCL Admin (ARCL-001) to Firebase...');
        const batch = writeBatch(db);
        defaultPlayers.forEach((p) => {
          batch.set(doc(db, COLLECTIONS.PLAYERS, p.id), sanitizeForFirestore(p));
        });
        await batch.commit();
      }

      if (await serverSaysEmpty(COLLECTIONS.TEAMS)) {
        console.log('Seeding initial ARCL teams to Firebase...');
        const batch = writeBatch(db);
        defaultTeams.forEach((t) => {
          batch.set(doc(db, COLLECTIONS.TEAMS, t.id), sanitizeForFirestore(t));
        });
        await batch.commit();
      }

      if (await serverSaysEmpty(COLLECTIONS.TOURNAMENTS)) {
        console.log('Seeding initial ARCL tournaments to Firebase...');
        const batch = writeBatch(db);
        defaultTournaments.forEach((tour) => {
          batch.set(doc(db, COLLECTIONS.TOURNAMENTS, tour.id), sanitizeForFirestore(tour));
        });
        await batch.commit();
      }
    } catch (err) {
      if (!handleSyncFailure(err, 'seedInitialDataIfEmpty')) {
        console.warn('Initial data seeding note:', err);
      }
    }
  },

  /**
   * Reset all records and wipe dummy data to a clean 00 state
   */
  async resetDatabaseToCleanSlate(
    defaultTeams: Team[],
    defaultTournaments: Tournament[],
    defaultPlayers: Player[],
    defaultMatch: Match
  ): Promise<void> {
    try {
      // 1. Wipe and re-seed players
      const playersSnap = await getDocs(collection(db, COLLECTIONS.PLAYERS));
      const pBatch = writeBatch(db);
      playersSnap.forEach((docSnap) => pBatch.delete(docSnap.ref));
      defaultPlayers.forEach((p) => {
        pBatch.set(doc(db, COLLECTIONS.PLAYERS, p.id), sanitizeForFirestore(p));
      });
      await pBatch.commit();

      // 2. Re-seed teams
      const teamsSnap = await getDocs(collection(db, COLLECTIONS.TEAMS));
      const tBatch = writeBatch(db);
      teamsSnap.forEach((docSnap) => tBatch.delete(docSnap.ref));
      defaultTeams.forEach((t) => {
        tBatch.set(doc(db, COLLECTIONS.TEAMS, t.id), sanitizeForFirestore(t));
      });
      await tBatch.commit();

      // 3. Re-seed tournaments
      const tourSnap = await getDocs(collection(db, COLLECTIONS.TOURNAMENTS));
      const tourBatch = writeBatch(db);
      tourSnap.forEach((docSnap) => tourBatch.delete(docSnap.ref));
      defaultTournaments.forEach((tour) => {
        tourBatch.set(doc(db, COLLECTIONS.TOURNAMENTS, tour.id), sanitizeForFirestore(tour));
      });
      await tourBatch.commit();

      // 4. Set single clean match
      const matchesSnap = await getDocs(collection(db, COLLECTIONS.MATCHES));
      const mBatch = writeBatch(db);
      matchesSnap.forEach((docSnap) => mBatch.delete(docSnap.ref));
      mBatch.set(doc(db, COLLECTIONS.MATCHES, defaultMatch.id), sanitizeForFirestore(defaultMatch));
      await mBatch.commit();

      console.log('Database reset to clean 00 state successfully!');
    } catch (err) {
      if (!handleSyncFailure(err, 'resetDatabaseToCleanSlate')) {
        console.error('Error resetting database:', err);
      }
      throw err;
    }
  },
};
