/* What gets built, in which order, and everything the visitor can control. */
(() => {
  const { GLIDE, $, $$, clock, kick, ease, Job, jobs, box, burst, DUST, sound, report, rest, note, root } = Crew;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- fit and furnish ---------- */
  $$('.plate').forEach(p => ['tl', 'tr', 'bl', 'br'].forEach(c => { const s = document.createElement('span'); s.className = 'screw s-' + c; s.setAttribute('aria-hidden', 'true'); p.append(s); }));
  $$('.plugs li').forEach(li => li.insertAdjacentHTML('beforeend', PLUG));

  const word = $('.word'), wrap = $('.wordwrap');
  function fitWord() { word.style.fontSize = '100px'; const w = word.getBoundingClientRect().width; word.style.fontSize = Math.floor(100 * wrap.clientWidth / w * 10) / 10 + 'px'; wrap.style.minHeight = word.offsetHeight + 'px'; }

  /* Pipes are drawn from wherever the nodes actually are, so they survive any layout */
  const flow = $('#flow'), pipes = $('#pipes');
  function drawPipes() {
    const f = flow.getBoundingClientRect(), n = i => { const r = $('.n' + i).getBoundingClientRect(); return { l: r.left - f.left, r: r.right - f.left, t: r.top - f.top, b: r.bottom - f.top, x: r.left - f.left + r.width / 2, y: r.top - f.top + r.height / 2 }; };
    const wide = innerWidth > 1000, across = (a, b) => { a = n(a); b = n(b); const m = (a.r + b.l) / 2; return Math.abs(a.y - b.y) < 2 ? `M${a.r} ${a.y}H${b.l}` : `M${a.r} ${a.y}H${m}V${b.y}H${b.l}`; };
    const down = (a, b) => { a = n(a); b = n(b); const x = Math.max(b.l + 30, Math.min(b.r - 30, a.x)), x2 = a.r - a.l < b.r - b.l ? a.x : b.x; return `M${x2} ${a.b}V${b.t}`; };
    const list = wide ? [across(0, 1), across(1, 2), across(1, 3), across(2, 4), across(3, 4), across(4, 5), down(1, 6), down(2, 3), down(3, 6), down(4, 6)]
      : [down(0, 1), down(1, 2), down(1, 3), down(2, 4), down(3, 4), down(4, 5), down(5, 6)];
    pipes.innerHTML = list.map(d => `<g><path class="pipe" d="${d}"/><path class="core" d="${d}"/><path class="flowing" d="${d}"/></g>`).join('');
  }

  /* ---------- paint ---------- */
  /* name, colour, and which text colours stay readable on it (see data-tone in styles.css) */
  const PRIMER = '#f5f5f7', PAINTS = [['Gloss white', '#ffffff', 'light'], ['Pale grey', '#e3e3e8', 'tint'], ['Pale blue', '#d3e6fb', 'tint'], ['Satin black', '#1d1d1f', 'dark']];
  const coat = $('#coat'), ask = $('#ask'); let asked = false, painting = null;
  $$('.swatches').forEach(g => PAINTS.forEach(([name, hex, tone]) => {
    const b = document.createElement('button'); b.type = 'button'; b.style.setProperty('--s', hex); b.dataset.paint = name; b.setAttribute('aria-pressed', 'false');
    const i = document.createElement('i'); b.append(i, name); b.onclick = () => approve(name, hex, tone); g.append(b);
  }));
  function setGround(hex, tone) { root.style.setProperty('--ground', hex); root.dataset.tone = tone; $('meta[name=theme-color]').content = hex; coat.innerHTML = ''; $$('[data-tone],.halfway', $('#main')).forEach(e => { e.removeAttribute('data-tone'); e.classList.remove('halfway'); }); }
  /* While the paint goes on, anything lying straight on the page switches text colour as the roller
     passes it. Wide lines of text switch one strip at a time, so they stay readable throughout. */
  const bare = tone => $$('[data-b]:not(.plate,.dark *),footer').map(el => {
    const r = el.getBoundingClientRect(), o = { el, l: r.left, r: r.right, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    if (el.matches('.built:is(.word,h1,.lede,.h,.h3,.sub)')) { o.dry = getComputedStyle(el).color; el.dataset.tone = tone; o.wet = getComputedStyle(el).color; el.removeAttribute('data-tone'); }
    return o;
  }).filter(o => o.y > -200 && o.y < innerHeight + 200);
  function recolour(o, tone, edge) {
    if (o.wet && edge < o.r) {
      o.el.classList.add('halfway');
      for (const [k, v] of [['--wet-text', o.wet], ['--dry-text', o.dry], ['--edge-x', edge - o.l + 'px']]) o.el.style.setProperty(k, v);
    } else if (o.wet || o.x < edge) { o.el.classList.remove('halfway'); o.el.dataset.tone = tone; }
  }
  async function approve(name, hex, tone) {
    asked = true; ask.hidden = true; $('#asked').textContent = ''; note('You', `Approved ${name.toLowerCase()} for the whole page`);
    $$('[data-paint]').forEach(b => b.setAttribute('aria-pressed', b.dataset.paint === name));
    $('#signText').textContent = `You approved ${name.toLowerCase()}. Choose another colour and the Painter will redo the page.`;
    if (painting) painting.finish();
    if (calm) return setGround(hex, tone);
    setPaused(false);
    const j = painting = new Job(null); j.after = () => { setGround(hex, tone); painting = null; };
    const n = innerWidth < 620 ? 3 : 5, sw = innerWidth / n, H = innerHeight; coat.style.setProperty('--wet', hex);
    coat.innerHTML = '<i></i>'.repeat(n); const strips = [...coat.children];
    const w = j.worker('roller', { from: -1 }); w.el.style.position = 'fixed'; $('.sleeve', w.el).style.fill = hex;
    w.scale = sw / 88; w.tag.style.left = '0'; w.tag.style.top = 70 * w.scale + 'px'; w.tag.style.transform = 'translateX(-50%)';
    report('roller', `Rolling ${name.toLowerCase()} over the page`);
    w.y = -40; w.x = sw / 2; w.draw(); const loose = bare(tone);
    for (const [i, s] of strips.entries()) {
      const downward = i % 2 === 0, x = sw * (i + .5); s.style.transformOrigin = downward ? 'top' : 'bottom'; sound.roll(.5);
      await j.tw(i ? 130 : 0, e => w.at(x - sw * (1 - e), w.y));
      await j.tw(520, e => {
        s.style.transform = `scaleY(${e})`; w.at(x, downward ? -30 + (H + 60) * e : H + 30 - (H + 60) * e);
        for (const o of loose) if (!o.el.dataset.tone && o.l < sw * (i + 1) && (downward ? o.y <= H * e : o.y >= H * (1 - e))) recolour(o, tone, sw * (i + 1));
      }, ease.io);
    }
    rest('roller'); const y = w.y; setGround(hex, tone); await j.tw(400, e => w.at(innerWidth - sw / 2 + (sw + 400) * e, y - 60 * e), ease.in); j.finish();
  }
  function askNow() { if (!asked) { asked = true; ask.hidden = false; $('#asked').textContent = 'The Painter needs your approval. Press Tab from the top of the page to choose a colour.'; report('roller', 'Waiting for your approval'); } }
  $('#later').onclick = () => { ask.hidden = true; $('#asked').textContent = ''; note('You', 'Put off choosing a colour'); document.activeElement?.blur(); };

  /* ---------- scenes ---------- */
  const scenes = {
    async hero(j, s) {
      const wr = j.worker('pencil'), ham = j.worker('hammer', { from: 1 }), tape = j.worker('tape', { from: 1 }), dr = j.worker('drill', { from: 1 }), pt = j.worker('roller', { from: -1 });
      const board = $('#board');

      const winch = (async () => {
        const full = parseFloat(getComputedStyle(word).getPropertyValue('--wdth')), b = box(wrap);
        j.undo.push(() => word.style.removeProperty('--wdth')); word.style.setProperty('--wdth', 50); j.wip(word); report('hook', 'Pulling the name out to full width');
        word.style.clipPath = 'inset(100% 0 0 0)'; await j.tw(380, e => { word.style.clipPath = `inset(${100 - 100 * e}% 0 -10% 0)`; }); word.style.clipPath = '';
        const hook = j.worker('hook', { from: 1 }), rope = j.add('rope', { height: '3px', width: '10px', marginLeft: 0 });
        const y = b.y + b.h * .5, put = x => { hook.at(x + 8, y, 90); rope.style.left = x + 50 + 'px'; rope.style.top = y - 1.5 + 'px'; rope.style.width = Math.max(0, innerWidth - x - 20) + 'px'; };
        let x0 = innerWidth + 80; const edge = () => word.getBoundingClientRect().right;
        await j.tw(480 * GLIDE, e => put(x0 + (edge() - x0) * e), ease.io); sound.thud();
        await j.tw(1500, (_, p) => {              // ratchet: five pulls, each with a catch
          const n = 5, k = Math.min(n - 1, Math.floor(p * n)), q = ease.out(p * n - k), v = (k + Math.min(1, q)) / n;
          word.style.setProperty('--wdth', 50 + (full - 50) * v); put(edge());
        }, ease.lin);
        word.style.removeProperty('--wdth'); j.done(word); rest('hook');
        x0 = edge(); await j.tw(420 * GLIDE, e => put(x0 + 260 * e), ease.in); hook.el.remove(); rope.remove();
      })();

      const nav = j.wait(250).then(() => j.knock($$('.nav [data-b]'), ham, { say: 'Knocking in the menu', travel: 130, base: 48 })).then(() => ham.leave());
      const text = j.wait(700).then(async () => { await j.write($('h1'), wr, { say: 'Writing the headline' }); await j.write($('.lede'), wr, { words: true, say: 'Writing the introduction' }); wr.leave(); });
      const bd = (async () => {
        await j.wait(500); const m = await j.measure(board, tape, { say: 'Measuring for this board' }); tape.leave();
        await winch; await j.crane(board, { tilt: innerWidth < 620 ? 5 : 7, say: 'Lowering this board', mark: m });
        await j.fix(board, dr, { say: 'Straightening this board', d: 1250 }); dr.leave();
      })();
      await text; for (const b of $$('.cta .btn', s)) await j.roll(b, pt); pt.leave();
      await Promise.all([nav, bd]); await j.wait(500);
    },

    async specialists(j, s) {
      const wr = j.worker('pencil'), [a, b, c, d, e] = $$('.spec', s);
      const t = j.write($('.h', s), wr).then(() => { wr.leave(); return j.show($('.sub', s)); });
      await j.wait(350);
      const f1 = j.worker('drill', { from: 1 }), f2 = j.worker('drill', { from: -1 }), h = j.worker('hammer', { from: 1 }), tp = j.worker('tape', { from: -1 });
      const meas = (async () => { const ms = []; for (const p of [a, b, c]) ms.push(await j.measure(p, tp, { d: 260, keep: true, say: 'Marking out the wall' })); tp.leave(); return ms; })();
      const ms = await meas;
      const hang = [[a, 8], [b, -5], [c, 10], [d, 4], [e, 6]].map(([p, tilt], i) => j.wait(i * 190).then(() => j.crane(p, { tilt, mark: ms[i], d: 850, say: 'Hanging the specialist plates' })));
      await Promise.all([
        hang[0].then(() => j.fix(a, f1, { d: 620, say: 'Straightening Research' })).then(() => hang[2]).then(() => j.fix(c, f1, { d: 620, say: 'Straightening Design' })).then(() => f1.leave()),
        hang[1].then(() => j.fix(b, f2, { d: 620, level: false, say: 'Straightening Development' })).then(() => hang[4]).then(() => j.fix(e, f2, { d: 620, level: false, say: 'Straightening Analysis' })).then(() => f2.leave()),
        hang[3].then(() => j.beat(d, h, { say: 'Hitting Marketing until it’s straight' })).then(() => h.leave()), t]);
    },

    async builder(j, s) {
      const wr = j.worker('pencil'), dr = j.worker('drill', { from: -1 }), h = j.worker('hammer', { from: 1 }), pt = j.worker('roller', { from: 1 });
      const t = j.write($('.h', s), wr).then(() => { wr.leave(); return j.show($('.sub', s)); });
      const form = $('.form', s), badge = $('#badge');
      await Promise.all([t,
        j.crane(form, { tilt: -3, say: 'Lowering the agent form' }).then(() => j.fix(form, dr, { d: 800, say: 'Straightening the agent form' })).then(() => dr.leave()),
        j.wait(500).then(() => j.crane(badge, { tilt: 6, say: 'Hanging the nameplate' })).then(() => j.beat(badge, h, { say: 'Hitting the nameplate straight' })).then(() => j.knock([$('.rail', s)], h, { say: 'Fixing the crew rail' })).then(() => h.leave()),
        j.wait(1500).then(() => j.roll($('#hire'), pt)).then(() => pt.leave())]);
    },

    async orchestration(j, s) {
      drawPipes(); const wr = j.worker('pencil', { dark: 1 }), h = j.worker('hammer', { dark: 1, from: -1 });
      const paths = $$('g', pipes).map(g => $$('path', g));
      paths.flat().forEach(p => { if (!p.classList.contains('flowing')) { const L = p.getTotalLength(); p.style.strokeDasharray = L; p.style.strokeDashoffset = L; } });
      const t = j.write($('.h', s), wr).then(() => { wr.leave(); return j.show($('.sub', s)); });
      await j.wait(300); const nodes = j.knock($$('.node', s), h, { say: 'Setting each agent in place', travel: 150 }).then(() => h.leave());
      await j.wait(900);
      const weld = async (w, list) => {
        for (const ps of list) {
          const p = ps[0], L = p.getTotalLength(), f = box(flow), at = k => { const q = p.getPointAtLength(L * k); return [q.x + f.x, q.y + f.y]; }, d = Math.max(230, L * 3.4);
          report('torch', 'Welding the pipes between agents'); await w.go(...at(0), 260); sound.weld(d / 1000); let n = 0;
          await j.tw(d, (_, k) => {
            const [x, y] = at(k); ps[0].style.strokeDashoffset = ps[1].style.strokeDashoffset = L * (1 - k); w.at(x, y, Math.sin(k * 40) * 2);
            $('.flame', w.el).style.transform = `scale(${1 + Math.random() * .9})`;
            if (n++ % 2 === 0) burst(x, y, 3, { colors: ['#ffffff', '#a9d4ff', '#2997ff'], spark: true, v: 330, life: .45, spread: 4 });
          }, ease.lin);
        } w.leave();
      };
      const mid = Math.ceil(paths.length * .6);
      await Promise.all([t, nodes, weld(j.worker('torch', { dark: 1, from: -1 }), paths.slice(0, mid)), j.wait(400).then(() => weld(j.worker('torch', { dark: 1, from: 1 }), paths.slice(mid)))]);
    },

    async control(j, s) {
      const wr = j.worker('pencil'), d1 = j.worker('drill', { from: -1 }), d2 = j.worker('drill', { from: 1 }), [lg, sg] = $$('.ctrl .plate', s);
      const hs = $$('.h,.h3,.sub', s);
      const t = (async () => { await j.write(hs[0], wr); j.show(hs[1]); await j.write(hs[2], wr); wr.leave(); await j.show(hs[3]); })();
      const plugs = j.wait(1500).then(() => Promise.all($$('.plugs li', s).map(async (li, i) => {
        await j.wait(i * 260); const g = $('svg', li), l = $('span', li); j.undo.push(() => { g.style.transform = l.style.transform = ''; }); j.wip(li);
        l.style.transform = 'scale(0)'; g.style.transform = 'translateX(60vw)'; note('Joiner', `Plugging in ${l.textContent}`);
        await j.tw(260, e => { l.style.transform = `scale(${e})`; }, ease.back);
        await j.tw(520, e => { g.style.transform = `translateX(${60 * (1 - e) + (e < 1 ? 26 * (1 - e) : 0)}px)`; }, ease.in);
        const b = box(li); sound.thud(); burst(b.r - 92, b.cy, 8, { colors: DUST, spark: true, v: 240, life: .35 });
        await j.tw(140, e => { l.style.transform = `translateX(${-6 * Math.sin(e * Math.PI)}px)`; }); j.done(li);
      })));
      await Promise.all([t, plugs,
        j.crane(lg, { tilt: 4, say: 'Hanging the execution history' }).then(() => j.fix(lg, d1, { say: 'Straightening the execution history' })).then(() => d1.leave()),
        j.wait(350).then(() => j.crane(sg, { tilt: 9, say: 'Hanging the approvals plate' })).then(() => j.fix(sg, d2, { level: false, say: 'Straightening the approvals plate' })).then(() => d2.leave())]);
    },

    async next(j, s) {
      const wr = j.worker('pencil'), t1 = j.worker('tape', { from: -1 }), t2 = j.worker('tape', { from: 1 }), rooms = $$('.room', s);
      const t = j.write($('.h', s), wr).then(() => { wr.leave(); return j.show($('.sub', s)); });
      const line = async (w, list) => { for (const r of list) { const m = await j.measure(r, w, { d: 380, keep: true, say: `Chalking out ${$('h3', r).textContent.toLowerCase()}` }); j.wip(r); r.style.opacity = 0; j.tw(260, e => { r.style.opacity = e; }).then(() => { j.done(r); m.remove(); }); } w.leave(); };
      await j.wait(300); await Promise.all([t, line(t1, rooms.slice(0, 3)), j.wait(250).then(() => line(t2, rooms.slice(3)))]);
    },

    async close(j, s) {
      const wr = j.worker('pencil'), pt = j.worker('roller', { from: -1 }), br = j.worker('broom', { from: -1 });
      await j.write($('.h', s), wr, { d: 1500, say: 'Writing the sign-off' }); wr.leave();
      for (const b of $$('.btn', s)) await j.roll(b, pt); pt.leave();
      const f = box($('footer', s)), y = f.y + 66, cols = [...DUST, '#d2d2d7'], bits = [];
      const N = Math.min(70, innerWidth / 14);
      for (let i = 0; i < N; i++) { const z = 4 + Math.random() * 6, el = j.add('flash', { width: z + 'px', height: z * .6 + 'px', background: cols[i % 4], top: '0', left: '0' }), b = { el, x: Math.random() * innerWidth, y: y - Math.random() * 8, r: Math.random() * 180 }; el.style.transform = `translate(${b.x}px,${b.y}px) rotate(${b.r}deg)`; bits.push(b); }
      report('broom', 'Sweeping up'); await br.go(-30, y + 4, 300);
      await j.tw(2300, e => {
        const x = -30 + (innerWidth + 120) * e, sw = Math.sin(e * 44) * 22; br.at(x + sw, y + 4, Math.sin(e * 44) * 9);
        for (const b of bits) { const push = x + sw + 8 + (b.r % 26); if (b.x < push) { b.x = push; b.r += 9; b.el.style.transform = `translate(${b.x}px,${b.y - Math.random() * 9}px) rotate(${b.r}deg)`; } }
      }, ease.lin);
      note('Joiner', 'Swept up. Page finished.');
    },
  };

  /* ---------- running order ---------- */
  const secs = $$('[data-scene]'), state = new Map(); let tour = false, skipping = false, io;
  function done(sec) {
    state.set(sec, 'done'); if (sec.id === 'top') askNow(); if (sec.id === 'orchestration') { drawPipes(); flow.classList.add('live'); }
    if (secs.every(s => state.get(s) === 'done')) act('finish').textContent = 'Rebuild';
    if (tour) { const n = secs[secs.indexOf(sec) + 1]; n ? ride(n) : setTour(false); }
  }
  function start(sec, still) {
    if (state.has(sec)) return; const j = new Job(sec); state.set(sec, j); j.after = () => done(sec);
    // the menu sits outside the hero, so finishing the hero has to finish it too
    if (sec.id === 'top') j.undo.push(() => $$('.nav [data-b]').forEach(e => j.done(e)));
    if (calm || skipping || still) return j.finish();
    if (sec.id === 'top') note('You', 'Opened the page');
    scenes[sec.dataset.scene](j, sec).then(() => j.finish());
  }
  /* Scrolling quickly past a section doesn't set off its crew. A section waits
     until the scroll slows down, and if it has gone by first it's shown finished. */
  const waiting = new Set(); let seenY = 0, timer = 0;
  function look() {
    const slow = Math.abs(scrollY - seenY) < 120; seenY = scrollY; timer = 0;
    if (slow) { waiting.forEach(s => start(s)); waiting.clear(); } else if (waiting.size) timer = setTimeout(look, 100);
  }
  function watch() {
    io?.disconnect(); waiting.clear(); io = new IntersectionObserver(es => es.forEach(e => {
      const j = state.get(e.target);
      if (e.isIntersecting) { if (!j) { waiting.add(e.target); if (!timer) { seenY = scrollY; timer = setTimeout(look, 100); } } return; }
      waiting.delete(e.target); if (e.boundingClientRect.bottom >= 0) return;
      if (j instanceof Job) j.finish(); else if (!j) start(e.target, true);
    }), { rootMargin: '0px 0px -28% 0px' }); secs.forEach(s => io.observe(s));
  }
  /* keyboard users can tab ahead of the crew */
  document.addEventListener('focusin', e => { const sec = e.target.closest?.('.nav') ? $('#top') : e.target.closest?.('[data-scene]'); if (!sec || !e.target.matches(':focus-visible')) return; start(sec); const j = state.get(sec); if (j instanceof Job && e.target.closest('[data-b]:not(.built)')) j.finish(); });

  /* ---------- controls ---------- */
  const act = n => $(`.dock [data-act=${n}]`);
  function setPaused(p) { clock.paused = p; root.classList.toggle('paused', p); act('pause').textContent = p ? 'Resume' : 'Pause'; kick(); }
  let rideJob;
  function ride(sec) { rideJob?.finish(); rideJob = new Job(null); const y0 = scrollY; rideJob.tw(1300, e => scrollTo({ top: y0 + (sec.offsetTop - y0) * e, behavior: 'instant' }), ease.io).then(() => { const was = state.get(sec); if (was === 'done') done(sec); }); }
  function setTour(on) { tour = on; act('tour').setAttribute('aria-pressed', on); if (!on) { rideJob?.finish(); return; } setPaused(false); const here = secs.filter(s => s.offsetTop <= scrollY + 80).pop() || secs[0]; if (state.get(here) === 'done') done(here); }
  ['wheel', 'touchmove'].forEach(ev => addEventListener(ev, () => tour && setTour(false), { passive: true }));
  function rebuild() {
    skipping = false; setTour(false); io?.disconnect(); state.forEach((j) => j instanceof Job && (j.after = null, j.finish())); painting?.finish(); state.clear();
    $$('.built').forEach(e => e.classList.remove('built')); $$('.screw.in').forEach(e => e.classList.remove('in')); flow.classList.remove('live'); pipes.innerHTML = '';
    $('#log').innerHTML = ''; asked = false; ask.hidden = true; setGround(PRIMER, 'light');
    $$('[data-paint]').forEach(b => b.setAttribute('aria-pressed', 'false')); $('#signText').textContent = 'The Painter can’t start until you choose a colour.';
    act('finish').textContent = 'Finish now'; setPaused(false); scrollTo({ top: 0, behavior: 'instant' }); calm ? secs.forEach(start) : requestAnimationFrame(watch);
  }
  // With reduced motion the build is shown finished, so these controls have nothing to do.
  if (calm) ['pause', 'speed', 'tour'].forEach(n => act(n).hidden = true);
  const acts = {
    pause: () => setPaused(!clock.paused),
    speed: b => { clock.speed = clock.speed === 1 ? 2 : clock.speed === 2 ? .5 : 1; b.textContent = clock.speed + 'x'; b.setAttribute('aria-label', `Build speed, ${clock.speed}x`); },
    tour: () => setTour(!tour),
    sound: b => b.setAttribute('aria-pressed', sound.toggle()),
    finish: b => {
      if (b.textContent === 'Rebuild') return rebuild();
      skipping = true; setTour(false); setPaused(false); note('You', 'Told the crew to finish straight away');
      secs.forEach(s => { const j = state.get(s); j instanceof Job ? j.finish() : start(s); }); b.textContent = 'Rebuild';
    },
    rebuild,
  };
  document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) acts[b.dataset.act](b); });
  let lastW = innerWidth;
  addEventListener('resize', () => { if (innerWidth === lastW) return; lastW = innerWidth; [...jobs].forEach(j => j.scope && j.finish()); painting?.finish(); fitWord(); if (flow.classList.contains('live')) drawPipes(); });

  /* ---------- agent builder ---------- */
  const form = $('#agentForm'), DO = { Research: 'finds sources and checks them against each other', Development: 'writes code and runs the tests', Design: 'turns briefs into layouts', Marketing: 'plans campaigns and drafts for each channel', Analysis: 'measures results and flags numbers that look wrong' };
  const HOW = { Careful: 'Double-checks before answering.', Direct: 'Keeps answers short.', Curious: 'Asks questions and follows leads.' };
  const list = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a.at(-1);
  const val = n => form.elements[n].value, nameOf = () => $('#aName').value.trim() || 'Unnamed';
  function badge() {
    const spec = val('spec'), tools = $$('[name=tool]:checked', form).map(i => i.value === 'APIs' ? 'APIs' : i.value.toLowerCase());
    $('#bName').textContent = nameOf(); $('#bRole').textContent = spec + ' agent';
    $('#bText').textContent = `${nameOf()} ${DO[spec]}. ${HOW[val('manner')]} ${tools.length ? `Can use ${list(tools)}.` : 'Has no tools yet.'} Asks you before ${$('#aAsk').value}.`;
  }
  form.addEventListener('input', badge); form.addEventListener('submit', e => e.preventDefault()); badge();
  $('#hire').onclick = async () => {
    const nm = nameOf().slice(0, 18), low = nm.toLowerCase(), same = $$('#crewList b').filter(x => { const t = x.textContent.toLowerCase().replace(/ \d+$/, ''); return t === low || t === low.slice(0, 15); }).length, shown = same ? `${nm.slice(0, 15)} ${same + 1}` : nm;
    $('#crewNote').textContent = same ? `${nm} is already in your crew, so this one is numbered ${shown}.` : $('#aName').value.trim().length > 18 ? `Names are 18 characters at most. Added as ${nm}.` : `Added ${nm} to the crew.`;
    const ul = $('#crewList'), li = document.createElement('li'), b = document.createElement('b'), s = document.createElement('span'); s.className = 'screw';
    b.textContent = shown; li.append(b, val('spec'), s); $('#railEmpty').hidden = true; ul.append(li); note('You', `Added ${shown} to the crew`);
    if (calm) return; setPaused(false);
    const j = new Job(null), w = j.worker('drill', { from: 1 }), r = box(li), x = r.x + 16, y = r.cy; j.undo.push(() => { li.style.transform = ''; });
    li.style.transform = 'rotate(38deg)'; report('drill', `Screwing ${shown} to the rail`);
    await w.go(x, y, 520, -16); sound.drill(.6);
    await j.tw(620, (e, p) => { li.style.transform = `rotate(${38 * (1 - e)}deg)`; s.style.transform = `rotate(${p * 1080}deg)`; w.at(x + Math.random() * 2, y + Math.random() * 2); if (Math.random() < .4) burst(x, y, 2, { colors: DUST, v: 150 }); }, ease.io);
    await w.leave(); j.finish();
  };

  /* focused controls never sit under the approval panel or the dock */
  const dockEl = $('.dock'), clear = () => root.style.setProperty('--clear', Math.max(dockEl.offsetHeight + 32, ask.hidden ? 0 : ask.offsetHeight + 32) + 'px');
  document.addEventListener('focusin', e => {
    clear(); const t = e.target; if (!t.getBoundingClientRect || t.closest('.ask,.dock')) return;
    const r = t.getBoundingClientRect(); let over = 0;
    for (const p of [dockEl, ask]) { if (p.hidden) continue; const q = p.getBoundingClientRect(); if (r.bottom > q.top && r.top < q.bottom && r.right > q.left && r.left < q.right) over = Math.max(over, r.bottom - q.top + 16); }
    if (over) scrollBy({ top: over, behavior: 'instant' });
  });
  addEventListener('resize', clear); clear();

  /* ---------- go ---------- */
  (document.fonts?.ready ?? Promise.resolve()).then(() => Promise.all([document.fonts.load('900 100px Anybody'), document.fonts.load('400 17px Schibsted')])).catch(() => { }).then(() => {
    fitWord();
    if (calm) { secs.forEach(start); return; }
    setTimeout(watch, 250);
  });
})();

/* ---------- extras: reveals, copy buttons and the live demo ----------
   Independent of the crew: nothing here uses the build clock. */
(() => {
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (!calm && 'IntersectionObserver' in window) {
    const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting || e.boundingClientRect.top < 0) { e.target.classList.add('in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px' });
    $$('.rv').forEach(el => io.observe(el));
    document.documentElement.classList.add('reveal');
  }

  /* copy buttons */
  $$('.copy').forEach(b => {
    let timer;
    b.addEventListener('click', async () => {
      const code = document.getElementById(b.dataset.copy);
      let ok = true;
      try { await navigator.clipboard.writeText(code.textContent); }
      catch {
        const range = document.createRange(); range.selectNodeContents(code);
        getSelection().removeAllRanges(); getSelection().addRange(range);
        ok = document.execCommand('copy');
      }
      clearTimeout(timer); b.textContent = ok ? 'Copied' : 'Selected'; b.classList.toggle('done', ok);
      $('#copySay').textContent = ok ? 'Command copied' : 'Copying is blocked here. The command is selected, so copy it by hand.';
      timer = setTimeout(() => { b.textContent = 'Copy'; b.classList.remove('done'); $('#copySay').textContent = ''; }, 2200);
    });
  });

  /* live demo. `gate` marks the step that waits for approval. */
  const AGENTS = [
    { name: 'Development', task: 'Ship the new product pages', gateText: 'Development wants to deploy 24 pages to production.', steps: [
      ['Read brief', 'Reading the brief and last week’s decisions.\n24 product pages, launch 1 March.'],
      ['Write code', 'Editing src/pages/catalogue.tsx\n+ grid layout, lazy images, price formatting\n+ 6 files changed'],
      ['Run tests', 'npm test\n  catalogue  18 passed\n  checkout   11 passed\n29 passed, 0 failed'],
      ['Deploy', 'Uploading the build…\nRunning health checks…\nAll routes return 200.', true] ] },
    { name: 'Research', task: 'Find what buyers asked for last year', steps: [
      ['Gather', 'Searching 3 shared folders and the support inbox export.\n212 messages matched.'],
      ['Check', 'Comparing requests against order history.\nDropped 2 claims with a single source.'],
      ['Rank', '1. Sizes shown in centimetres\n2. Delivery dates before checkout\n3. A printable price list'],
      ['Report', 'Wrote findings.md to shared context.\nConfidence: high for 1 and 2, medium for 3.'] ] },
    { name: 'Design', task: 'Lay out the spring catalogue', steps: [
      ['Brief', 'Reading findings.md from Research.'],
      ['Grid', 'Trying 3 and 4 column grids.\nKeeping 3: photographs stay legible on a phone.'],
      ['Pages', 'Pages 1–8 laid out.\nPages 9–16 laid out.\nPages 17–24 laid out.'],
      ['Review', 'Contrast checked on every page.\nHanded the layouts to Development.'] ] },
    { name: 'Marketing', task: 'Draft the launch announcement', gateText: 'Marketing wants to send the announcement to 1,840 subscribers.', steps: [
      ['Plan', 'Audience: returning buyers.\nChannel: email, then the site banner.'],
      ['Draft', 'Subject: The spring catalogue is here\n\nSizes in centimetres, delivery dates up front,\nand a price list you can print.'],
      ['Check', 'Every claim matches findings.md.\nLinks resolve.'],
      ['Send', 'Sent to 1,840 subscribers.\nReplies will go to the shared inbox.', true] ] },
  ];
  const list = $('#ccAgents'), panel = $('#ccPanel'), out = $('#ccOut'), gate = $('#ccGate'), deploy = $('.cc-deploy'), stages = $$('#ccStages li');
  const approve = $('[data-demo=approve]'), reject = $('[data-demo=reject]');
  const fmt = n => n.toLocaleString('en-US');
  let agents, current = 0, paused = false, visible = false, timer = 0, rel = 0, relWait = 0;
  const say = t => { $('#ccSay').textContent = t; };
  const set = (el, t) => { if (el.textContent !== t) el.textContent = t; };

  const tabs = AGENTS.map((a, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'glass glass-inset'; b.role = 'tab'; b.id = 'ccTab' + i; b.setAttribute('aria-controls', 'ccPanel');
    b.innerHTML = `<i aria-hidden="true"></i><b>${a.name}</b><small></small>`;
    b.onclick = () => select(i); list.append(b); return b;
  });
  const phone = AGENTS.map(a => { const li = document.createElement('li'), s = document.createElement('span'); li.append(a.name, s); $('#phList').append(li); return li; });

  function reset() {
    agents = AGENTS.map((a, i) => ({ ...a, step: 0, pos: 0, log: '', tokens: 0, state: 'working', hold: i * 14, approved: false }));
    rel = 0; relWait = 0; say(''); select(current); deployment();
  }
  function select(i) {
    current = i;
    tabs.forEach((t, n) => { t.setAttribute('aria-selected', n === i); t.tabIndex = n === i ? 0 : -1; });
    panel.setAttribute('aria-labelledby', 'ccTab' + i);
    set($('#ccTask'), agents[i].task);
    $('#ccSteps').replaceChildren(...agents[i].steps.map(s => { const li = document.createElement('li'); li.textContent = s[0]; return li; }));
    out.textContent = agents[i].log; out.scrollTop = out.scrollHeight;
    render();
  }
  list.addEventListener('keydown', e => {
    const move = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : move ? (current + move + tabs.length) % tabs.length : null;
    if (n === null) return; e.preventDefault(); select(n); tabs[n].focus();
  });

  function advance(a) {
    if (a.state !== 'working') return;
    if (a.hold > 0) { a.hold--; return; }
    const [label, text, gated] = a.steps[a.step];
    if (gated && !a.approved) { a.state = 'waiting'; say(a.gateText + ' Approval needed.'); return; }
    const chunk = calm ? text.length : 3, head = a.pos ? '' : `${a.step ? '\n\n' : ''}› ${label}\n`;
    const piece = head + text.slice(a.pos, a.pos + chunk);
    a.pos += chunk; a.log += piece; a.tokens += Math.ceil(Math.min(chunk, text.length) / 3) * 7;
    if (a === agents[current]) { const stick = out.scrollHeight - out.scrollTop - out.clientHeight < 40; out.append(piece); if (stick) out.scrollTop = out.scrollHeight; }
    if (a.pos >= text.length) {
      a.pos = 0; a.step++; a.hold = calm ? 24 : 12;
      if (a.step === a.steps.length) { a.state = 'done'; say(`${a.name} finished: ${a.task}.`); }
    }
  }
  /* the pipeline follows Development: build after the code, test after the tests, then release once approved */
  function release() {
    const d = agents[0];
    if (d.approved && rel < 4 && ++relWait > 14) { relWait = 0; rel = Math.max(rel, 2) + 1; if (rel === 4) say('Deploy succeeded. The new pages are live.'); deployment(); }
    else if (!d.approved && d.step >= 2) { const n = d.step >= 3 ? 2 : 1; if (n !== rel) { rel = n; deployment(); } }
  }
  function deployment() {
    stages.forEach((li, n) => { li.classList.toggle('ok', n < rel); li.classList.toggle('now', n === rel && rel > 0); });
    deploy.classList.toggle('live', rel === 4);
    set($('#ccDeployText'), rel === 4 ? 'Deploy succeeded: live' : agents[0].approved ? 'Deploy: releasing' : rel === 2 ? 'Deploy: ready for your approval' : 'Deploy: waiting for Development');
  }

  function render() {
    agents.forEach((a, i) => {
      const doing = a.state === 'waiting' ? 'Needs your approval' : a.state === 'done' ? 'Finished' : a.steps[a.step][0];
      tabs[i].dataset.state = a.state; set($('small', tabs[i]), doing);
      phone[i].className = a.state; set($('span', phone[i]), a.state === 'waiting' ? 'Needs you' : a.state === 'done' ? 'Done' : doing);
    });
    const stat = { working: agents.filter(a => a.state === 'working').length, waiting: agents.filter(a => a.state === 'waiting').length, steps: agents.reduce((n, a) => n + a.step, 0), tokens: agents.reduce((n, a) => n + a.tokens, 0) };
    for (const k in stat) $$(`[data-stat=${k}]`).forEach(el => set(el, fmt(stat[k])));
    const a = agents[current];
    set($('#ccCount'), fmt(a.tokens) + ' tokens');
    $$('#ccSteps li').forEach((li, n) => { li.className = n < a.step ? 'ok' : n === a.step && a.state !== 'done' ? 'now' : ''; });
    const asking = a.state === 'waiting';
    gate.classList.toggle('asking', asking); approve.hidden = reject.hidden = !asking;
    const other = agents.find(x => x.state === 'waiting');
    set($('#ccGateText'), asking ? a.gateText : a.state === 'done' ? 'Finished. Nothing left to approve.' : other ? `${other.name} is waiting for your approval.` : 'No approval needed yet.');
  }

  function tick() { agents.forEach(advance); release(); render(); }
  /* only runs while someone can see it */
  function run() {
    const on = visible && !paused && !document.hidden;
    if (on && !timer) timer = setInterval(tick, 55);
    if (!on && timer) { clearInterval(timer); timer = 0; }
  }
  function setPause(p) { paused = p; const b = $('[data-demo=pause]'); b.setAttribute('aria-pressed', p); b.textContent = p ? 'Resume demo' : 'Pause demo'; run(); }
  $('#cc').addEventListener('click', e => {
    const act = e.target.closest('[data-demo]')?.dataset.demo; if (!act) return;
    const a = agents[current];
    if (act === 'pause') return setPause(!paused);
    if (act === 'restart') { current = 0; reset(); return setPause(false); }
    if (act === 'approve') { a.approved = true; a.state = 'working'; say(`Approved. ${a.name} is carrying on.`); }
    if (act === 'reject') {
      /* goes back one step and asks again */
      a.step--; a.pos = 0; a.state = 'working'; const note = '\n\n› Sent back by you. Checking the work again.';
      a.log += note; out.append(note); say(`Sent back to ${a.name}.`); if (current === 0) { rel = 1; deployment(); }
    }
    tabs[current].focus(); if (paused) setPause(false); deployment(); render();
  });
  reset();
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; run(); }).observe($('#cc'));
  new IntersectionObserver(([e]) => { if (e.isIntersecting && !timer && !paused && agents.every(a => !a.tokens)) for (let i = 0; i < 40; i++) tick(); }).observe($('#iphone'));
  document.addEventListener('visibilitychange', run);
})();

/* ---------- liquid glass: the menu turns to glass, light follows the pointer ---------- */
(() => {
  const root = document.documentElement, nav = document.querySelector('.nav'), cc = document.getElementById('cc');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  /* Safari and Firefox accept url() in backdrop-filter but draw nothing, so @supports alone isn't enough */
  if (navigator.userAgentData) root.classList.add('refract');

  const stick = () => { const on = scrollY > 4; nav.classList.toggle('glass', on); nav.classList.toggle('stuck', on); };
  addEventListener('scroll', stick, { passive: true }); stick();

  const level = () => { cc.style.removeProperty('--rx'); cc.style.removeProperty('--ry'); };
  let last = null, frame = 0;
  function shine() {
    frame = 0; if (!last) return;
    const { target, clientX: x, clientY: y } = last, pane = target.closest?.('.glass');
    if (pane) { const r = pane.getBoundingClientRect(); pane.style.setProperty('--mx', x - r.left + 'px'); pane.style.setProperty('--my', y - r.top + 'px'); }
    /* the demo window leans a little, but holds still over anything you might press */
    if (!cc.contains(target)) return level();
    if (target.closest('button,pre')) return;
    const r = cc.getBoundingClientRect();
    cc.style.setProperty('--ry', ((x - r.left) / r.width - .5) * 2 + 'deg');
    cc.style.setProperty('--rx', (.5 - (y - r.top) / r.height) * 1.6 + 'deg');
  }
  document.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch' || calm.matches) return;
    last = e; if (!frame) frame = requestAnimationFrame(shine);
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => { last = null; level(); });
  calm.addEventListener?.('change', level);
})();
