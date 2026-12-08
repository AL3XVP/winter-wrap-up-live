// Winter Wrap-Up Live — host. The whole game runs in this browser tab;
// players' phones talk to it through public MQTT relays (secure websockets, port 443/8884/8084).
const BROKERS = [
  { url: "wss://broker.hivemq.com:8884/mqtt" },
  { url: "wss://public.cloud.shiftr.io", username: "public", password: "public" },
  { url: "wss://broker.emqx.io:8084/mqtt" },
];
const T = (pin, s) => "wwu7k3q/" + pin + "/" + s;  // topic names for one game
const INTRO_MS = 4000, GRACE_MS = 800, SAVE_KEY = "winterLive.host";
const LETTERS = ["A", "B", "C", "D"];
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const rand = n => crypto.getRandomValues(new Uint32Array(1))[0] % n;
const newId = () => [...crypto.getRandomValues(new Uint8Array(9))].map(b => b.toString(16).padStart(2, "0")).join("");

let QUIZ, QUESTIONS, game, relays = [], S = null, lastPhase = null, lastQ = null, tick = null;
const route = new Map();    // playerId -> index of the relay that phone uses
const lastSeen = new Map(); // playerId -> last time we heard from it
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
const online = id => Date.now() - (lastSeen.get(id) || 0) < 30000;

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
function sendTo(id, msg) {
  const c = relays[route.get(id)];
  if (c && c.connected) c.publish(T(game.pin, "p/" + id), JSON.stringify(msg));
}
function sendState(id) { sendTo(id, { t: "state", s: playerView(id) }); }
function update() { save(); for (const id of game.players.keys()) if (route.has(id)) sendState(id); render(); }

// ---------------- networking (public MQTT relays over secure websockets) ----------------
// The host listens on every relay; each phone uses the first relay it can reach.
function cleanName(raw) { return String(raw || "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, 16); }
const validPid = pid => typeof pid === "string" && /^[a-f0-9]{16,40}$/.test(pid);
function onMessage(i, m) {
  if (!m || typeof m !== "object" || !validPid(m.pid)) return;
  const pid = m.pid, wasOnline = online(pid);
  route.set(pid, i);
  if (m.t === "bye") { lastSeen.delete(pid); return presenceChanged(); }
  lastSeen.set(pid, Date.now());
  if (m.t === "join") {
    if (game.players.has(pid)) return attach(pid);
    if (m.rejoin) return sendTo(pid, { t: "gone" });
    const name = cleanName(m.name);
    const fail = msg => sendTo(pid, { t: "error", msg });
    if (!name) return fail("Enter a nickname.");
    if ([...game.players.values()].some(p => p.name.toLowerCase() === name.toLowerCase())) return fail("Someone already has that nickname. Try another.");
    if (game.phase === "final") return fail("This game has ended.");
    if (game.players.size >= 200) return fail("The game is full.");
    game.players.set(pid, freshPlayer(pid, name));
    save();
    attach(pid);
  } else if (m.t === "answer") {
    submitAnswer(pid, m.choice);
  } else if (!wasOnline && game.players.has(pid)) {
    sendState(pid); render();
  }
}
function attach(pid) {
  sendTo(pid, { t: "joined", id: pid, name: game.players.get(pid).name });
  sendState(pid); render();
}
function presenceChanged() {
  if (game.phase === "question") {
    const active = [...game.players.keys()].filter(online);
    if (active.length && active.every(pid => game.answers.has(pid))) return reveal();
  }
  render();
}
function kick(id) {
  sendTo(id, { t: "kicked" });
  game.players.delete(id); game.answers.delete(id); lastSeen.delete(id);
  update();
}

function status(text, bad) { $("net").textContent = text; $("err").textContent = text; $("err").style.display = bad ? "block" : "none"; }
function netStatus() {
  const up = relays.filter(c => c && c.connected).length;
  if (up) status("Ready for players", false);
  else status(netSince && Date.now() - netSince > 8000 ? "Can't reach the game relays — check the internet connection. Retrying…" : "Connecting…", !!(netSince && Date.now() - netSince > 8000));
}
let netSince = 0;
function openRelay() {
  for (const c of relays) try { c.end(true); } catch {}
  relays = []; route.clear();
  netSince = Date.now();
  const pin = game.pin;
  BROKERS.forEach((b, i) => {
    const c = mqtt.connect(b.url, { username: b.username, password: b.password, clientId: "wwuh_" + newId().slice(0, 12), reconnectPeriod: 3000, connectTimeout: 10000, clean: true, keepalive: 30 });
    relays[i] = c;
    c.on("connect", () => {
      c.subscribe(T(pin, "h"), { qos: 0 });
      c.publish(T(pin, "all"), JSON.stringify({ t: "hello" }));   // tells phones to re-sync after a host refresh
      netStatus();
    });
    c.on("message", (topic, buf) => { let m; try { m = JSON.parse(buf.toString()); } catch { return; } onMessage(i, m); });
    c.on("close", netStatus); c.on("offline", netStatus); c.on("error", () => {});
  });
  netStatus();
}
setInterval(() => {
  // heartbeat so phones know the host is still here; also refresh who is online
  if (!game) return;
  const msg = JSON.stringify({ t: "hb" });
  for (const c of relays) if (c && c.connected) c.publish(T(game.pin, "all"), msg);
  const now = [...game.players.keys()].filter(online).join();
  if (now !== lastOnline) { lastOnline = now; presenceChanged(); }
  netStatus();
}, 4000);
let lastOnline = "";

// ---------------- controls ----------------
$("startBtn").onclick = next; $("qBtn").onclick = next; $("lbBtn").onclick = next;
$("againBtn").onclick = () => { newGame(true, game.pin); update(); };
$("newBtn").onclick = () => {
  if (!confirm("Start a new game? Everyone will need to rejoin with a new PIN.")) return;
  for (const c of relays) if (c && c.connected) c.publish(T(game.pin, "all"), JSON.stringify({ t: "ended" }));
  newGame(false); save(); lastSeen.clear(); setTimeout(() => { openRelay(); render(); }, 300);
};
document.addEventListener("keydown", e => {
  if (!["Space", "Enter", "ArrowRight"].includes(e.code) || !game || game.phase === "final") return;
  if (game.phase === "lobby" && !game.players.size) return;
  e.preventDefault(); next();
});
addEventListener("pagehide", () => { for (const c of relays) try { c.end(true); } catch {} });
addEventListener("beforeunload", e => { if (game && game.phase !== "lobby" && game.phase !== "final") { e.preventDefault(); e.returnValue = ""; } });

// ---------------- rendering ----------------
function show(id) { document.querySelectorAll(".screen").forEach(s => s.classList.toggle("on", s.id === "s-" + id)); }
function qrDataUrl(text) {
  const qr = qrcode(0, "M"); qr.addData(text); qr.make();
  const svg = qr.createSvgTag({ cellSize: 8, margin: 1, scalable: true });
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg.replace(/black/g, "#0b1d3a"));
}

// ---------------- music ----------------
let musicPhase = null, finalTimer = null, lastTickSec = null, chipsShown = false;
function musicFor(phase) {
  clearTimeout(finalTimer);
  if (phase === "lobby" || phase === "leaderboard") Music.play("lobby");
  else if (phase === "intro") { Music.stop(); Music.sfx("whoosh"); }
  else if (phase === "question") { lastTickSec = null; Music.play("question"); }
  else if (phase === "reveal") { Music.stop(); Music.sfx(Date.now() >= S.endsAt - 300 ? "gong" : "ding"); }
  else if (phase === "final") {
    Music.stop(); Music.sfx("drumroll");
    finalTimer = setTimeout(() => { Music.sfx("fanfare"); finalTimer = setTimeout(() => Music.play("final"), 1800); }, 2700);
  }
}
function soundButton() {
  const b = $("soundBtn");
  b.classList.toggle("ask", !Music.muted && !Music.unlocked);
  b.textContent = Music.muted ? "🔇 Music off" : Music.unlocked ? "🔊 Music on" : "🔈 Click for music";
}
$("soundBtn").onclick = () => { if (!Music.justUnlocked || Music.muted) Music.toggle(); soundButton(); };
Music.onChange(soundButton);
// buttons shouldn't keep keyboard focus, or Space would press them again
document.addEventListener("click", e => { const b = e.target.closest && e.target.closest("button"); if (b) b.blur(); });
document.addEventListener("keydown", e => { if (e.code === "KeyM") { Music.toggle(); soundButton(); } });
setInterval(soundButton, 1000);
soundButton();

function render() {
  S = hostView();
  const phase = S.phase, q = S.question;
  if (phase !== musicPhase) { musicPhase = phase; musicFor(phase); }
  const changed = phase !== lastPhase || (q && q.index) !== lastQ;
  lastPhase = phase; lastQ = q && q.index;
  clearInterval(tick);

  if (phase === "lobby") {
    show("lobby");
    $("qcount").textContent = S.total + " questions";
    $("pin").textContent = S.pin.slice(0, 3) + " " + S.pin.slice(3);
    if ($("qr").dataset.pin !== S.pin) { $("qr").src = qrDataUrl(joinUrl() + "?pin=" + S.pin); $("qr").dataset.pin = S.pin; }
    $("pcount").textContent = S.players.length;
    $("startBtn").disabled = !S.players.length;
    const box = $("names"), have = new Map([...box.children].map(c => [c.dataset.id, c]));
    const ids = new Set(S.players.map(p => p.id));
    for (const [id, c] of have) if (!ids.has(id)) c.remove();
    for (const p of S.players) {
      let c = have.get(p.id);
      if (!c) { if (chipsShown) Music.sfx("join"); c = el("div", "chip", p.name); c.dataset.id = p.id; c.title = "Remove " + p.name; c.onclick = () => { if (confirm("Remove " + p.name + " from the game?")) kick(p.id); }; box.appendChild(c); }
      c.classList.toggle("off", !p.online);
    }
    chipsShown = true;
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
        const left = Math.max(0, S.endsAt - Date.now()), sec = Math.ceil(left / 1000);
        $("timerN").textContent = sec;
        if (sec !== lastTickSec) { lastTickSec = sec; if (sec > 0 && sec <= 5) Music.sfx("tick"); }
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
  save(); openRelay(); render();
}).catch(() => status("Couldn't load questions.json", true));
