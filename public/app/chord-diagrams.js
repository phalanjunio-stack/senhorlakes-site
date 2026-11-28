/* CifraPalco — desenho do acorde no braço do violão.
   Toque/clique num acorde da folha (span.chord-tap) para abrir o desenho; ◀ ▶ trocam a posição. */
(function () {
  'use strict';

  const NOTE_IDX = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, Fb: 4, 'E#': 5, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, Cb: 11, 'B#': 0 };
  const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const X = null; // corda não tocada

  // Formas móveis (casas relativas à tônica). Cordas: E A D G B e
  const E_SHAPE = {
    '': [0, 2, 2, 1, 0, 0], m: [0, 2, 2, 0, 0, 0], 7: [0, 2, 0, 1, 0, 0], m7: [0, 2, 0, 0, 0, 0],
    '7M': [0, X, 1, 1, 0, X], m7M: [0, 2, 1, 0, 0, 0], 5: [0, 2, 2, X, X, X], sus4: [0, 2, 2, 2, 0, 0],
    '7sus4': [0, 2, 0, 2, 0, 0], m7b5: [0, X, 0, 0, -1, X], 6: [0, X, -1, 1, 0, X], m6: [0, X, -1, 0, 0, X],
    dim7: [0, X, -1, 0, -1, X], 9: [0, 2, 0, 1, 0, 2], 13: [0, X, 0, 1, 2, X], '7M9': [0, X, 1, 1, 0, 2],
  };
  const A_SHAPE = {
    '': [X, 0, 2, 2, 2, 0], m: [X, 0, 2, 2, 1, 0], 7: [X, 0, 2, 0, 2, 0], m7: [X, 0, 2, 0, 1, 0],
    '7M': [X, 0, 2, 1, 2, 0], m7M: [X, 0, 2, 1, 1, 0], 6: [X, 0, 2, 2, 2, 2], m6: [X, 0, 2, 2, 1, 2],
    add9: [X, 0, 2, 4, 2, 0], m9: [X, 0, 2, 4, 1, 0], sus2: [X, 0, 2, 2, 0, 0], sus4: [X, 0, 2, 2, 3, 0],
    '7sus4': [X, 0, 2, 0, 3, 0], 5: [X, 0, 2, 2, X, X], dim: [X, 0, 1, 2, 1, X], dim7: [X, 0, 1, 2, 1, 2],
    m7b5: [X, 0, 1, 0, 1, X], aug: [X, 0, 3, 2, 2, 1], 9: [X, 0, -1, 0, 0, X], '7M9': [X, 0, -1, 1, 0, X],
    13: [X, 0, 2, 0, 2, 2], 69: [X, 0, -1, -1, 0, 0],
  };
  // Acordes abertos clássicos (preferidos quando existem)
  const OPEN = {
    C: [X, 3, 2, 0, 1, 0], C7: [X, 3, 2, 3, 1, 0], 'C7M': [X, 3, 2, 0, 0, 0], Cadd9: [X, 3, 2, 0, 3, 0], C6: [X, 3, 2, 2, 1, 0],
    D: [X, X, 0, 2, 3, 2], Dm: [X, X, 0, 2, 3, 1], D7: [X, X, 0, 2, 1, 2], Dm7: [X, X, 0, 2, 1, 1], 'D7M': [X, X, 0, 2, 2, 2],
    Dsus4: [X, X, 0, 2, 3, 3], Dsus2: [X, X, 0, 2, 3, 0], D5: [X, X, 0, 2, 3, X], D6: [X, X, 0, 2, 0, 2], Dm6: [X, X, 0, 2, 0, 1],
    Dadd9: [X, X, 0, 2, 3, 0], Dm9: [X, X, 0, 2, 3, 0],
    E: [0, 2, 2, 1, 0, 0], Em: [0, 2, 2, 0, 0, 0], E7: [0, 2, 0, 1, 0, 0], Em7: [0, 2, 0, 0, 0, 0], 'E7M': [0, 2, 1, 1, 0, 0],
    Esus4: [0, 2, 2, 2, 0, 0], E5: [0, 2, 2, X, X, X], Eadd9: [0, 2, 2, 1, 0, 2], Em9: [0, 2, 4, 0, 0, 0], E9: [0, 2, 0, 1, 0, 2],
    E7sus4: [0, 2, 0, 2, 0, 0], Em6: [0, 2, 2, 0, 2, 0],
    G: [3, 2, 0, 0, 0, 3], G7: [3, 2, 0, 0, 0, 1], 'G7M': [3, 2, 0, 0, 0, 2], Gadd9: [3, 0, 0, 2, 0, 3], G6: [3, 2, 0, 0, 0, 0],
    Gsus4: [3, 3, 0, 0, 1, 3],
    A: [X, 0, 2, 2, 2, 0], Am: [X, 0, 2, 2, 1, 0], A7: [X, 0, 2, 0, 2, 0], Am7: [X, 0, 2, 0, 1, 0], 'A7M': [X, 0, 2, 1, 2, 0],
    Asus4: [X, 0, 2, 2, 3, 0], Asus2: [X, 0, 2, 2, 0, 0], A5: [X, 0, 2, 2, X, X], Aadd9: [X, 0, 7, 6, 0, 0], A6: [X, 0, 2, 2, 2, 2],
    Am6: [X, 0, 2, 2, 1, 2], A7sus4: [X, 0, 2, 0, 3, 0], Am9: [X, 0, 2, 4, 1, 0], A9: [X, 0, 2, 4, 2, 3],
    B7: [X, 2, 1, 2, 0, 2],
  };
  // Formas do Cifra Club para acordes escritos exatamente assim (vêm antes de tudo)
  const PREFERIDO = {
    'A': { frets: [X, 0, 2, 2, 2, X], barre: 0 },
    'A11': { frets: [X, 0, 0, 2, 2, 0], barre: 0 },
    'A5+(9)': { frets: [X, 0, 7, 6, 6, 7], barre: 0 },
    'A5-': { frets: [X, 0, 1, 2, 2, 0], barre: 0 },
    'A7M(9)': { frets: [X, 0, 6, 6, 0, 4], barre: 0 },
    'A9': { frets: [X, 0, 7, 6, 0, 0], barre: 0 },
    'Bm/A': { frets: [X, 0, 0, 11, 12, 10], barre: 0 },
    'D7M': { frets: [X, 5, 7, 6, 7, 5], barre: 5 },
    'Dm6': { frets: [X, X, 0, 7, 6, 7], barre: 0 },
    'Bm7': { frets: [X, 2, 4, 2, 3, 2], barre: 2 },
    'C': { frets: [X, 3, 2, 0, 1, 0], barre: 0 },
    'C5': { frets: [X, 3, 5, X, X, X], barre: 0 },
    'C9': { frets: [X, 3, 2, 0, 3, 0], barre: 0 },
    'Cm': { frets: [X, 3, 5, 5, 4, 3], barre: 3 },
    'D#5-': { frets: [X, X, 1, 2, X, X], barre: 0 },
    'D5': { frets: [X, X, 0, 2, 3, 5], barre: 0 },
    'D5(9)': { frets: [X, X, 0, 2, 3, 0], barre: 0 },
    'E5': { frets: [X, X, 2, 4, X, X], barre: 0 },
    'Em7': { frets: [0, 2, 2, 0, 3, 0], barre: 0 },
    'F#5+': { frets: [X, X, 4, 7, X, X], barre: 0 },
    'G': { frets: [3, 2, 0, 0, 3, 3], barre: 0 },
    'G5': { frets: [X, X, 5, 7, X, X], barre: 0 },
  };
  // Outras posições comuns, mostradas depois da principal (◀ ▶)
  const EXTRA = {
    Aadd9: [[X, 0, 2, 4, 2, 0]],
    Cadd9: [[X, 3, 2, 0, 3, 3]],
  };
  const QUALITY_NAME = {
    '': 'maior', m: 'menor', 7: 'com sétima', m7: 'menor com sétima', '7M': 'com sétima maior', m7M: 'menor com sétima maior',
    5: 'power chord', sus4: 'com quarta', '7sus4': 'sétima com quarta', sus2: 'com segunda', add9: 'com nona', m9: 'menor com nona',
    9: 'com sétima e nona', '7M9': 'sétima maior e nona', 6: 'com sexta', m6: 'menor com sexta', 69: 'sexta e nona',
    dim: 'diminuto', dim7: 'diminuto com sétima', m7b5: 'meio diminuto', aug: 'aumentado', 13: 'com décima terceira',
  };

  function parse(name) {
    const m = /^([A-G](?:#|b)?)(.*?)(?:\/([A-G](?:#|b)?))?$/.exec(String(name || '').trim());
    if (!m || NOTE_IDX[m[1]] === undefined) return null;
    return { root: m[1], suffix: m[2] || '', bass: m[3] || '' };
  }

  // Reduz o sufixo ("7M(9)", "m7(b5)", "5+", "4"...) a uma forma conhecida
  function quality(suffix) {
    let s = suffix.replace(/\s+/g, '').replace(/[()]/g, '');
    const minor = /^(m(?!aj)|min|-(?!5))/.test(s);
    if (minor) s = s.replace(/^(min|m|-)/, '');
    s = s.replace(/maj7|Maj7|M7|7\+|∆7?|Δ7?/g, '7M').replace(/^maj|^M(?!7)/, '7M');
    if (s === '5') return { key: '5', exact: true };
    const has7M = /7M/.test(s);
    const rest7 = s.replace(/7M/g, '');
    const has7 = !has7M && /7/.test(rest7);
    const nine = /9|add2|^2/.test(rest7) && !/sus2/.test(rest7);
    if (/°|º|dim|^o/.test(s)) return { key: has7 || /°7|º7/.test(s) ? 'dim7' : 'dim', exact: true };
    if (/ø|b5|5-|-5/.test(s)) return { key: 'm7b5', exact: minor || /ø/.test(s) };
    if (/\+|aug|#5|5#/.test(s)) return { key: 'aug', exact: !nine && !has7 };
    if (minor) {
      if (has7M) return { key: 'm7M', exact: !nine };
      if (has7 && /6/.test(rest7.replace(/7/g, ''))) return { key: 'm6', exact: false };
      if (has7) return { key: 'm7', exact: !nine && !/11|13|4/.test(rest7) };
      if (/6/.test(rest7)) return { key: 'm6', exact: !nine };
      if (nine) return { key: 'm9', exact: true };
      return { key: 'm', exact: !/4|11/.test(rest7) };
    }
    if (/sus4|sus(?!2)|4|11/.test(rest7)) return { key: has7 || /11/.test(rest7) ? '7sus4' : 'sus4', exact: !nine };
    if (/sus2/.test(rest7)) return { key: 'sus2', exact: true };
    if (has7M) return { key: nine ? '7M9' : '7M', exact: true };
    if (has7) return { key: /13/.test(rest7) ? '13' : nine ? '9' : '7', exact: true };
    if (/6/.test(rest7)) return { key: nine ? '69' : '6', exact: true };
    if (nine) return { key: 'add9', exact: true };
    return { key: '', exact: s === '' };
  }

  function moved(tpl, offset) {
    let r = offset;
    const minRel = Math.min(...tpl.filter((v) => v !== X));
    if (r + minRel < 0) r += 12;
    if (r === 0 && minRel < 0) r = 12;
    return { frets: tpl.map((v) => (v === X ? X : v + r)), barre: r > 0 ? r : 0 };
  }

  function shapesFor(chord, nome) {
    const q = quality(chord.suffix);
    const idx = NOTE_IDX[chord.root];
    const rootName = SHARP[idx];
    const out = [];
    const seen = new Set();
    const add = (s) => {
      const k = s.frets.join(',');
      if (seen.has(k) || Math.max(...s.frets.filter((v) => v !== X)) > 15) return;
      seen.add(k); out.push(s);
    };
    const preferido = nome && PREFERIDO[String(nome).trim()];
    if (preferido) { add({ frets: preferido.frets.slice(), barre: preferido.barre, preferido: true }); q.exact = true; }
    const flatName = { 'A#': 'Bb', 'D#': 'Eb', 'G#': 'Ab', 'C#': 'Db', 'F#': 'Gb' }[rootName];
    const open = OPEN[rootName + q.key] || (flatName && OPEN[flatName + q.key]);
    if (open) add({ frets: open.slice(), barre: 0 });
    (EXTRA[rootName + q.key] || []).forEach((f) => add({ frets: f.slice(), barre: 0 }));
    const shapes = [];
    if (E_SHAPE[q.key]) shapes.push(moved(E_SHAPE[q.key], (idx - 4 + 12) % 12));
    if (A_SHAPE[q.key]) shapes.push(moved(A_SHAPE[q.key], (idx - 9 + 12) % 12));
    shapes.sort((a, b) => Math.max(...a.frets.filter((v) => v !== X)) - Math.max(...b.frets.filter((v) => v !== X)));
    shapes.forEach(add);
    // baixo invertido (Bm/A, D/F#): coloca o baixo numa corda grave livre, se couber na mão
    if (chord.bass && NOTE_IDX[chord.bass] !== undefined) {
      const b = NOTE_IDX[chord.bass];
      out.forEach((s) => {
        if (s.preferido) { s.bassOk = true; return; }
        const played = s.frets.filter((v) => v !== X && v > 0);
        const lo = played.length ? Math.min(...played) : 0;
        const hi = played.length ? Math.max(...played) : 3;
        const lowest = s.frets.findIndex((v) => v !== X);
        const opts = [];
        for (const str of [0, 1]) {
          if (str > lowest) break;
          const f = (b - [4, 9][str] + 12) % 12;
          [f, f + 12].forEach((c) => {
            if (c === 0 || (c >= lo - 1 && c <= hi + 1 && Math.max(hi, c) - Math.min(lo || c, c) <= 4)) opts.push({ str, c });
          });
        }
        opts.sort((p, q2) => (p.c === 0 ? 0 : 1) - (q2.c === 0 ? 0 : 1));
        if (opts.length) {
          const { str, c } = opts[0];
          s.frets[str] = c;
          for (let k = 0; k < str; k++) s.frets[k] = X;
          s.bassOk = true;
        }
      });
    }
    return { shapes: out, q };
  }

  function svgFor(shape) {
    const W = 132, H = 150, left = 22, top = 34, gap = 17.5, rowH = 22, rows = 5;
    const played = shape.frets.filter((v) => v !== X && v > 0);
    const maxF = played.length ? Math.max(...played) : 0;
    const minF = played.length ? Math.min(...played) : 0;
    const base = maxF <= rows ? 1 : minF;
    const right = left + gap * 5;
    let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-hidden="true">`;
    s += `<rect x="${left - 6}" y="${top - 2}" width="${right - left + 12}" height="${rowH * rows + 4}" rx="4" fill="#fffaf0"/>`;
    for (let r = 0; r <= rows; r++) {
      const y = top + r * rowH;
      s += `<line x1="${left}" y1="${y}" x2="${right}" y2="${y}" stroke="#0b1218" stroke-width="${r === 0 && base === 1 ? 5 : 1.4}" stroke-linecap="round"/>`;
    }
    for (let i = 0; i < 6; i++) {
      const x = left + i * gap;
      s += `<line x1="${x}" y1="${top}" x2="${x}" y2="${top + rowH * rows}" stroke="#0b1218" stroke-width="${1.1 + (5 - i) * 0.22}"/>`;
    }
    if (base > 1) s += `<text x="${left - 9}" y="${top + rowH * 0.5 + 5}" text-anchor="end" font-size="13" font-weight="800" fill="#0b1218">${base}ª</text>`;
    // pestana
    if (shape.barre && shape.barre >= base) {
      const idxs = shape.frets.map((v, i) => (v === shape.barre ? i : -1)).filter((i) => i >= 0);
      if (idxs.length >= 2) {
        const a = Math.min(...idxs), b = Math.max(...idxs);
        const y = top + (shape.barre - base + 0.5) * rowH;
        s += `<rect x="${left + a * gap - 7}" y="${y - 7}" width="${(b - a) * gap + 14}" height="14" rx="7" fill="#0b1218"/>`;
      }
    }
    shape.frets.forEach((v, i) => {
      const x = left + i * gap;
      if (v === X) {
        s += `<text x="${x}" y="${top - 9}" text-anchor="middle" font-size="13" font-weight="800" fill="#e35d3d">×</text>`;
      } else if (v === 0) {
        s += `<circle cx="${x}" cy="${top - 13}" r="4.6" fill="none" stroke="#0b1218" stroke-width="1.8"/>`;
      } else {
        const y = top + (v - base + 0.5) * rowH;
        const isRoot = i === shape.frets.findIndex((f) => f !== X);
        s += `<circle cx="${x}" cy="${y}" r="7.4" fill="${isRoot ? '#e35d3d' : '#0b1218'}"/>`;
      }
    });
    s += `</svg>`;
    return s;
  }

  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  let pop = null, current = null;

  function close() {
    if (pop) pop.remove();
    pop = null; current = null;
  }

  function render() {
    const { name, chord, shapes, q, i } = current;
    const shape = shapes[i];
    const desc = [chord.root + ' ' + (QUALITY_NAME[q.key] || ''), chord.bass ? 'baixo em ' + chord.bass : ''].filter(Boolean).join(' · ');
    const note = !q.exact ? '<p class="chord-pop-note">forma aproximada</p>' : chord.bass && !shape.bassOk ? `<p class="chord-pop-note">toque o baixo ${esc(chord.bass)} no grave</p>` : '';
    pop.innerHTML = `
      <div class="chord-pop-head">
        <strong class="chord-pop-name">${esc(name)}</strong>
        <button type="button" class="chord-pop-close" aria-label="Fechar">×</button>
      </div>
      <div class="chord-pop-desc">${esc(desc)}</div>
      <div class="chord-pop-diagram">${shape ? svgFor(shape) : '<p class="chord-pop-note">Não tenho o desenho deste acorde.</p>'}</div>
      ${note}
      ${shapes.length > 1 ? `<div class="chord-pop-nav"><button type="button" data-step="-1" aria-label="Posição anterior">◀</button><span>posição ${i + 1} de ${shapes.length}</span><button type="button" data-step="1" aria-label="Próxima posição">▶</button></div>` : ''}`;
  }

  function place(anchor) {
    const r = anchor.getBoundingClientRect();
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    let x = r.left + r.width / 2 - pw / 2;
    let y = r.bottom + 8;
    if (y + ph > vh - 8) y = r.top - ph - 8;
    if (y < 8) y = Math.max(8, (vh - ph) / 2);
    x = Math.max(8, Math.min(x, vw - pw - 8));
    pop.style.left = x + 'px';
    pop.style.top = y + 'px';
  }

  function open(name, anchor) {
    const chord = parse(name);
    if (!chord) return;
    if (current && current.name === name && current.anchor === anchor) { close(); return; }
    close();
    const { shapes, q } = shapesFor(chord, name);
    pop = document.createElement('div');
    pop.className = 'chord-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Acorde ' + name);
    document.body.appendChild(pop);
    current = { name, chord, shapes, q, i: 0, anchor };
    render();
    place(anchor);
  }

  document.addEventListener('click', (e) => {
    const t = e.target;
    if (pop && pop.contains(t)) {
      e.stopPropagation();
      const step = t.closest('[data-step]');
      if (step && current) {
        current.i = (current.i + Number(step.dataset.step) + current.shapes.length) % current.shapes.length;
        render(); place(current.anchor);
      } else if (t.closest('.chord-pop-close')) close();
      return;
    }
    const tap = t.closest && t.closest('.chord-tap');
    if (tap) {
      e.stopPropagation(); // no Modo Palco o toque no acorde não abre/fecha os controles
      e.preventDefault();
      open(tap.dataset.chord || tap.textContent, tap);
      return;
    }
    if (pop) close();
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && pop) close(); });
  window.addEventListener('resize', close);
  document.addEventListener('scroll', (e) => { if (pop && !pop.contains(e.target)) close(); }, true);

  window.CifraChords = { open, close, shapesFor, quality };
})();
