/* Engine: one clock drives every animation, so pause and speed apply to
   everything at once. Each section runs in a Job that can be finished early. */
(() => {
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const stage = $('#stage'), canvas = $('#dust'), g2 = canvas.getContext('2d');
  const root = document.documentElement;
  /* Slows how tools and plates move around. Work (drilling, writing, hitting,
     welding, rolling) is timed separately and ignores it. 1 = original pace. */
  const GLIDE = 1.35;

  /* ---------- clock ---------- */
  const clock = { speed: 1, paused: false };
  const tweens = new Set(); let dust = [], last = 0, running = false, dirty = false;
  const ease = {
    lin: p => p, out: p => 1 - (1 - p) ** 3, in: p => p ** 3,
    io: p => p < .5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2,
    back: p => 1 + 2.2 * (p - 1) ** 3 + 1.2 * (p - 1) ** 2,
  };
  function frame(t) {
    if (clock.paused) { running = false; return; }
    const dt = Math.min(50, t - last) * clock.speed; last = t;
    for (const w of [...tweens]) {
      if (w.job.dead) { tweens.delete(w); continue; }
      w.t += dt; const p = w.d ? Math.min(1, w.t / w.d) : 1;
      w.fn(w.e(p), p);
      if (p === 1) { tweens.delete(w); w.ok(); }
    }
    drawDust(dt / 1000);
    if (tweens.size || dust.length || dirty) requestAnimationFrame(frame); else running = false;
  }
  const kick = () => { if (!running) { running = true; last = performance.now(); requestAnimationFrame(frame); } };

  /* ---------- sparks and dust ---------- */
  const DUST = ['#1d1d1f', '#86868b', '#0071e3'];
  let cw = 0, ch = 0;
  function size() { const r = Math.min(2, devicePixelRatio || 1); cw = innerWidth; ch = innerHeight; canvas.width = cw * r; canvas.height = ch * r; g2.setTransform(r, 0, 0, r, 0, 0); }
  function burst(x, y, n, o = {}) {
    for (let i = 0; i < n; i++) {
      const a = (o.dir ?? -Math.PI / 2) + (Math.random() - .5) * (o.spread ?? 2.4), v = (o.v ?? 220) * (.4 + Math.random());
      dust.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, k: 1 / ((o.life ?? .6) * (.6 + Math.random() * .8)), c: o.colors[Math.random() * o.colors.length | 0], s: (o.size ?? 3) * (.6 + Math.random() * .8), spark: o.spark });
    }
    if (dust.length > 500) dust.splice(0, dust.length - 500);
    kick();
  }
  function drawDust(dt) {
    if (!dust.length && !dirty) return;
    g2.clearRect(0, 0, cw, ch); dirty = dust.length > 0;
    const sy = scrollY;
    dust = dust.filter(p => (p.life -= dt * p.k) > 0);
    for (const p of dust) {
      p.vy += 900 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
      g2.globalAlpha = Math.min(1, p.life * 2);
      if (p.spark) { g2.strokeStyle = p.c; g2.lineWidth = p.s * .7; g2.beginPath(); g2.moveTo(p.x, p.y - sy); g2.lineTo(p.x - p.vx * .025, p.y - sy - p.vy * .025); g2.stroke(); }
      else { g2.fillStyle = p.c; g2.fillRect(p.x, p.y - sy, p.s, p.s); }
    }
    g2.globalAlpha = 1;
  }

  /* ---------- sound, off until asked for ---------- */
  let ac, noise, soundOn = false;
  const sound = {
    get on() { return soundOn; },
    toggle() {
      soundOn = !soundOn;
      if (soundOn && !ac) {
        ac = new (window.AudioContext || window.webkitAudioContext)();
        noise = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
        const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
      if (soundOn) ac.resume();
      return soundOn;
    },
    tone(type, f0, f1, dur, vol) {
      if (!soundOn || clock.paused) return; const t = ac.currentTime, o = ac.createOscillator(), v = ac.createGain();
      dur /= clock.speed; o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
      v.gain.setValueAtTime(vol, t); v.gain.exponentialRampToValueAtTime(.0001, t + dur); o.connect(v).connect(ac.destination); o.start(t); o.stop(t + dur);
    },
    hiss(freq, dur, vol) {
      if (!soundOn || clock.paused) return; const t = ac.currentTime, s = ac.createBufferSource(), f = ac.createBiquadFilter(), v = ac.createGain();
      dur /= clock.speed; s.buffer = noise; s.loop = true; f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = .8;
      v.gain.setValueAtTime(vol, t); v.gain.exponentialRampToValueAtTime(.0001, t + dur); s.connect(f).connect(v).connect(ac.destination); s.start(t); s.stop(t + dur);
    },
    drill(d) { this.tone('sawtooth', 90, 210, d, .05); this.hiss(2400, d, .035); },
    thud() { this.tone('sine', 190, 50, .14, .35); this.hiss(900, .05, .12); },
    tick() { this.hiss(3800, .025, .05); },
    weld(d) { this.hiss(5200, d, .06); },
    roll(d) { this.hiss(500, d, .09); },
  };

  /* ---------- live roster and history ---------- */
  const logEl = $('#log');
  function report(who, text) {
    const kind = { hook: 'crane', level: 'drill', broom: 'hammer' }[who] || who, li = $(`#roster li[data-kind=${kind}]`);
    if (li) { li.classList.add('busy'); $('span', li).textContent = text; }
    note(TOOLS[who] ? TOOLS[who].name : who, text);
  }
  function rest(who) {
    const kind = { hook: 'crane', level: 'drill', broom: 'hammer' }[who] || who, li = $(`#roster li[data-kind=${kind}]`);
    if (li) { li.classList.remove('busy'); $('span', li).textContent = 'Waiting for the next job'; }
  }
  function note(name, text) {
    if ([...logEl.children].slice(0, 5).some(l => l.children[1].textContent === name && l.children[2].textContent === text)) return;
    const li = document.createElement('li'), t = document.createElement('time'), b = document.createElement('b'), s = document.createElement('span');
    t.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    b.textContent = name; s.textContent = text; li.append(t, b, s); logEl.prepend(li);
    while (logEl.children.length > 80) logEl.lastChild.remove();
  }

  /* ---------- geometry ---------- */
  const box = el => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top + scrollY, w: r.width, h: r.height, r: r.right, b: r.bottom + scrollY, cx: r.left + r.width / 2, cy: r.top + scrollY + r.height / 2 }; };

  /* ---------- one tool in the air ---------- */
  class Worker {
    constructor(job, kind, o = {}) {
      const T = TOOLS[kind]; this.job = job; this.kind = kind; this.el = document.createElement('div'); this.el.className = 'worker' + (o.dark ? ' dark-tag' : '');
      this.el.innerHTML = `<div class="tool">${T.svg}</div><span class="tag">${T.name}</span>`;
      this.tool = this.el.firstChild; this.tag = this.el.lastChild; this.scale = parseFloat(getComputedStyle(root).getPropertyValue('--tool')) || 1;
      this.rot = o.rot || 0; this.flip = false; this.label(T.tag);
      const side = o.from ?? (Math.random() < .5 ? -1 : 1);
      this.x = side < 0 ? -160 : innerWidth + 160; this.y = scrollY + innerHeight * (.25 + Math.random() * .5);
      stage.append(this.el); job.trash.push(this.el); this.draw();
    }
    label([x, y]) { this.tag.style.left = x * this.scale * (this.flip ? -1 : 1) + 'px'; this.tag.style.top = y * this.scale + 'px'; this.tag.style.transform = this.flip ? 'translateX(-100%)' : ''; }
    face(left) { this.flip = left; this.label(TOOLS[this.kind].tag); this.draw(); }
    draw() {
      this.el.style.transform = `translate3d(${this.x}px,${this.y}px,0)`;
      this.tool.style.transform = `scale(${this.flip ? -this.scale : this.scale},${this.scale}) rotate(${this.rot}deg)`;
    }
    at(x, y, rot) { this.x = x; this.y = y; if (rot != null) this.rot = rot; this.draw(); }
    go(x, y, d, rot = this.rot) {
      const x0 = this.x, y0 = this.y, r0 = this.rot, dist = Math.hypot(x - x0, y - y0), lift = Math.min(60, dist * .12);
      d ??= Math.min(720, 200 + dist * .6);
      return this.job.tw(d * GLIDE, (e, p) => this.at(x0 + (x - x0) * e, y0 + (y - y0) * e - Math.sin(p * Math.PI) * lift, r0 + (rot - r0) * e), ease.io);
    }
    async leave() { rest(this.kind); await this.go(this.x < innerWidth / 2 ? -220 : innerWidth + 220, this.y - 120, 520); this.el.remove(); }
  }

  /* ---------- a job: one section's build ---------- */
  const jobs = new Set();
  class Job {
    constructor(scope) { this.scope = scope; this.dead = false; this.trash = []; this.undo = []; jobs.add(this); }
    tw(d, fn, e = ease.out) { return new Promise(ok => { if (this.dead) return; tweens.add({ job: this, t: 0, d, fn, e, ok }); kick(); }); }
    wait(d) { return this.tw(d, () => { }); }
    worker(kind, o) { return new Worker(this, kind, o); }
    add(cls, css, text) { const e = document.createElement('div'); e.className = cls; Object.assign(e.style, css); if (text) e.textContent = text; stage.append(e); this.trash.push(e); return e; }
    wip(el) { el.classList.add('wip'); }
    done(el) { el.classList.remove('wip'); el.classList.add('built'); for (const k of ['transform', 'transformOrigin', 'clipPath', 'opacity']) el.style[k] = ''; }
    finish() {
      if (this.dead) return; this.dead = true; jobs.delete(this);
      this.undo.forEach(f => f()); this.trash.forEach(e => e.remove());
      if (this.scope) $$('[data-b]', this.scope).forEach(e => this.done(e));
      $$('.busy', $('#roster')).forEach(li => rest(li.dataset.kind));
      this.after?.();
    }

    /* Writer: the pencil follows the text as it appears */
    async write(el, w, o = {}) {
      const html = el.innerHTML; let open = true;
      const restore = () => { if (open) { open = false; el.innerHTML = html; } };
      this.undo.push(restore);
      const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), nodes = []; while (tw.nextNode()) nodes.push(tw.currentNode);
      const bits = [];
      for (const n of nodes) {
        const f = document.createDocumentFragment();
        for (const part of (o.words ? n.data.split(/(\s+)/) : [...n.data])) { const s = document.createElement('span'); s.textContent = part; s.style.opacity = 0; f.append(s); bits.push(s); }
        n.replaceWith(f);
      }
      const pos = bits.map(b => { const r = b.getBoundingClientRect(); return [r.right, r.bottom + scrollY - r.height * .2, r.left]; });
      this.wip(el); report('pencil', o.say || 'Writing a heading');
      await w.go(pos[0][2], pos[0][1]);
      let shown = 0;
      await this.tw(o.d || Math.min(1500, 300 + bits.length * (o.words ? 26 : 17)), (_, p) => {
        const n = Math.min(bits.length, Math.floor(p * bits.length) + 1);
        while (shown < n) { bits[shown++].style.opacity = 1; if (shown % 3 === 0) sound.tick(); }
        const q = pos[n - 1]; w.at(w.x + (q[0] - w.x) * .55, w.y + (q[1] - w.y) * .55, Math.sin(p * 70) * 5);
      }, ease.lin);
      restore(); this.done(el);
    }

    /* Surveyor: runs the tape along the top edge and chalks the outline */
    async measure(el, w, o = {}) {
      const b = box(el); report('tape', o.say || 'Measuring the space');
      await w.go(b.x, b.y - 4);
      const t = this.add('tapeline', { left: b.x + 'px', top: b.y - 15 + 'px', width: 0 });
      const m = this.add('mark', { left: b.x + 'px', top: b.y + 'px', width: b.w + 'px', height: b.h + 'px', clipPath: 'inset(0 100% 0 0)' });
      await this.tw(o.d || 520, e => {
        t.style.width = b.w * e + 'px'; m.style.clipPath = `inset(-3px ${100 - 100 * e}% -3px -3px)`; w.at(b.x + b.w * e, b.y - 4);
        w.tag.textContent = Math.round(b.w * e) + ' px';
      }, ease.io);
      if (o.keep !== true) await this.wait(120);
      this.tw(180, e => { t.style.left = b.x + b.w * e + 'px'; t.style.width = b.w * (1 - e) + 'px'; }, ease.in).then(() => t.remove());
      w.tag.textContent = TOOLS.tape.name;
      return m;
    }

    /* Rigger: lowers a plate on a hook, lets go, and it drops crooked on one screw */
    async crane(el, o = {}) {
      const b = box(el), top = scrollY - 80, tilt = o.tilt ?? 7; report('hook', o.say || 'Lowering a plate into place');
      const hook = this.worker('hook'), rope = this.add('rope', { left: 0, top: top + 'px', height: '10px' });
      const l1 = this.add('rope', {}), l2 = this.add('rope', {}); const up = 58;
      el.style.transformOrigin = `50% -${up}px`; this.wip(el);
      const dist = b.b - top + up;
      const place = (dy, a, lines = 1) => {
        const px = b.cx, py = b.y - up + dy; el.style.transform = `translateY(${dy}px) rotate(${a}deg)`;
        hook.at(px, py - 4); rope.style.transform = `translate(${px}px,0)`; rope.style.height = Math.max(0, py - 44 - top) + 'px';
        const ra = a * Math.PI / 180;
        [[l1, -b.w * .32], [l2, b.w * .32]].forEach(([l, dx]) => {
          const tx = dx * Math.cos(ra) - up * Math.sin(ra), ty = dx * Math.sin(ra) + up * Math.cos(ra);
          Object.assign(l.style, { left: px + 'px', top: py + 'px', height: Math.hypot(tx, ty) + 'px', opacity: lines, transform: `rotate(${Math.atan2(-tx, ty)}rad)` });
        });
      };
      await this.tw((o.d || 1150) * GLIDE, (e, p) => place(-dist * (1 - e), Math.sin(p * 9) * 5 * (1 - p)), ease.out);
      $('.s-tl', el)?.classList.add('in'); sound.thud(); o.mark?.remove();
      el.style.transform = ''; el.style.transformOrigin = '15px 15px';
      l1.remove(); l2.remove(); rest('hook');
      const y0 = hook.y; this.tw(600 * GLIDE, e => { const y = y0 - (y0 - top + 60) * e; hook.at(b.cx, y); rope.style.height = Math.max(0, y - 44 - top) + 'px'; }, ease.in).then(() => { hook.el.remove(); rope.remove(); });
      if (tilt) await this.swing(el, 0, tilt);
      el._tilt = tilt;
    }
    /* slips on its one screw and wobbles to rest at the given angle */
    swing(el, a, b) { el.style.transformOrigin = '15px 15px'; return this.tw(800 * GLIDE, (_, p) => { el.style.transform = `rotate(${b + (a - b) * Math.cos(p * 13) * Math.exp(-4.5 * p) * (1 - p)}deg)`; }, ease.lin); }

    /* Fitter: spirit level shows the error, drill drives the screws, plate comes true */
    async fix(el, drill, o = {}) {
      const tilt = el._tilt || 0; const keep = el.style.transform; el.style.transform = ''; const b = box(el); el.style.transform = keep;
      const P = { x: b.x + 15, y: b.y + 15 }, len = b.w - 30; let ang = tilt, lv, stopLv = false;
      const onPlate = (dx, dy, a) => { const r = a * Math.PI / 180; return [P.x + dx * Math.cos(r) - dy * Math.sin(r), P.y + dx * Math.sin(r) + dy * Math.cos(r)]; };
      report('drill', o.say || 'Straightening a crooked plate');
      const rd = () => Math.abs(ang) < .15 ? 'Level' : Math.abs(ang).toFixed(1) + '° off';
      const setLv = () => { const [x, y] = onPlate(len * .42, -15, ang); lv.at(x, y, ang); lv.tag.textContent = rd(); $('.bubble', lv.el).setAttribute('cx', Math.max(-15, Math.min(15, -ang * 2.4))); };
      const arrive = [];
      if (o.level !== false) {
        lv = this.worker('level', { from: -1 }); const [x, y] = onPlate(len * .42, -15, ang);
        arrive.push(lv.go(x, y, 520, ang).then(() => { if (!stopLv) setLv(); }));
      }
      drill.face(true); const R = -62, [tx, ty] = onPlate(len, 0, ang);
      arrive.push(drill.go(tx - 8, ty - 14, undefined, R)); await Promise.all(arrive);
      if (lv) await this.wait(260);
      const s = $('.s-tr', el); s.classList.add('in');
      const dur = o.d || 900; sound.drill(dur / 1000);
      let n = 0;
      await this.tw(dur, (e, p) => {
        ang = tilt * (1 - e); const j = (1 - p) * 1.1, [x, y] = onPlate(len, 0, ang);
        el.style.transform = `rotate(${ang + (Math.random() - .5) * .5 * (1 - p)}deg)`;
        s.style.transform = `rotate(${p * 1440}deg)`;
        drill.at(x + (Math.random() - .5) * j * 2, y + (Math.random() - .5) * j * 2, R + (Math.random() - .5) * j);
        $('.bit', drill.el).style.transform = `scaleY(${Math.cos(p * 160)})`;
        if (lv) setLv();
        if (n++ % 3 === 0) burst(x, y, 2, { colors: DUST, v: 170, size: 3.5, life: .7 });
      }, ease.io);
      s.style.transform = ''; el.style.transform = ''; el._tilt = 0;
      if (lv) { lv.tag.textContent = 'Level'; stopLv = true; this.wait(350).then(() => lv.leave()); }
      for (const [c, x, y, left] of [['.s-br', b.r - 15, b.b - 15, false], ['.s-bl', b.x + 15, b.b - 15, true]]) {
        const q = $(c, el);
        if (left) { const x0 = drill.x, y0 = drill.y; drill.face(false); await this.tw(170, e => drill.at(x0 + (x + 70 - x0) * e, y0 - 26 * e, R)); }
        await drill.go(x, y, left ? 130 : 240, R); q.classList.add('in'); sound.drill(.2);
        await this.tw(210, (_, p) => { q.style.transform = `rotate(${p * 720}deg)`; drill.at(x + Math.random() * 1.5, y + Math.random() * 1.5); $('.bit', drill.el).style.transform = `scaleY(${Math.cos(p * 60)})`; }, ease.lin);
        q.style.transform = ''; burst(x, y, 5, { colors: DUST, v: 140 });
      }
      this.done(el);
    }

    /* Nobody needs to do this one: the text just appears */
    show(el) { el.style.opacity = 0; this.wip(el); return this.tw(400, e => { el.style.opacity = e; }).then(() => this.done(el)); }

    /* one hammer blow at a point */
    async hit(w, x, y, onHit, o = {}) {
      const B = o.base || 0; w.face(!!o.left); await w.go(x, y - 26, o.travel, B + 24);
      const y0 = w.y; await this.tw(120, e => w.at(x, y0 - 14 * e, B + 24 + 16 * e));
      const y1 = w.y; await this.tw(75, e => w.at(x, y1 + (y - y1) * e, B + 40 * (1 - e)), ease.in);
      sound.thud(); burst(x, y, 6, { colors: DUST, v: 190, size: 3 }); onHit?.();
    }

    /* Joiner: pieces sit proud of the page until they're knocked flat */
    async knock(els, w, o = {}) {
      report('hammer', o.say || 'Knocking parts flush');
      for (const [i, el] of els.entries()) {
        const b = box(el); if (!b.w) { this.done(el); continue; } const a = (i % 2 ? -1 : 1) * 5; this.wip(el); el.style.transform = `translateY(-9px) rotate(${a}deg)`;
        await this.hit(w, b.cx, b.y + 4, () => this.tw(160, e => { el.style.transform = `translateY(${-9 * (1 - e)}px) rotate(${a * (1 - e)}deg)`; }, ease.back).then(() => this.done(el)), { travel: o.travel || 170, base: o.base });
      }
    }
    /* Joiner's version of straightening: three blows to the low corner */
    async beat(el, w, o = {}) {
      report('hammer', o.say || 'Hitting a crooked plate until it’s straight');
      const b0 = el.style.transform; el.style.transform = ''; const b = box(el); el.style.transform = b0; let a = el._tilt;
      for (const next of [a * .55, a * .2, 0]) {
        const from = a, r = a * Math.PI / 180, len = b.w - 60;
        await this.hit(w, b.x + 15 + len * Math.cos(r) + 12 * Math.sin(r), b.y + 15 + len * Math.sin(r) - 15, () => { }, { travel: 240 });
        await this.tw(190, e => { el.style.transform = `rotate(${from + (next - from) * e}deg)`; }, ease.back); a = next;
      }
      el._tilt = 0; for (const s of $$('.screw', el)) { s.classList.add('in'); } this.done(el);
    }

    /* Painter: rolls one element on from left to right */
    async roll(el, w, o = {}) {
      const b = box(el); report('roller', o.say || 'Rolling paint on a button'); const s = b.h / 88 / w.scale * 1.2;
      $('.sleeve', w.el).style.fill = getComputedStyle(el).borderTopColor; this.wip(el); el.style.clipPath = 'inset(0 100% 0 0)';
      const k = w.scale; w.scale = Math.min(k, k * s * 1.1); await w.go(b.x, b.cy, undefined, -90); sound.roll(.4);
      await this.tw(o.d || 420, e => { el.style.clipPath = `inset(0 ${100 - 100 * e}% 0 0)`; w.at(b.x + b.w * e, b.cy); }, ease.io);
      w.scale = k; this.done(el);
    }
  }

  size(); addEventListener('resize', size);
  window.Crew = { GLIDE, $, $$, clock, kick, ease, Job, jobs, box, burst, DUST, sound, report, rest, note, root };
})();
