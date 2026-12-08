// Winter Wrap-Up Live — host. The whole game runs in this browser tab;
// players' phones connect to it directly (WebRTC via PeerJS).
const PREFIX = "wwu-live-7k3q-";          // namespaces our game PINs on the public PeerJS server
const INTRO_MS = 4000, GRACE_MS = 800, SAVE_KEY = "winterLive.host";
const LETTERS = ["A", "B", "C", "D"];
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const rand = n => crypto.getRandomValues(new Uint32Array(1))[0] % n;
const newId = () => [...crypto.getRandomValues(new Uint8Array(9))].map(b => b.toString(16).padStart(2, "0")).join("");

let idRetries = 0;
let QUIZ, QUESTIONS, game, peer, S = null, lastPhase = null, lastQ = null, tick = null;
const conns = new Map(); // playerId -> DataConnection
const joinUrl = () => new URL(".", location.href).href;

// ---------------- game state ----------------
function freshPlayer(id, name) { return { id, name, score: 0, streak: 0, lastPoints: 0, lastCorrect: null, prevRank: null }; }
function newGame(keepPlayers, pin) {
  if (game) clearTimeout(game.timer);
  const players = new Map();
  if (keepPlayers && game) for (const p of game.players.values()) players.set(p.id, freshPlayer(p.id, p.name));
  game = { pin: pin || String(100000 + rand(900000)), phase: "lobby", q: -1, openedAt: 0, endsAt: 0, timer: null, players, answers: new Map(), counts: [0, 0, 0, 0] };
}
const ranked = () => [...game.players.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
const online = id => { const c = conns.get(id); return !!(c && c.open); };

function save() {
  const { pin, phase, q } = game;
  localStorage.setItem(SAVE_KEY, JSON.stringify({ pin, phase, q, players: [...game.players.values()], savedAt: Date.now() }));
}
function restore() {
  try {
    const s = JSON.parse(localStorage.getItem(SAVE_KEY) || "null");
    if (!s || Date.now() - s.savedAt > 4 * 3600e3 || s.phase === "final") return false;
    newGame(false, s.pin);
    for (const p of s.players) game.players.set(p.id, p);
    // a refresh during "get ready" replays that question; mid-answers it ends the question
    game.q = s.phase === "intro" ? s.q - 1 : s.q;
    if (game.q < 0) { game.q = -1; game.phase = "lobby"; }
    else game.phase = s.phase !== "intro" && game.q >= QUESTIONS.length - 1 ? "final" : "leaderboard";
    return true;
  } catch { return false; }
}

// ---------------- phases ----------------
function startQuestion(index) {
  clearTimeout(game.timer);
  game.q = index;
  ranked().forEach((p, i) => { p.prevRank = index === 0 ? null : i + 1; });
  game.answers = new Map(); game.counts = [0, 0, 0, 0];
  game.phase = "intro"; game.endsAt = Date.now() + INTRO_MS;
  game.timer = setTimeout(openAnswers, INTRO_MS);
  update();
}
function openAnswers() {
  clearTimeout(game.timer);
  const q = QUESTIONS[game.q];
  game.phase = "question"; game.openedAt = Date.now(); game.endsAt = game.openedAt + q.time * 1000;
  game.timer = setTimeout(reveal, q.time * 1000 + GRACE_MS);
  update();
}
function reveal() {
  clearTimeout(game.timer);
  if (game.phase !== "question") return;
  for (const p of game.players.values()) if (!game.answers.has(p.id)) { p.streak = 0; p.lastPoints = 0; p.lastCorrect = null; }
  game.phase = "reveal";
  update();
}
function next() {
  switch (game.phase) {
    case "lobby": if (game.players.size) startQuestion(0); break;
    case "intro": openAnswers(); break;
    case "question": reveal(); break;
    case "reveal": game.phase = game.q >= QUESTIONS.length - 1 ? "final" : "leaderboard"; update(); break;
    case "leaderboard": startQuestion(game.q + 1); break;
  }
}
function submitAnswer(id, choice) {
  const p = game.players.get(id);
  if (!p || game.phase !== "question" || game.answers.has(id)) return;
  if (!(Number.isInteger(choice) && choice >= 0 && choice < 4)) return;
  const q = QUESTIONS[game.q], ms = Math.max(0, Date.now() - game.openedAt);
  if (ms > q.time * 1000 + GRACE_MS) return;
  const correct = choice === q.answer;
  let points = 0;
  if (correct) {
    p.streak += 1;
    points = Math.round(1000 * (1 - Math.min(1, ms / (q.time * 1000)) / 2)) + Math.min(p.streak - 1, 5) * 100;
  } else p.streak = 0;
  p.score += points; p.lastPoints = points; p.lastCorrect = correct;
  game.answers.set(id, { choice, ms, points });
  game.counts[choice] += 1;
  const active = [...game.players.keys()].filter(online);
  if (active.length && active.every(pid => game.answers.has(pid))) reveal();
  else { sendState(id); render(); }
}

// ---------------- views ----------------
function questionPublic(withAnswer) {
  if (game.q < 0) return null;
  const q = QUESTIONS[game.q];
  return { index: game.q, total: QUESTIONS.length, text: q.question, choices: q.choices, time: q.time, answer: withAnswer ? q.answer : undefined };
}
const showsAnswer = () => ["reveal", "leaderboard", "final"].includes(game.phase);
function hostView() {
  return {
    phase: game.phase, pin: game.pin, total: QUESTIONS.length, endsAt: game.endsAt,
    question: questionPublic(showsAnswer()), answered: game.answers.size,
    connected: [...game.players.keys()].filter(online).length,
    counts: showsAnswer() ? game.counts : null,
    players: ranked().map((p, i) => ({ id: p.id, name: p.name, score: p.score, rank: i + 1, prevRank: p.prevRank, online: online(p.id) })),
  };
}
function playerView(id) {
  const p = game.players.get(id);
  if (!p) return { phase: "unknown" };
  const a = game.answers.get(id);
  return {
    phase: game.phase, hostNow: Date.now(), endsAt: game.endsAt, question: questionPublic(showsAnswer()),
    me: { name: p.name, score: p.score, streak: p.streak, rank: ranked().findIndex(x => x.id === id) + 1, of: game.players.size },
    answer: a ? a.choice : null,
    result: showsAnswer() ? { correct: p.lastCorrect, points: p.lastPoints } : null,
  };
}
function sendState(id) { const c = conns.get(id); if (c && c.open) try { c.send({ t: "state", s: playerView(id) }); } catch {} }
function update() { save(); for (const id of conns.keys()) sendState(id); render(); }

// ---------------- networking ----------------
function cleanName(raw) { return String(raw || "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, 16); }
function onMessage(conn, m) {
  if (!m || typeof m !== "object") return;
  if (m.t === "join") {
    if (m.pid && game.players.has(m.pid)) return attach(conn, m.pid);
    if (m.rejoin) { try { conn.send({ t: "gone" }); } catch {} return; }
    const name = cleanName(m.name);
    const fail = msg => { try { conn.send({ t: "error", msg }); } catch {} };
    if (!name) return fail("Enter a nickname.");
    if ([...game.players.values()].some(p => p.name.toLowerCase() === name.toLowerCase())) return fail("Someone already has that nickname. Try another.");
    if (game.phase === "final") return fail("This game has ended.");
    if (game.players.size >= 200) return fail("The game is full.");
    const id = newId();
    game.players.set(id, freshPlayer(id, name));
    save();
    attach(conn, id);
  } else if (m.t === "answer" && conn.pid) {
    submitAnswer(conn.pid, m.choice);
  }
}
function attach(conn, id) {
  const old = conns.get(id);
  if (old && old !== conn) try { old.close(); } catch {}
  conn.pid = id; conns.set(id, conn);
  conn.send({ t: "joined", id, name: game.players.get(id).name });
  sendState(id); render();
}
function onClose(conn) {
  if (conn.pid && conns.get(conn.pid) === conn) conns.delete(conn.pid);
  if (game.phase === "question") {
    const active = [...game.players.keys()].filter(online);
    if (active.length && active.every(pid => game.answers.has(pid))) return reveal();
  }
  render();
}
function kick(id) {
  const c = conns.get(id);
  if (c) { try { c.send({ t: "kicked" }); } catch {} setTimeout(() => { try { c.close(); } catch {} }, 300); conns.delete(id); }
  game.players.delete(id); game.answers.delete(id);
  update();
}

function status(text, bad) { $("net").textContent = text; $("err").textContent = text; $("err").style.display = bad ? "block" : "none"; }
function openPeer() {
  if (peer) { try { peer.destroy(); } catch {} }
  for (const c of conns.values()) try { c.close(); } catch {}
  conns.clear();
  status("Connecting…", false);
  peer = new Peer(PREFIX + game.pin, { debug: 0 });
  peer.on("open", () => { idRetries = 0; status("Ready for players", false); });
  peer.on("connection", conn => {
    conn.on("data", m => onMessage(conn, m));
    conn.on("close", () => onClose(conn));
    conn.on("error", () => onClose(conn));
  });
  peer.on("disconnected", () => { status("Lost connection — retrying…", true); setTimeout(() => { if (peer && !peer.destroyed) peer.reconnect(); }, 1500); });
  peer.on("error", e => {
    if (e.type === "unavailable-id") {
      // After a refresh the old connection can hold the PIN for a few seconds: retry, then give up and pick a new PIN.
      if (idRetries++ < 6) { status("Reclaiming game PIN…", false); setTimeout(openPeer, 2500); }
      else { idRetries = 0; newGame(true); save(); openPeer(); render(); }
    } else if (e.type === "network" || e.type === "server-error" || e.type === "socket-error" || e.type === "socket-closed") {
      status("Can't reach the game server — check the internet connection. Retrying…", true);
      setTimeout(() => { if (peer && !peer.destroyed && peer.disconnected) peer.reconnect(); }, 3000);
    }
  });
}

// ---------------- controls ----------------
$("startBtn").onclick = next; $("qBtn").onclick = next; $("lbBtn").onclick = next;
$("againBtn").onclick = () => { newGame(true, game.pin); update(); };
$("newBtn").onclick = () => {
  if (!confirm("Start a new game? Everyone will need to rejoin with a new PIN.")) return;
  for (const c of conns.values()) try { c.send({ t: "kicked" }); } catch {}
  newGame(false); save(); openPeer(); render();
};
document.addEventListener("keydown", e => {
  if (!["Space", "Enter", "ArrowRight"].includes(e.code) || !game || game.phase === "final") return;
  if (game.phase === "lobby" && !game.players.size) return;
  e.preventDefault(); next();
});
addEventListener("pagehide", () => { if (peer) try { peer.destroy(); } catch {} });
addEventListener("beforeunload", e => { if (game && game.phase !== "lobby" && game.phase !== "final") { e.preventDefault(); e.returnValue = ""; } });

// ---------------- rendering ----------------
function show(id) { document.querySelectorAll(".screen").forEach(s => s.classList.toggle("on", s.id === "s-" + id)); }
function qrDataUrl(text) {
  const qr = qrcode(0, "M"); qr.addData(text); qr.make();
  const svg = qr.createSvgTag({ cellSize: 8, margin: 1, scalable: true });
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg.replace(/black/g, "#0b1d3a"));
}

function render() {
  S = hostView();
  const phase = S.phase, q = S.question;
  const changed = phase !== lastPhase || (q && q.index) !== lastQ;
  lastPhase = phase; lastQ = q && q.index;
  clearInterval(tick);

  if (phase === "lobby") {
    show("lobby");
    $("qcount").textContent = S.total + " questions";
    $("joinUrl").textContent = joinUrl().replace(/^https?:\/\//, "").replace(/\/$/, "");
    $("pin").textContent = S.pin.slice(0, 3) + " " + S.pin.slice(3);
    if ($("qr").dataset.pin !== S.pin) { $("qr").src = qrDataUrl(joinUrl() + "?pin=" + S.pin); $("qr").dataset.pin = S.pin; }
    $("pcount").textContent = S.players.length;
    $("startBtn").disabled = !S.players.length;
    const box = $("names"), have = new Map([...box.children].map(c => [c.dataset.id, c]));
    const ids = new Set(S.players.map(p => p.id));
    for (const [id, c] of have) if (!ids.has(id)) c.remove();
    for (const p of S.players) {
      let c = have.get(p.id);
      if (!c) { c = el("div", "chip", p.name); c.dataset.id = p.id; c.title = "Remove " + p.name; c.onclick = () => { if (confirm("Remove " + p.name + " from the game?")) kick(p.id); }; box.appendChild(c); }
      c.classList.toggle("off", !p.online);
    }
    return;
  }

  if (phase === "intro") {
    show("intro");
    $("introNum").textContent = `Question ${q.index + 1} of ${q.total}`;
    $("introText").textContent = q.text;
    const bar = $("introBar"), total = S.endsAt - Date.now();
    if (changed) { bar.style.transition = "none"; bar.style.width = "0"; requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.transition = `width ${Math.max(0, total)}ms linear`; bar.style.width = "100%"; })); }
    return;
  }

  if (phase === "question" || phase === "reveal") {
    show("question");
    $("qNum").textContent = `Question ${q.index + 1} of ${q.total}`;
    $("qText").textContent = q.text;
    const tiles = $("tiles");
    if (changed || !tiles.children.length) {
      tiles.innerHTML = "";
      q.choices.forEach((c, i) => { const t = el("div", "tile t" + i); t.append(el("div", "k", LETTERS[i]), el("div", "t", c), el("div", "ok", "✓")); tiles.appendChild(t); });
    }
    const revealed = phase === "reveal";
    tiles.classList.toggle("revealed", revealed);
    [...tiles.children].forEach((t, i) => t.classList.toggle("right", revealed && i === q.answer));
    $("ansN").textContent = S.answered;
    $("ansL").textContent = S.answered === 1 ? "answer" : "answers";
    const bars = $("bars"), timer = $("timer");
    if (revealed) {
      timer.style.visibility = "hidden";
      if (changed || !bars.children.length) {
        bars.innerHTML = "";
        const max = Math.max(1, ...S.counts);
        S.counts.forEach((n, i) => {
          const b = el("div", "bar" + (i === q.answer ? "" : " dim"));
          const f = el("div", "fill t" + i); f.style.height = "0";
          b.append(el("div", "v", (i === q.answer ? "✓ " : "") + n), f);
          bars.appendChild(b);
          requestAnimationFrame(() => requestAnimationFrame(() => { f.style.height = `calc(${(n / max) * 100}% - 3rem)`; }));
        });
      }
      $("qBtn").textContent = q.index + 1 >= q.total ? "Final results" : "Leaderboard";
      $("qHint").textContent = "Space = continue";
    } else {
      bars.innerHTML = "";
      timer.style.visibility = "visible";
      $("qBtn").textContent = "Skip";
      $("qHint").textContent = `${S.answered} of ${S.connected} answered · Space = skip`;
      const upd = () => {
        const left = Math.max(0, S.endsAt - Date.now());
        $("timerN").textContent = Math.ceil(left / 1000);
        timer.style.setProperty("--p", (left / (q.time * 1000)) * 100 + "%");
      };
      upd(); tick = setInterval(upd, 100);
    }
    return;
  }

  if (phase === "leaderboard") {
    show("leaderboard");
    $("lbNum").textContent = `After question ${q.index + 1} of ${q.total}`;
    if (changed) {
      const board = $("board"); board.innerHTML = "";
      S.players.slice(0, 5).forEach((p, i) => {
        const r = el("div", "row"); r.style.animationDelay = i * 0.08 + "s";
        const mv = p.prevRank ? p.prevRank - p.rank : 0;
        r.append(el("div", "r", p.rank), el("div", "nm", p.name), el("div", "mv" + (mv < 0 ? " down" : ""), mv > 0 ? "▲" + mv : mv < 0 ? "▼" + -mv : ""), el("div", "sc", p.score.toLocaleString()));
        board.appendChild(r);
      });
    }
    return;
  }

  if (phase === "final") {
    show("final");
    if (changed) {
      const pod = $("podium"); pod.innerHTML = "";
      const top = S.players.slice(0, 3);
      [[1, "s2"], [0, "s1"], [2, "s3"]].forEach(([i, cls]) => {
        const p = top[i]; if (!p) return;
        const s = el("div", "step " + cls);
        s.append(el("div", "who", p.name), el("div", "pts", p.score.toLocaleString() + " pts"), el("div", "blk", String(i + 1)));
        pod.appendChild(s);
      });
      burst();
    }
  }
}

// ---------------- snow ----------------
const cv = $("snow"), cx = cv.getContext("2d"); let flakes = [];
function resize() { cv.width = innerWidth * devicePixelRatio; cv.height = innerHeight * devicePixelRatio; }
addEventListener("resize", resize); resize();
function flake(heavy) { return { x: Math.random() * cv.width, y: heavy ? -Math.random() * cv.height : Math.random() * cv.height, r: (Math.random() * 2.4 + .8) * devicePixelRatio * (heavy ? 1.6 : 1), s: (Math.random() * .6 + .3) * devicePixelRatio * (heavy ? 2.2 : 1), w: Math.random() * 6.28, heavy }; }
for (let i = 0; i < 90; i++) flakes.push(flake(false));
function burst() { for (let i = 0; i < 220; i++) flakes.push(flake(true)); }
(function loop() {
  cx.clearRect(0, 0, cv.width, cv.height); cx.fillStyle = "rgba(255,255,255,.8)";
  flakes = flakes.filter(f => !(f.heavy && f.y > cv.height + 10));
  for (const f of flakes) {
    f.y += f.s; f.w += .01; f.x += Math.sin(f.w) * .4 * devicePixelRatio;
    if (f.y > cv.height + 5 && !f.heavy) { f.y = -5; f.x = Math.random() * cv.width; }
    cx.beginPath(); cx.arc(f.x, f.y, f.r, 0, 6.28); cx.fill();
  }
  requestAnimationFrame(loop);
})();

// ---------------- boot ----------------
fetch("questions.json", { cache: "no-store" }).then(r => r.json()).then(data => {
  QUIZ = data; QUESTIONS = data.questions;
  if (!restore()) newGame(false);
  save(); openPeer(); render();
}).catch(() => status("Couldn't load questions.json", true));
