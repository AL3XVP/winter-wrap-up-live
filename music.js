// Winter Wrap-Up Live — original music and sound effects, synthesized live with the Web Audio API.
// Music.play("lobby" | "question" | "final"), Music.stop(), Music.sfx(name), Music.toggle()
const Music = (() => {
  const MUTE_KEY = "winterLive.muted";
  let ctx = null, master = null, echo = null, noiseBuf = null;
  let muted = localStorage.getItem(MUTE_KEY) === "1";
  let wanted = null, current = null, loop = null, step = 0, nextTime = 0, unlockedAt = 0;
  const listeners = [];
  const mtof = m => 440 * Math.pow(2, (m - 69) / 12);

  function init() {
    if (ctx) return;
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4;
    master = ctx.createGain(); master.gain.value = muted ? 0 : 1.1;
    master.connect(comp); comp.connect(ctx.destination);
    // a soft echo for bells, so they ring like a cold, open space
    echo = ctx.createDelay(1); echo.delayTime.value = 0.31;
    const fb = ctx.createGain(); fb.gain.value = 0.32;
    const wet = ctx.createGain(); wet.gain.value = 0.35;
    const damp = ctx.createBiquadFilter(); damp.type = "lowpass"; damp.frequency.value = 3200;
    echo.connect(damp); damp.connect(fb); fb.connect(echo); damp.connect(wet); wet.connect(master);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const ready = () => ctx && ctx.state === "running";
  function unlock() {
    init();
    const go = () => { if (!unlockedAt) unlockedAt = Date.now(); if (wanted && current !== wanted && !muted) startLoop(wanted); notify(); };
    if (ctx.state === "suspended") ctx.resume().then(go); else go();
  }
  addEventListener("pointerdown", unlock, true);
  addEventListener("keydown", unlock, true);

  // ---------- instruments ----------
  function tone(f, t, dur, o = {}) {
    const osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = o.type || "sine";
    osc.frequency.setValueAtTime(f, t);
    if (o.slideTo) osc.frequency.exponentialRampToValueAtTime(o.slideTo, t + dur);
    const peak = o.gain ?? 0.2, att = o.attack ?? 0.005;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + att);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = osc;
    if (o.filter) { const f2 = ctx.createBiquadFilter(); f2.type = "lowpass"; f2.frequency.value = o.filter; f2.Q.value = o.q ?? 0.7; osc.connect(f2); node = f2; }
    node.connect(g); g.connect(master);
    if (o.echo) { const s = ctx.createGain(); s.gain.value = o.echo; g.connect(s); s.connect(echo); }
    osc.start(t); osc.stop(t + dur + 0.05);
  }
  function noise(t, dur, o = {}) {
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = noiseBuf;
    f.type = o.type || "highpass"; f.frequency.value = o.freq || 7000; f.Q.value = o.q ?? 0.7;
    if (o.sweepTo) f.frequency.exponentialRampToValueAtTime(o.sweepTo, t + dur);
    const peak = o.gain ?? 0.08, att = o.attack ?? 0.002;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + att);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(master);
    src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.05);
  }
  const bell = (m, t, g = 0.1) => {
    const f = mtof(m);
    tone(f, t, 1.6, { gain: g, echo: 0.5 });
    tone(f * 2.756, t, 0.6, { gain: g * 0.22, echo: 0.3 });
    tone(f * 5.4, t, 0.18, { gain: g * 0.07 });
  };
  const pluck = (m, t, g = 0.05, len = 0.18) => tone(mtof(m), t, len, { type: "square", gain: g, filter: 2200 });
  const bass = (m, t, len, g = 0.2, type = "triangle", cut = 700) => tone(mtof(m), t, len, { type, gain: g, filter: cut, attack: 0.01 });
  const kick = (t, g = 0.55) => tone(150, t, 0.32, { gain: g, slideTo: 42 });
  const snare = (t, g = 0.13) => { noise(t, 0.16, { gain: g, type: "bandpass", freq: 1900, q: 0.6 }); tone(185, t, 0.09, { type: "triangle", gain: g * 0.6 }); };
  const hat = (t, g = 0.035) => noise(t, 0.04, { gain: g, freq: 8500 });
  const sleigh = (t, g = 0.025) => { for (let k = 0; k < 3; k++) noise(t + k * 0.028, 0.06, { gain: g, type: "bandpass", freq: 9500, q: 3 }); };
  const pad = (notes, t, len, g = 0.03) => notes.forEach(n => tone(mtof(n), t, len, { type: "sawtooth", gain: g, attack: 0.25, filter: 1200 }));

  // ---------- tracks (16th-note step sequencers) ----------
  const TRACKS = {
    // calm, glittery waiting music: Cmaj7 – Am7 – Fmaj7 – G6
    lobby: {
      bpm: 92,
      play(s, t, d) {
        const chords = [[60, 64, 67, 71], [57, 60, 64, 67], [53, 57, 60, 64], [55, 59, 62, 64]];
        const bar = Math.floor(s / 16) % 4, i = s % 16, ch = chords[bar];
        const arp = [0, 2, 1, 3, 2, 1, 3, 2];
        if (i % 2 === 0) bell(ch[arp[i / 2]] + 12, t, i === 0 ? 0.085 : 0.06);
        if (i === 0) { bass(ch[0] - 24, t, d * 7); pad(ch, t, d * 15, 0.018); kick(t, 0.25); }
        if (i === 8) bass(ch[0] - 24, t, d * 7);
        if (i % 4 === 2) sleigh(t);
        if (i === 14 && bar % 2 === 1) bell(ch[3] + 24, t, 0.04);
      },
    },
    // driving countdown music in A minor: Am – F – C – G
    question: {
      bpm: 136,
      play(s, t, d) {
        const chords = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]];
        const bar = Math.floor(s / 16) % 4, i = s % 16, ch = chords[bar];
        if (i % 2 === 0) bass(ch[0] - 12 - (ch[0] > 55 ? 12 : 0), t, d * 1.6, 0.12, "sawtooth", 520);
        const up = [0, 1, 2, 1];
        pluck(ch[up[i % 4]] + 12 + (i >= 8 ? 12 : 0), t, i % 4 === 0 ? 0.045 : 0.03, d * 0.9);
        if (i % 4 === 0) kick(t, 0.5);
        if (i === 4 || i === 12) snare(t);
        hat(t, i % 2 ? 0.02 : 0.04);
        if (i === 0 && bar === 0) bell(ch[2] + 24, t, 0.05);
      },
    },
    // bright celebration for the podium: C – G – Am – F
    final: {
      bpm: 112,
      play(s, t, d) {
        const chords = [[60, 64, 67], [55, 59, 62], [57, 60, 64], [53, 57, 60]];
        const bar = Math.floor(s / 16) % 4, i = s % 16, ch = chords[bar];
        const mel = [2, null, 1, 2, null, 0, 1, null];
        if (i % 2 === 0 && mel[i / 2] !== null) bell(ch[mel[i / 2]] + 12, t, 0.075);
        if (i % 4 === 0) { kick(t, 0.4); bass(ch[0] - 24, t, d * 3.5, 0.18); }
        if (i === 4 || i === 12) snare(t, 0.1);
        if (i % 2 === 1) hat(t, 0.03);
        if (i === 0) pad(ch.map(n => n + 12), t, d * 15, 0.016);
        if (i % 4 === 2) sleigh(t, 0.02);
      },
    },
  };

  function startLoop(name) {
    stopLoop();
    current = name; step = 0; nextTime = ctx.currentTime + 0.06;
    const tr = TRACKS[name];
    loop = setInterval(() => {
      const d = 60 / tr.bpm / 4;
      while (nextTime < ctx.currentTime + 0.2) { tr.play(step, nextTime, d); step++; nextTime += d; }
    }, 25);
  }
  function stopLoop() { clearInterval(loop); loop = null; current = null; }

  // ---------- sound effects ----------
  const SFX = {
    join(t) { bell(84, t, 0.07); bell(91, t + 0.07, 0.05); },
    tick(t) { tone(1500, t, 0.05, { type: "square", gain: 0.05, filter: 3000 }); noise(t, 0.03, { gain: 0.05, freq: 4000 }); },
    whoosh(t) { noise(t, 0.9, { gain: 0.3, type: "bandpass", freq: 400, sweepTo: 6000, attack: 0.5, q: 1.2 }); bell(72, t + 0.55, 0.05); },
    gong(t) {
      [98, 147, 196.5, 262].forEach((f, k) => tone(f, t, 2.6, { gain: [0.3, 0.14, 0.08, 0.05][k], type: k ? "sine" : "triangle", echo: 0.2 }));
      noise(t, 0.6, { gain: 0.1, type: "lowpass", freq: 900 });
    },
    ding(t) { [72, 76, 79, 84].forEach((m, k) => bell(m, t + k * 0.06, 0.09)); },
    drumroll(t) {
      for (let k = 0; k < 34; k++) snare(t + k * 0.075, 0.03 + k * 0.0035);
      kick(t + 34 * 0.075, 0.6); noise(t + 34 * 0.075, 1.4, { gain: 0.08, freq: 5000 });
    },
    fanfare(t) {
      [60, 64, 67, 72].forEach((m, k) => { bell(m + 12, t + k * 0.11, 0.09); tone(mtof(m), t + k * 0.11, 0.25, { type: "sawtooth", gain: 0.05, filter: 2500 }); });
      [60, 64, 67, 72, 76].forEach(m => tone(mtof(m), t + 0.5, 1.6, { type: "sawtooth", gain: 0.04, filter: 3000, attack: 0.02 }));
      kick(t + 0.5, 0.5); noise(t + 0.5, 1.6, { gain: 0.07, freq: 6000 });
    },
  };

  function notify() { for (const f of listeners) f(); }
  return {
    play(name) { wanted = name; if (ready() && !muted && current !== name) startLoop(name); },
    stop() { wanted = null; if (ctx) stopLoop(); },
    sfx(name) { if (ready() && !muted && SFX[name]) SFX[name](ctx.currentTime + 0.01); },
    toggle() {
      init(); muted = !muted;
      localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
      master.gain.setTargetAtTime(muted ? 0 : 1.1, ctx.currentTime, 0.05);
      if (muted) stopLoop(); else unlock();
      notify();
    },
    get muted() { return muted; },
    get unlocked() { return ready(); },
    get justUnlocked() { return Date.now() - unlockedAt < 800; },
    onChange(f) { listeners.push(f); },
  };
})();
