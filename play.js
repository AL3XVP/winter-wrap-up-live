// Winter Wrap-Up Live — player. Talks to the host's browser through public MQTT relays (secure websockets).
const BROKERS = [
  { url: "wss://broker.hivemq.com:8884/mqtt" },
  { url: "wss://public.cloud.shiftr.io", username: "public", password: "public" },
  { url: "wss://broker.emqx.io:8084/mqtt" },
];
const T = (pin, s) => "wwu7k3q/" + pin + "/" + s;
const LETTERS = ["A", "B", "C", "D"];
const STORE = "winterLive.player";
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const newPid = () => [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, "0")).join("");

let me = JSON.parse(localStorage.getItem(STORE) || "null"); // { pid, pin, name }
let client = null, clientKey = "", waiter = null, inGame = false, lastHb = 0, downSince = 0, lastRejoin = 0, reconnecting = false;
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
function tryBroker(b, pin, pid) {
  return new Promise(resolve => {
    const c = mqtt.connect(b.url, {
      username: b.username, password: b.password, clientId: "wwup_" + newPid().slice(0, 14),
      reconnectPeriod: 2000, connectTimeout: 7000, clean: true, keepalive: 20,
      will: { topic: T(pin, "h"), payload: JSON.stringify({ t: "bye", pid }), qos: 0, retain: false },
    });
    c.on("error", () => {});
    const t = setTimeout(() => { try { c.end(true); } catch {} resolve(null); }, 8000);
    c.once("connect", () => {
      c.subscribe([T(pin, "p/" + pid), T(pin, "all")], err => {
        clearTimeout(t);
        if (err) { try { c.end(true); } catch {} resolve(null); } else resolve(c);
      });
    });
  });
}
async function connectRelay(pin, pid) {
  const key = pin + "/" + pid;
  if (client && clientKey === key && client.connected) return client;
  if (client) try { client.end(true); } catch {}
  client = null; clientKey = "";
  for (const b of BROKERS) {
    const c = await tryBroker(b, pin, pid);
    if (!c) continue;
    client = c; clientKey = key;
    c.on("message", (topic, buf) => {
      let m; try { m = JSON.parse(buf.toString()); } catch { return; }
      if (topic.endsWith("/all")) onBroadcast(m); else onPrivate(m);
    });
    c.on("connect", () => { downSince = 0; if (inGame) sendRejoin(true); });   // auto-reconnects re-subscribe by themselves
    c.on("offline", () => { if (!downSince) downSince = Date.now(); if (inGame) offline(true); });
    return c;
  }
  throw new Error("net");
}
function send(msg) {
  if (!(client && client.connected && me && me.pid)) return false;
  client.publish(T(me.pin, "h"), JSON.stringify({ ...msg, pid: me.pid }));
  return true;
}
function sendRejoin(force) {
  if (!force && Date.now() - lastRejoin < 3000) return;
  lastRejoin = Date.now();
  send({ t: "join", rejoin: true });
}
// ask the host something and wait for joined / error / gone
async function request(pin, pid, msg) {
  const c = await connectRelay(pin, pid);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { waiter = null; reject(new Error("nogame")); }, 10000);
    waiter = { resolve: m => { clearTimeout(t); resolve(m); }, reject: e => { clearTimeout(t); reject(e); } };
    c.publish(T(pin, "h"), JSON.stringify({ ...msg, pid }));
  });
}
function onPrivate(m) {
  if (waiter && (m.t === "joined" || m.t === "error" || m.t === "gone")) {
    const w = waiter; waiter = null;
    if (m.t === "joined") w.resolve(m); else w.reject(new Error(m.t === "gone" ? "gone" : "error:" + m.msg));
    return;
  }
  if (!inGame) return;
  if (m.t === "state") { lastHb = Date.now(); offline(false); S = m.s; offset = S.hostNow - Date.now(); render(); }
  else if (m.t === "kicked" || m.t === "gone") goneScreen("The host removed you from the game, or started a new one.");
}
function onBroadcast(m) {
  if (!inGame) return;
  if (m.t === "hb") { lastHb = Date.now(); offline(false); }
  else if (m.t === "hello") { lastHb = Date.now(); sendRejoin(true); }     // host page was refreshed
  else if (m.t === "ended") goneScreen("The host started a new game. Ask for the new PIN.");
}
function goneScreen(text) {
  inGame = false; offline(false); mood(null);
  if (client) try { client.end(true); } catch {}
  client = null; clientKey = "";
  localStorage.removeItem(STORE);
  me = me ? { name: me.name } : null;
  $("goneSub").textContent = text;
  show("gone");
}
// watchdog: stay in touch with the host, recover from dropped connections
setInterval(async () => {
  if (!inGame) return;
  const now = Date.now();
  if (client && client.connected) {
    send({ t: "ping" });
    if (now - lastHb > 12000) { offline(true); sendRejoin(false); }
    if (now - lastHb > 10 * 60e3) goneScreen("The game isn't running anymore.");
  } else if (!reconnecting && downSince && now - downSince > 15000) {
    // this relay has been down a while: try the others
    reconnecting = true;
    try { await connectRelay(me.pin, me.pid); downSince = 0; sendRejoin(true); } catch { downSince = Date.now(); }
    reconnecting = false;
  }
}, 4000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !inGame) return;
  if (client && client.connected) sendRejoin(true);
  else if (client) try { client.reconnect(); } catch {}
});

// ---------------- join ----------------
$("joinForm").onsubmit = async e => {
  e.preventDefault();
  const pin = $("pinIn").value.replace(/\D/g, ""), name = $("nameIn").value.trim();
  if (pin.length !== 6) return $("joinMsg").textContent = "The game PIN has 6 digits.";
  if (!name) return $("joinMsg").textContent = "Pick a nickname.";
  $("joinBtn").disabled = true; $("joinBtn").textContent = "Joining…"; $("joinMsg").textContent = "";
  const pid = newPid();
  try {
    const m = await request(pin, pid, { t: "join", name });
    me = { pid, pin, name: m.name };
    localStorage.setItem(STORE, JSON.stringify(me));
    inGame = true; lastHb = Date.now();
  } catch (err) {
    const why = err.message;
    $("joinMsg").textContent = why.startsWith("error:") ? why.slice(6)
      : why === "nogame" ? "No game found with that PIN. Check the big screen."
      : "Couldn't reach the game. Try switching between Wi-Fi and cellular data.";
  } finally { $("joinBtn").disabled = false; $("joinBtn").textContent = "Join"; }
};
$("rejoinBtn").onclick = () => { $("pinIn").value = ""; show("join"); };

function answer(i) {
  if (pending !== null || !S) return;
  pending = i;
  if (navigator.vibrate) navigator.vibrate(30);
  showLocked(i);
  if (!send({ t: "answer", choice: i })) { pending = null; offline(true); render(); }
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
  request(me.pin, me.pid, { t: "join", rejoin: true })
    .then(() => { inGame = true; lastHb = Date.now(); })
    .catch(() => { localStorage.removeItem(STORE); me = { name: me.name }; show("join"); });
}
