import { useCallback, useEffect, useRef, useState } from "react";
import { getAuthToken } from "../shared/authUtils";
import { logStudySession } from "../shared/studyLog";
import { recordAnswer, getSnapshot as getGamifySnapshot } from "../../gamify/gamifyStore";
import { applyRating, buildQueue, explainCount, explainRating, groupScoresByDeck, mergePrefs, modeName, normalizeDeck, quizItems, RATING, summarize, tutorCount, tutorRating, VIEWS } from "./core";

// The study engine. Every way to study runs on this hook: it loads the set
// once, builds the queue, takes answers, keeps the schedule, gives XP and
// saves the session. A view only draws the current card and reports what the
// student did with it.
//
// Saving goes to the same places, in the same shape, as the Spaced Repetition
// page: saveSRS per deck with the review log, then one logSession row. So
// schedules, streaks, insights and achievements carry on unchanged.

// Which views write the schedule and the name each session saves under live
// in core.js with the other rules.
export { VIEWS, modeName };

export async function authed(path, init = {}) {
  const token = await getAuthToken();
  const res = await fetch(path, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
  if (!res.ok) throw new Error(`${path.split("?")[1] || path}: ${res.status}`);
  return res.json();
}

// Loads one or more decks as a single set: cards, schedules and the student's
// own review settings, all in parallel.
export async function loadStudySet(deckIds) {
  const [decks, srsList, prefData] = await Promise.all([
    Promise.all(deckIds.map((id) => authed(`/api/userHandler?action=getFlashcards&deckId=${encodeURIComponent(id)}`).catch(() => null))),
    Promise.all(deckIds.map((id) => authed(`/api/revisionHandler?action=loadSRS&deckId=${encodeURIComponent(id)}`).catch(() => ({ scores: {} })))),
    authed("/api/userHandler?action=getUserPreferences").catch(() => ({ preferences: {} })),
  ]);
  const cards = [];
  const srs = {};
  const titles = [];
  deckIds.forEach((id, i) => {
    const deck = decks[i]?.docs?.find((d) => d.id === id);
    if (!deck) return;
    if (deck.title) titles.push(deck.title);
    cards.push(...normalizeDeck(deck, id));
    Object.assign(srs, srsList[i]?.scores ?? {});
  });
  return {
    deckIds,
    // No title is left to the screen, which names it in the student's language.
    title: titles.length <= 1 ? titles[0] || null : `${titles[0]} +${titles.length - 1}`,
    cards,
    srs,
    prefs: mergePrefs(prefData?.preferences),
  };
}

const ZERO = { forgot: 0, hard: 0, gotIt: 0, easy: 0 };

// preset: a ready-made set ({ deckIds, title, cards, srs, prefs }) played
// without loading or saving anything, for the Motion Lab test page.
// colors: only the cards marked with these colours (the deck page's "Study these").
// The schedule fitted to the student's own reviews (lib/memoryFit.js) is
// refitted after a session that sent graded reviews, at most once a week
// from this device (the server keeps it at most once a day).
const REFIT_KEY = "forks_memory_fit_at";
function refitMemory() {
  try {
    if (Date.now() - (Number(localStorage.getItem(REFIT_KEY)) || 0) < 7 * 86400000) return;
    localStorage.setItem(REFIT_KEY, String(Date.now()));
  } catch {
    return;
  }
  authed("/api/revisionHandler?action=memoryFit", { method: "POST", body: "{}" }).catch(() => {});
}

// Forgotten this many times, a card is a leech: offered for a rewrite.
export const LEECH_LAPSES = 4;

export function useStudySession(deckIds, { interleaved = false, sessionCap = 0, preset = null, colors = null } = {}) {
  const key = deckIds.join(",");
  const [set, setSet] = useState(null);
  const [status, setStatus] = useState("loading"); // loading | ready | session | done | error
  const [error, setError] = useState(""); // a code: noSet | empty | load
  const [view, setView] = useState("review");
  const [queue, setQueue] = useState([]);
  const [index, setIndex] = useState(0);
  const [counts, setCounts] = useState(ZERO);
  const [seconds, setSeconds] = useState(0);
  const [run, setRun] = useState(0); // answers in a row without forgetting
  const [save, setSave] = useState({ state: "idle", message: "" }); // idle | saving | saved | failed
  const [result, setResult] = useState(null);

  const srsRef = useRef({});
  const pendingRef = useRef({});
  const reviewsRef = useRef([]);
  const stepsRef = useRef({});
  const countsRef = useRef(ZERO);
  const secondsRef = useRef(0);
  const viewRef = useRef("review");
  const modeRef = useRef("spacedRepetition");
  const pausedRef = useRef(false);
  const [timer, setTimer] = useState(false);
  const xpStartRef = useRef(0);
  const savingRef = useRef(false);
  const scoresRef = useRef([]); // AI tutor scores this session
  // How long each answer took, for the speed round's finish screen: from the
  // card appearing to the rating, paused focus breaks not counted.
  const timesRef = useRef([]);
  const cardStartRef = useRef(0);
  const pausedAtRef = useRef(0);
  const examRef = useRef(null); // a marked mock exam: { parsed, answered }
  // The queue position last rated, so a double tap or a key held down rates a
  // card once, not twice (which skipped the next card, or finished twice).
  const ratedRef = useRef(-1);
  // Cards already counted this session: a forgotten card comes back later in
  // the session, and its second go is not counted (or paid) as another card.
  const countedRef = useRef(new Set());
  const activityRef = useRef(null); // an ungraded session: { cardCount, score }
  // Cards missed this session, for the finish screen's "Ask Miso why".
  const missedRef = useRef([]);
  const noteMissed = (card) => {
    if (!card || missedRef.current.some((c) => c.id === card.id)) return;
    missedRef.current = [...missedRef.current, { id: card.id, q: card.q, a: card.a, deckId: card.deckId }].slice(-20);
  };

  // Load the set.
  useEffect(() => {
    let alive = true;
    if (!deckIds.length) {
      setStatus("error");
      setError("noSet");
      return undefined;
    }
    setStatus("loading");
    (preset ? Promise.resolve(preset) : loadStudySet(deckIds))
      .then((loaded) => {
        if (!alive) return;
        const s = colors?.length ? { ...loaded, cards: loaded.cards.filter((c) => colors.includes(c.color)) } : loaded;
        if (!s.cards.length) {
          setStatus("error");
          setError("empty");
          return;
        }
        srsRef.current = { ...s.srs };
        setSet(s);
        setStatus("ready");
      })
      .catch(() => {
        if (!alive) return;
        setStatus("error");
        setError("load");
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Session clock, while a session is running and the tab is visible.
  useEffect(() => {
    if (status !== "session") return undefined;
    const id = setInterval(() => {
      if (document.hidden || pausedRef.current) return;
      secondsRef.current += 1;
      setSeconds(secondsRef.current);
    }, 1000);
    return () => clearInterval(id);
  }, [status]);

  const stats = set ? summarize(set.cards, srsRef.current, set.prefs) : null;
  const quizCount = set ? quizItems(set.cards).length : 0;

  const start = useCallback(
    (nextView, filter = "due", { timer: withTimer = false } = {}) => {
      if (!set) return false;
      let q;
      if (nextView === "quiz") {
        const pool = filter === "all" ? set.cards : buildQueue({ cards: set.cards, srs: srsRef.current, prefs: set.prefs, filter }).queue;
        const ids = new Set(pool.map((c) => c.id));
        q = quizItems(set.cards).filter((it) => ids.has(it.card.id));
        if (!q.length) q = quizItems(set.cards);
      } else {
        q = buildQueue({ cards: set.cards, srs: srsRef.current, prefs: set.prefs, filter }).queue;
      }
      // A short session takes only the first few cards.
      if (sessionCap > 0 && filter === "due") q = q.slice(0, sessionCap);
      if (!q.length) return false;
      viewRef.current = nextView;
      modeRef.current = modeName(nextView, filter, { timer: withTimer, interleaved, sessionCap });
      pausedRef.current = false;
      setTimer(withTimer);
      setView(nextView);
      setQueue(q);
      setIndex(0);
      countsRef.current = ZERO;
      setCounts(ZERO);
      secondsRef.current = 0;
      setSeconds(0);
      setRun(0);
      pendingRef.current = {};
      reviewsRef.current = [];
      stepsRef.current = {};
      scoresRef.current = [];
      timesRef.current = [];
      cardStartRef.current = Date.now();
      missedRef.current = [];
      // What a mock exam, map or case study before left behind would make
      // this session save and show as one of those.
      examRef.current = null;
      activityRef.current = null;
      ratedRef.current = -1;
      countedRef.current = new Set();
      xpStartRef.current = getGamifySnapshot().total;
      setSave({ state: "idle", message: "" });
      setResult(null);
      setStatus("session");
      return true;
    },
    [set, interleaved, sessionCap],
  );

  // A session from ready-made items, for ways whose questions come from
  // somewhere other than the cards themselves (blanks marked by the student
  // or picked by the AI).
  const startItems = useCallback((nextView, items) => {
    if (!items?.length) return false;
    examRef.current = null;
    activityRef.current = null;
    viewRef.current = nextView;
    modeRef.current = modeName(nextView, "all");
    pausedRef.current = false;
    setTimer(false);
    setView(nextView);
    setQueue(items);
    setIndex(0);
    countsRef.current = ZERO;
    setCounts(ZERO);
    secondsRef.current = 0;
    setSeconds(0);
    setRun(0);
    pendingRef.current = {};
    reviewsRef.current = [];
    stepsRef.current = {};
    missedRef.current = [];
    scoresRef.current = [];
    timesRef.current = [];
    cardStartRef.current = Date.now();
    ratedRef.current = -1;
    countedRef.current = new Set();
    xpStartRef.current = getGamifySnapshot().total;
    setSave({ state: "idle", message: "" });
    setResult(null);
    setStatus("session");
    return true;
  }, []);

  const bump = (k) => {
    countsRef.current = { ...countsRef.current, [k]: countsRef.current[k] + 1 };
    setCounts(countsRef.current);
  };

  // Persist what this session changed. Safe to call twice: what was sent is
  // taken off the list first, so nothing is ever saved twice.
  const persist = useCallback(async () => {
    if (savingRef.current || !set) return;
    const v = { ...VIEWS[viewRef.current], mode: modeRef.current };
    const c = countsRef.current;
    const total = c.forgot + c.hard + c.gotIt + c.easy;
    const pending = pendingRef.current;
    const reviews = reviewsRef.current;
    pendingRef.current = {};
    reviewsRef.current = [];
    if (!total && !Object.keys(pending).length && !examRef.current && !activityRef.current) return;
    if (preset) {
      setSave({ state: "saved", message: "" });
      return;
    }
    savingRef.current = true;
    setSave({ state: "saving", message: "" });
    try {
      if (v.schedules) {
        const byDeck = groupScoresByDeck(pending);
        await Promise.all(
          Object.entries(byDeck).map(([deckId, scores]) =>
            authed("/api/revisionHandler?action=saveSRS", {
              method: "POST",
              // Folder study and short sessions save their schedules as plain
              // spaced repetition, as the old page did; only the session log
              // carries the special name.
              body: JSON.stringify({ deckId, scores, mode: v.mode === "interleaved" || v.mode === "shortSession" ? "spacedRepetition" : v.mode, reviews: reviews.filter((r) => r.deckId === deckId).slice(0, 450) }),
            }),
          ),
        );
      }
      // The tutor logs the average score as its retention, as it always has;
      // a mock exam logs what the Exam Simulator logged: the questions
      // answered, the verdict ratio and the examiner's score.
      const scores = scoresRef.current;
      const exam = v.mode === "examSimulator" ? examRef.current : null;
      const retention = exam
        ? exam.parsed.retention
        : v.mode === "aiTutor" && scores.length
          ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
          : Math.round(((c.gotIt + c.easy) / Math.max(total, 1)) * 100);
      // Mind Map and Case Study log ungraded, with the case's mark as a
      // score: reading and reasoning are not a recall ratio.
      const activity = activityRef.current;
      if (activity) {
        await logStudySession({
          mode: v.mode,
          deckIds: set.deckIds,
          cardCount: activity.cardCount,
          sessionTime: secondsRef.current,
          graded: false,
          ...(activity.score !== null ? { score: activity.score } : {}),
        });
      } else if (total > 0 || exam) {
        // A marked exam is logged even when the examiner gave only an overall
        // accuracy and no per-question verdicts, as the Exam Simulator did.
        await logStudySession({
          mode: v.mode,
          deckIds: set.deckIds,
          cardCount: exam ? exam.answered : total,
          ...(exam ? { xpCount: (exam.parsed.correct || 0) + (exam.parsed.partial || 0) } : {}),
          ...(exam && exam.parsed.score !== null ? { score: exam.parsed.score } : {}),
          sessionTime: secondsRef.current,
          forgot: c.forgot,
          hard: c.hard,
          gotIt: c.gotIt + c.easy,
          retention,
        });
      }
      setSave({ state: "saved", message: "" });
      if (reviews.length) refitMemory();
    } catch {
      // Put them back so a retry sends them.
      pendingRef.current = { ...pending, ...pendingRef.current };
      reviewsRef.current = [...reviews, ...reviewsRef.current];
      setSave({ state: "failed", message: "" });
    } finally {
      savingRef.current = false;
    }
  }, [set, preset]);

  const finish = useCallback(() => {
    const c = countsRef.current;
    const total = c.forgot + c.hard + c.gotIt + c.easy;
    const exam = examRef.current;
    const activity = activityRef.current;
    setResult({
      total: exam ? exam.answered : activity ? activity.cardCount : total,
      kept: c.gotIt + c.easy,
      retention: exam ? exam.parsed.retention : activity ? null : total ? Math.round(((c.gotIt + c.easy) / total) * 100) : null,
      examScore: exam ? exam.parsed.score : activity ? activity.score : null,
      seconds: secondsRef.current,
      xp: Math.max(0, getGamifySnapshot().total - xpStartRef.current),
      view: viewRef.current,
      missed: missedRef.current,
      cardTimes: timesRef.current.slice(),
      // Cards missed this session that have now been forgotten LEECH_LAPSES
      // times or more, for the finish screen's offer to rewrite them.
      // Written cards only: a multiple choice card is rewritten by editing it.
      leeches: missedRef.current
        .map((c) => ({ ...c, lapses: srsRef.current[c.id]?.lapses ?? srsRef.current[c.id]?.forgotCount ?? 0, mcq: !!set?.cards?.find((x) => x.id === c.id)?.options }))
        .filter((c) => c.lapses >= LEECH_LAPSES && !c.mcq)
        .slice(0, 5),
    });
    setStatus("done");
    persist();
  }, [persist, set]);

  const advance = useCallback(
    (nextQueue) => {
      const q = nextQueue || queue;
      if (index + 1 >= q.length) {
        // Let the last answer's XP land before the summary reads it.
        setTimeout(finish, 0);
      } else setIndex((i) => i + 1);
    },
    [finish, index, queue],
  );

  // A recall answer, from Review (four ratings) or Flip (two).
  const rate = useCallback(
    (rating) => {
      if (status !== "session" || !set) return;
      if (ratedRef.current === index) return;
      ratedRef.current = index;
      const item = queue[index];
      const card = item.card || item;
      const firstGo = !countedRef.current.has(card.id);
      countedRef.current.add(card.id);
      if (firstGo) recordAnswer({ correct: rating !== RATING.AGAIN, quality: rating });
      if (viewRef.current === "sprint") {
        timesRef.current.push({ id: card.id, q: card.q, ms: Math.max(0, Date.now() - cardStartRef.current), rating });
      }
      const res = applyRating({ card, rating, srs: srsRef.current, prefs: set.prefs, learnStep: stepsRef.current[card.id] ?? 0 });
      let nextQueue = queue;
      if (res.kind === "step") {
        stepsRef.current[card.id] = res.nextStep;
        nextQueue = [...queue];
        nextQueue.splice(Math.min(index + res.requeueAfter, nextQueue.length), 0, { ...card, _requeued: true });
      } else {
        delete stepsRef.current[card.id];
        srsRef.current = { ...srsRef.current, [card.id]: res.newMeta };
        if (VIEWS[viewRef.current].schedules) {
          pendingRef.current[card.id] = { ...res.newMeta, deckId: card.deckId };
          reviewsRef.current.push(res.review);
        }
        if (res.requeueAfter) {
          nextQueue = [...queue];
          nextQueue.splice(Math.min(index + res.requeueAfter, nextQueue.length), 0, { ...card, _requeued: true });
        }
      }
      setRun((n) => (rating === RATING.AGAIN ? 0 : n + 1));
      if (rating === RATING.AGAIN) noteMissed(card);
      // The counts are cards, each on its first go: a card missed and seen
      // again later counted twice, so 10 cards with 3 missed read as 13.
      if (firstGo) {
        if (rating === RATING.AGAIN) bump("forgot");
        else if (rating === RATING.HARD) bump("hard");
        else if (rating === RATING.EASY) bump("easy");
        else bump("gotIt");
      }
      if (nextQueue !== queue) setQueue(nextQueue);
      advance(nextQueue);
    },
    [advance, index, queue, set, status],
  );

  // A graded result for the current card, from a view whose grade comes from
  // the AI (the tutor's score, Explain Back's verdict). Records it and moves
  // the card's schedule as those pages did (no learning steps, no requeue);
  // the student moves on when they have read the feedback.
  const gradeCard = useCallback(
    ({ rating, count, score = null }) => {
      if (status !== "session" || !set) return;
      const item = queue[index];
      const card = item.card || item;
      recordAnswer({ correct: count === "gotIt", quality: rating });
      const res = applyRating({ card, rating, srs: srsRef.current, prefs: { ...set.prefs, learningSteps: "off" } });
      srsRef.current = { ...srsRef.current, [card.id]: res.newMeta };
      pendingRef.current[card.id] = { ...res.newMeta, deckId: card.deckId };
      reviewsRef.current.push(res.review);
      if (score !== null) scoresRef.current.push(score);
      if (count === "forgot") noteMissed(card);
      bump(count);
    },
    [index, queue, set, status],
  );
  const scoreTutor = useCallback((score) => gradeCard({ rating: tutorRating(score), count: tutorCount(score), score }), [gradeCard]);
  const judgeExplain = useCallback((verdict) => gradeCard({ rating: explainRating(verdict), count: explainCount(verdict) }), [gradeCard]);

  // A marked mock exam: its verdicts become the session's counts, and the
  // session ends there. Without a readable result nothing is logged, as on
  // the Exam Simulator page.
  const recordExam = useCallback(
    (parsed, answered) => {
      if (status !== "session") return;
      if (!parsed) {
        setStatus("ready");
        return;
      }
      if (!answered) {
        setStatus("ready");
        return;
      }
      examRef.current = { parsed, answered };
      countsRef.current = { forgot: parsed.incorrect, hard: parsed.partial, gotIt: parsed.correct, easy: 0 };
      setCounts(countsRef.current);
      finish();
    },
    [finish, status],
  );

  // A Mind Map or Case Study session, finished: logged ungraded, with a
  // score when there is one.
  const recordActivity = useCallback(
    ({ cardCount, score = null }) => {
      if (status !== "session") return;
      activityRef.current = { cardCount: Math.max(1, cardCount), score: Number.isFinite(score) ? score : null };
      finish();
    },
    [finish, status],
  );

  // A quiz answer.
  const choose = useCallback(
    (correct) => {
      if (status !== "session") return;
      recordAnswer({ correct, quality: correct ? RATING.GOOD : RATING.AGAIN });
      if (!correct) {
        const it = queue[index];
        noteMissed(it?.card || it);
      }
      bump(correct ? "gotIt" : "forgot");
    },
    [status, queue, index],
  );

  // A stable "next" for the views. Quiz and Fill in the blanks move on by
  // themselves a moment after a right answer; if this function changed on
  // every render (the session clock renders every second), their timer would
  // restart forever and never fire.
  const advanceRef = useRef(advance);
  useEffect(() => {
    advanceRef.current = advance;
  }, [advance]);
  const next = useCallback(() => advanceRef.current(), []);

  const restart = useCallback(() => setStatus("ready"), []);

  useEffect(() => {
    cardStartRef.current = Date.now();
  }, [index, queue]);

  // The focus timer's breaks stop the session clock, and the card's own.
  const pause = useCallback((on) => {
    if (on && !pausedRef.current) pausedAtRef.current = Date.now();
    if (!on && pausedRef.current && pausedAtRef.current) cardStartRef.current += Date.now() - pausedAtRef.current;
    pausedRef.current = on;
  }, []);

  // Leaving any other way than the exit button keeps what was answered too.
  // Back, a link or the sidebar unmount this screen while the page lives on,
  // so the normal save runs. Closing or reloading the tab ends the page, so
  // the schedules go in a request the browser finishes after it has gone,
  // with a token fetched while the session was running. Without this an
  // answered card came back next time, with its XP to earn again.
  const persistRef = useRef(persist);
  const statusRef = useRef(status);
  const tokenRef = useRef(null);
  useEffect(() => {
    persistRef.current = persist;
    statusRef.current = status;
  });
  useEffect(() => {
    if (status !== "session" || preset) return undefined;
    let live = true;
    const fetchToken = () =>
      getAuthToken()
        .then((tk) => {
          if (live) tokenRef.current = tk;
        })
        .catch(() => {});
    fetchToken();
    const id = setInterval(fetchToken, 20 * 60 * 1000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [status, preset]);
  useEffect(() => {
    const onHide = () => {
      if (statusRef.current !== "session" || !tokenRef.current) return;
      const pending = pendingRef.current;
      if (!Object.keys(pending).length || !VIEWS[viewRef.current]?.schedules) return;
      const reviews = reviewsRef.current;
      pendingRef.current = {};
      reviewsRef.current = [];
      const mode = modeRef.current === "interleaved" || modeRef.current === "shortSession" ? "spacedRepetition" : modeRef.current;
      for (const [deckId, scores] of Object.entries(groupScoresByDeck(pending))) {
        try {
          fetch("/api/revisionHandler?action=saveSRS", {
            method: "POST",
            keepalive: true,
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenRef.current}` },
            body: JSON.stringify({ deckId, scores, mode, reviews: reviews.filter((r) => r.deckId === deckId).slice(0, 100) }),
          }).catch(() => {});
        } catch {
          // Nothing more can be done as the page closes.
        }
      }
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      if (statusRef.current === "session") persistRef.current();
    };
  }, []);

  // Leaving early keeps what was done: the reviews so far are saved.
  const endEarly = useCallback(() => {
    const c = countsRef.current;
    if (c.forgot + c.hard + c.gotIt + c.easy > 0) finish();
    else setStatus("ready");
  }, [finish]);

  return {
    status,
    error,
    set,
    stats,
    quizCount,
    view,
    timer,
    mode: modeRef.current,
    pause,
    queue,
    index,
    current: queue[index] || null,
    counts,
    seconds,
    run,
    save,
    result,
    srs: srsRef.current,
    xpStart: xpStartRef.current,
    start,
    startItems,
    scoreTutor,
    judgeExplain,
    recordExam,
    recordActivity,
    rate,
    choose,
    next,
    finish,
    endEarly,
    restart,
    retrySave: persist,
  };
}
