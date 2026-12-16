/* Motion layer for the landing page. Everything stays readable without it. */
{
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fmt = n => n.toFixed(2).replace('.', ',') + ' €';

  // Count a number up (or down) inside an element.
  function count(el, from, to, ms, text) {
    if (still) { el.textContent = text(to); return; }
    const t0 = performance.now();
    function step(t) {
      const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3);
      el.textContent = text(from + (to - from) * e);
      if (k < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  // Hero: the bank's notification drops into the phone, it turns into "recorded",
  // and the purchase slides into the Transactions list while the totals update. Loops.
  const ph = document.getElementById('phones');
  const nums = ph ? ph.querySelectorAll('.tr .n[data-a]') : [];
  const eur = v => '€ ' + v.toLocaleString('el-GR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const setNums = k => nums.forEach(n => { n.textContent = eur(+n.dataset[k]); });
  function heroLoop() {
    ph.dataset.s = '1';
    setTimeout(() => {
      ph.dataset.s = '2';
      nums.forEach(n => count(n, +n.dataset.a, +n.dataset.b, 900, eur));
    }, 2300);
    setTimeout(() => { ph.dataset.s = '3'; }, 6200);           // notification leaves, list stays
    setTimeout(() => { ph.dataset.s = ''; setNums('a'); }, 9000); // quiet reset before the next round
  }
  if (ph) {
    if (still) { ph.dataset.s = '2'; setNums('b'); }
    else { setTimeout(heroLoop, 1000); setInterval(heroLoop, 10000); }
  }

  // "Και όχι μόνο αυτά.": the phone shows one feature at a time; it moves on by itself
  // every 5 s until the visitor picks one.
  const flist = document.getElementById('flist');
  const fshots = document.getElementById('fshots');
  if (flist && fshots) {
    const items = [...flist.querySelectorAll('.fi')];
    let cur = 0, timer = null;
    const show = i => {
      cur = (i + items.length) % items.length;
      const k = items[cur].dataset.k;
      items.forEach((b, j) => b.classList.toggle('on', j === cur));
      fshots.querySelectorAll('img').forEach(im => im.classList.toggle('on', im.dataset.k === k));
    };
    items.forEach((b, i) => b.addEventListener('click', () => {
      clearInterval(timer); timer = null; flist.classList.add('hold'); show(i);
    }));
    if (!still) {
      const fo = new IntersectionObserver(es => es.forEach(e => {
        if (e.isIntersecting && !timer && !flist.classList.contains('hold')) {
          show(cur); timer = setInterval(() => show(cur + 1), 5000);
        } else if (!e.isIntersecting && timer) { clearInterval(timer); timer = null; }
      }), { threshold: .35 });
      fo.observe(fshots);
    }
  }

  // Phones follow the mouse a little (desktop only).
  const phones = document.getElementById('phones');
  if (phones && !still && matchMedia('(pointer: fine)').matches) {
    addEventListener('mousemove', e => {
      phones.style.setProperty('--mx', (e.clientX / innerWidth - .5).toFixed(3));
      phones.style.setProperty('--my', (e.clientY / innerHeight - .5).toFixed(3));
    });
  }

  // Reveal on scroll, and start each section's own animation once.
  const sel = 'section h2, section .txt p, section .facts, .trust > div, .faq > div, .end h2, .end p, .end .btns, .plans .plan, section > .wrap > p';
  document.querySelectorAll(sel).forEach((el, i) => {
    el.classList.add('rv');
    const sib = el.parentElement ? [...el.parentElement.children].indexOf(el) : 0;
    el.style.transitionDelay = Math.min(sib, 4) * 90 + 'ms';
  });
  const started = new WeakSet();
  const io = new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (!en.isIntersecting) return;
      const el = en.target;
      el.classList.add('in');
      if (started.has(el)) return;
      started.add(el);
      if (el.classList.contains('facts')) {
        el.querySelectorAll('b').forEach(b => {
          const raw = b.textContent.trim();
          const num = parseFloat(raw.replace(/[^\d,]/g, '').replace(',', '.'));
          if (isNaN(num)) return;
          const euro = raw.includes('€'), dec = raw.includes(',');
          count(b, 0, num, 1200, v => (dec ? v.toFixed(2).replace('.', ',') : Math.round(v)) + (euro ? ' €' : ''));
        });
      }
      if (el.id === 'flow') el.classList.add('play');
      if (el.id === 'fam') {
        el.classList.add('play');
        const first = el.querySelector('.tx');
        if (first && !still) setTimeout(() => first.classList.add('new'), 500);
        const owe = el.querySelector('.owe b');
        if (owe) count(owe, 0, 218.85, 1400, fmt);
      }
      if (el.id === 'plans') {
        const bar = document.getElementById('founders-bar');
        // the real width comes from /api/founders (inline script in landing.html)
      }
    });
  }, { threshold: .25 });
  document.querySelectorAll('.rv, #flow, #fam, #plans').forEach(el => io.observe(el));

}
