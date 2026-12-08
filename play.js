// Winter Wrap-Up Live — player. Connects straight to the host's browser (WebRTC via PeerJS).
const PREFIX = "wwu-live-7k3q-";
const LETTERS = ["A", "B", "C", "D"];
const STORE = "winterLive.player";
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let me = JSON.parse(localStorage.getItem(STORE) || "null"); // { pid, pin, name }
let peer = null, conn = null, dialFail = null, inGame = false, retryTimer = null, lostSince = 0;
let S = null, offset = 0, tick = null, pending = null, lastKey = null;

const params = new URLSearchParams(location.search);
if (params.get("pin")) $("pinIn").value = params.get("pin");
else if (me && me.pin) $("pinIn").value = me.pin;
if (me && me.name) $("nameIn").value = me.name;

function show(id) {
  document.querySelectorAll(".screen").forEach(s => s.classList.toggle("on", s.id === "s-" + id));
  $("hdr").style.display = id === "join" || id === "gone" ? "none" : "flex";
}
function mood(m) { document.body.classList.remove("good", "bad"); if (m) document.body.classList.add(m); }
const ordinal = n => n + (["th", "st", "nd", "rd"][(n % 100 - 20) % 10] || ["th", "st", "nd", "rd"][n % 100] || "th");
const offline = on => { $("offline").style.display = on ? "block" : "none"; };

// ---------------- connection ----------------
function ensurePeer() {
  return new Promise((resolve, reject) => {
    if (peer && peer.open) return resolve(peer);
    if (peer) try { peer.destroy(); } catch {}
    const p = peer = new Peer({ debug: 0 });
    const t = setTimeout(() => reject(new Error("net")), 15000);
    p.on("open", () => { clearTimeout(t); resolve(p); });
    p.on("error", e => {
      if (e.type === "peer-unavailable") { if (dialFail) dialFail("nogame"); }
      else { clearTimeout(t); reject(new Error("net")); if (dialFail) dialFail("net"); }
    });
    p.on("disconnected", () => { /* signaling lost; data channel may still be fine */ });
  });
}
async function dial(pin, hello) {
  const p = await ensurePeer();
  return new Promise((resolve, reject) => {
    const c = p.connect(PREFIX + pin, { serialization: "json", reliable: true });
    let done = false;
    const t = setTimeout(() => fail("timeout"), 15000);
    function fail(why) { if (done) return; done = true; clearTimeout(t); dialFail = null; try { c.close(); } catch {} reject(new Error(why)); }
    dialFail = fail;
    c.on("open", () => c.send(hello));
    c.on("data", m => {
      if (done) return onData(m);
      if (m.t === "joined") { done = true; clearTimeout(t); dialFail = null; conn = c; resolve(m); }
      else if (m.t === "error") fail("error:" + m.msg);
      else if (m.t === "gone") fail("gone");
    });
    c.on("close", () => { if (!done) fail("closed"); else if (conn === c) onLost(); });
    c.on("error", () => { if (!done) fail("net"); });
  });
}

function onData(m) {
  if (m.t === "state") { offline(false); S = m.s; offset = S.hostNow - Date.now(); render(); }
  else if (m.t === "kicked") goneScreen("The host removed you from the game, or started a new one.");
}
function goneScreen(text) {
  inGame = false; clearTimeout(retryTimer); offline(false); mood(null);
  if (conn) try { conn.close(); } catch {}
  conn = null;
  localStorage.removeItem(STORE);
  me = me ? { name: me.name } : null;
  $("goneSub").textContent = text;
  show("gone");
}
function onLost() {
  if (!inGame) return;
  conn = null; offline(true);
  if (!lostSince) lostSince = Date.now();
  clearTimeout(retryTimer);
  retryTimer = setTimeout(rejoin, 1500);
}
async function rejoin() {
  if (!inGame || (conn && conn.open)) return;
  try {
    await dial(me.pin, { t: "join", pid: me.pid, rejoin: true });
    lostSince = 0; offline(false);
  } catch (e) {
    if (e.message === "gone") return goneScreen("The host removed you from the game, or started a new one.");
    if (e.message === "nogame" && Date.now() - lostSince > 5 * 60e3) return goneScreen("The game isn't running anymore.");
    retryTimer = setTimeout(rejoin, 2500);
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && inGame && !(conn && conn.open)) { clearTimeout(retryTimer); rejoin(); }
});

// ---------------- join ----------------
$("joinForm").onsubmit = async e => {
  e.preventDefault();
  const pin = $("pinIn").value.replace(/\D/g, ""), name = $("nameIn").value.trim();
  if (pin.length !== 6) return $("joinMsg").textContent = "The game PIN has 6 digits.";
  if (!name) return $("joinMsg").textContent = "Pick a nickname.";
  $("joinBtn").disabled = true; $("joinBtn").textContent = "Joining…"; $("joinMsg").textContent = "";
  try {
    const m = await dial(pin, { t: "join", name });
    me = { pid: m.id, pin, name: m.name };
    localStorage.setItem(STORE, JSON.stringify(me));
    inGame = true;
  } catch (err) {
    const why = err.message;
    $("joinMsg").textContent = why.startsWith("error:") ? why.slice(6)
      : why === "nogame" ? "No game found with that PIN. Check the big screen."
      : "Couldn't connect. Check your internet and try again.";
  } finally { $("joinBtn").disabled = false; $("joinBtn").textContent = "Join"; }
};
$("rejoinBtn").onclick = () => { $("pinIn").value = ""; show("join"); };

function answer(i) {
  if (pending !== null || !S) return;
  pending = i;
  if (navigator.vibrate) navigator.vibrate(30);
  showLocked(i);
  if (conn && conn.open) conn.send({ t: "answer", choice: i });
  else { pending = null; offline(true); render(); }
}
function showLocked(i) {
  const c = $("lockedChoice"); c.className = "chosen a" + i;
  c.textContent = LETTERS[i] + " · " + S.question.choices[i];
  show("locked");
}

// ---------------- screens ----------------
function render() {
  clearInterval(tick); mood(null);
  if (S.phase === "unknown") return goneScreen("The host removed you from the game, or started a new one.");
  const q = S.question;
  $("hName").textContent = S.me.name;
  $("hScore").textContent = S.me.score.toLocaleString();
  const key = S.phase + ":" + (q ? q.index : "");
  if (key !== lastKey) { pending = null; lastKey = key; }

  switch (S.phase) {
    case "lobby":
      $("waitBig").textContent = "You're in!"; $("waitSub").textContent = "See your name on the big screen?"; $("waitSpin").style.display = "";
      show("wait"); break;
    case "intro":
      $("introNum").textContent = `Question ${q.index + 1} of ${q.total}`;
      $("introText").textContent = q.text;
      show("intro"); break;
    case "question": {
      if (S.answer !== null || pending !== null) { showLocked(S.answer !== null ? S.answer : pending); break; }
      $("qNum").textContent = `Question ${q.index + 1} of ${q.total}`;
      $("qText").textContent = q.text;
      const box = $("answers");
      if (box.dataset.q !== String(q.index)) {
        box.innerHTML = ""; box.dataset.q = q.index;
        q.choices.forEach((c, i) => { const b = el("button", "ans a" + i); b.append(el("span", "k", LETTERS[i]), el("span", null, c)); b.onclick = () => answer(i); box.appendChild(b); });
      }
      const upd = () => { $("qTime").textContent = Math.ceil(Math.max(0, S.endsAt - (Date.now() + offset)) / 1000); };
      upd(); tick = setInterval(upd, 200);
      show("question"); break;
    }
    case "reveal": {
      const r = S.result, right = q.choices[q.answer];
      if (r.correct === true) { mood("good"); $("rBadge").textContent = "✓"; $("rBig").textContent = "Correct!"; $("rPts").textContent = "+" + r.points; }
      else if (r.correct === false) { mood("bad"); $("rBadge").textContent = "✕"; $("rBig").textContent = "Not quite"; $("rPts").textContent = "+0"; }
      else { mood("bad"); $("rBadge").textContent = "⏱"; $("rBig").textContent = "Time's up"; $("rPts").textContent = "+0"; }
      $("rSub").textContent = r.correct === true ? (S.me.streak > 1 ? `🔥 ${S.me.streak} in a row` : "Nice one!") : `Answer: ${LETTERS[q.answer]} · ${right}`;
      $("rRank").textContent = `You're in ${ordinal(S.me.rank)} place of ${S.me.of}`;
      show("result"); break;
    }
    case "leaderboard":
      $("waitBig").textContent = ordinal(S.me.rank) + " place";
      $("waitSub").textContent = `${S.me.score.toLocaleString()} points · next question coming up`;
      $("waitSpin").style.display = "none";
      show("wait"); break;
    case "final": {
      const rk = S.me.rank;
      $("fBadge").textContent = rk === 1 ? "🏆" : rk === 2 ? "🥈" : rk === 3 ? "🥉" : "❄";
      $("fBig").textContent = rk <= 3 ? `You finished ${ordinal(rk)}!` : `${ordinal(rk)} of ${S.me.of}`;
      $("fPts").textContent = S.me.score.toLocaleString() + " pts";
      show("final"); break;
    }
  }
}

// ---------------- boot: quietly rejoin a game this phone was already in ----------------
if (me && me.pid && me.pin && (!params.get("pin") || params.get("pin") === me.pin)) {
  $("waitBig").textContent = "Rejoining…"; $("waitSub").textContent = ""; show("wait"); $("hdr").style.display = "none";
  dial(me.pin, { t: "join", pid: me.pid, rejoin: true })
    .then(() => { inGame = true; })
    .catch(() => { localStorage.removeItem(STORE); me = { name: me.name }; show("join"); });
}
