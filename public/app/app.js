(() => {
  const DATA = window.CIFRA_PALCO_DATA;
  const STORAGE_KEY = 'cifrapalco_state_v1';
  const IS_ANDROID_APK = typeof window.AndroidBridge !== 'undefined';
  // Nuvem da banda (ver "NUVEM DA BANDA" no fim do arquivo). Aqui em cima porque
  // saveState() já agenda a sincronia durante a carga inicial.
  // Na versão web o próprio site é a nuvem (mesmo endereço); no APK e no PC, o site da banda.
  const NUVEM_URL = window.CIFRAPALCO_WEB ? location.origin : 'https://srlakes.com.br';
  const NUVEM_KEY = 'cifrapalco_nuvem_v1';
  // Versão web (srlakes.com.br/app, também instalável no iPhone): o index.html dela define CIFRAPALCO_WEB.
  const IS_WEB_APP = !!window.CIFRAPALCO_WEB;
  // Só o programa do PC (página servida pelo server.py) tem o servidor local com /api/sync, /api/nuvem...
  const SERVIDOR_PC = !IS_ANDROID_APK && !IS_WEB_APP && location.protocol.startsWith('http');
  const NUVEM_NO_APARELHO = !SERVIDOR_PC;
  let nuvemOcupada = false;
  let nuvemTimer = null;
  let nuvemUltimoStatus = null;
  // Palco ao vivo (ver "PALCO AO VIVO"): aqui em cima porque renderStageView() já usa na carga
  const PALCO_KEY = 'cifrapalco_palco_v1';
  let wakeLockAtual = null; // versão web: tela acesa no palco
  const blocosAbertos = new Set(); // partes com a cifra completa aberta (tocar na parte abre/fecha)
  let palcoUltimoEnviado = '';
  let palcoUltimoTs = 0;
  let palcoUltimaResposta = null;
  let palcoTick = 0;
  let palcoAvisoForaTs = 0;

  // =========================================================
  // UTILITIES
  // =========================================================
  const uid = (prefix = 'id') => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const deepClone = (obj) => JSON.parse(JSON.stringify(obj));

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatInlineLyrics(text) {
    const safe = escapeHtml(text);
    return safe.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  }

  function formatDateTimePt(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch {
      return iso;
    }
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function isLightColor(hex) {
    if (!hex || hex === 'transparent') return false;
    const clean = hex.replace('#', '');
    if (clean.length !== 6) return false;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62;
  }

  // =========================================================
  // MUSICAL TRANSPOSER
  // Entende a cifra brasileira: 7M, 7(9), m7(b5), °, º, +, 4, 7/9, 7(4/9),
  // sus, add, maj, baixo invertido (A/C#), parênteses e anotações misturadas.
  // =========================================================
  const NOTES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const NOTES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  // Grafia "de músico" para tons sem acidente (C / Am): C#, Eb, F#, G#, Bb
  const NOTES_NEUTRAL = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
  const NOTE_TO_INDEX = {
    C: 0, 'B#': 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, Fb: 4,
    F: 5, 'E#': 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, Cb: 11,
  };
  const FLAT_MAJOR_KEYS = new Set([5, 10, 3, 8, 1]); // F Bb Eb Ab Db
  const SHARP_MAJOR_KEYS = new Set([7, 2, 9, 4, 11, 6]); // G D A E B F#
  const FLAT_MINOR_KEYS = new Set([2, 7, 0, 5, 10, 3]); // Dm Gm Cm Fm Bbm Ebm
  const SHARP_MINOR_KEYS = new Set([4, 11, 6, 1, 8]); // Em Bm F#m C#m G#m

  // Tudo o que pode vir depois da nota: m, maj, 7M, (9), b5, #11, °, +, sus4, add9, 7/9...
  const CHORD_SUFFIX_RE = /^(?:maj|min|dim|aug|sus|add|m|M|[0-9]|[#b+\-°ºøΔ()]|\/(?=[0-9#b+(])|,)*$/;
  // Palavras antes de um "A"/"E" sozinho que indicam que ele é acorde ("FINALIZA NO A")
  const WORDS_BEFORE_CHORD = new Set(['NO', 'NUM', 'EM', 'DE', 'DO', 'PRO', 'PRA', 'PARA', 'ACORDE', 'TOM', 'ON', 'IN']);

  function transposeSingleNote(note, semitones, table = NOTES_SHARP) {
    const idx = NOTE_TO_INDEX[note];
    if (idx === undefined) return note;
    return table[(idx + semitones + 120) % 12];
  }

  function parseChordCore(core) {
    const m = /^([A-G])(#|b)?(.*)$/.exec(core);
    if (!m) return null;
    const root = m[1] + (m[2] || '');
    let suffix = m[3];
    let bass = '';
    const bm = /\/([A-G](?:#|b)?)$/.exec(suffix);
    if (bm) {
      bass = bm[1];
      suffix = suffix.slice(0, bm.index);
    }
    if (suffix === 'M') return null; // "EM", "AM"... são palavras, não acordes
    if (!CHORD_SUFFIX_RE.test(suffix)) return null;
    let depth = 0;
    for (const ch of suffix) {
      if (ch === '(') depth += 1;
      else if (ch === ')') { depth -= 1; if (depth < 0) return null; }
    }
    if (depth !== 0) return null;
    return { root, suffix, bass };
  }

  // Separa pontuação em volta do acorde: "(Bm", "A)", "[C]", "G," -> mantém "Dm7(9)" inteiro
  function splitChordToken(tok) {
    let lead = '';
    let core = tok;
    let trail = '';
    while (core && '([{|'.includes(core[0])) { lead += core[0]; core = core.slice(1); }
    while (core) {
      const last = core[core.length - 1];
      if (']}|,.:;!?'.includes(last)) { trail = last + trail; core = core.slice(0, -1); continue; }
      if (last === ')' && (core.match(/\)/g) || []).length > (core.match(/\(/g) || []).length) {
        trail = last + trail; core = core.slice(0, -1); continue;
      }
      break;
    }
    return { lead, core, trail, chord: parseChordCore(core) };
  }

  const startsLowercase = (word) => !!word && /^[a-zà-ÿ]/.test(word);
  const bareWord = (tok) => (tok || '').replace(/[^A-Za-zÀ-ÿ]/g, '').toUpperCase();

  // Decide quais palavras de uma linha são acordes de verdade
  function analyzeChordLine(line) {
    const parts = line.split(/(\s+)/);
    const words = [];
    parts.forEach((p, i) => { if (p && !/^\s+$/.test(p)) words.push({ i, ...splitChordToken(p), raw: p }); });

    // Conta palavras de anotação, ignorando rótulos ("INTRO:") e comentários entre parênteses
    let chordCount = 0;
    let proseCount = 0;
    let parenDepth = 0;
    words.forEach((w) => {
      parenDepth += (w.lead.match(/\(/g) || []).length;
      if (w.chord) chordCount += 1;
      else if (parenDepth === 0 && !w.trail.includes(':') && /[A-Za-zÀ-ÿ]{2,}/.test(w.core) && !/^\d+[xX]$/.test(w.core)) proseCount += 1;
      parenDepth = Math.max(0, parenDepth - (w.trail.match(/\)/g) || []).length);
    });
    const isChordLine = chordCount > 0 && chordCount >= proseCount;

    words.forEach((w, k) => {
      if (!w.chord) return;
      const { root, suffix, bass } = w.chord;
      const next = words[k + 1];
      const prev = words[k - 1];
      const nextStartsLower = next && !next.lead && startsLowercase(next.core);
      const isBareAE = !suffix && !bass && (root === 'A' || root === 'E');
      // "E aí", "A banda", "Em seguida": português, não acorde
      if ((isBareAE || (root === 'E' && suffix === 'm' && !bass)) && nextStartsLower) { w.chord = null; return; }
      // Em linha de anotação ("VOLTA A CANTAR"), "A"/"E" sozinho só é acorde depois de "NO", "EM"...
      if (!isChordLine && isBareAE && !(prev && WORDS_BEFORE_CHORD.has(bareWord(prev.raw)))) w.chord = null;
    });
    return { parts, words };
  }

  function transposeChordText(text, semitones, opts = {}) {
    if (!text || !semitones) return text;
    const table = opts.table || (semitones < 0 ? NOTES_FLAT : NOTES_SHARP);
    const preserveColumns = !!opts.preserveColumns;
    return text.split('\n').map((line) => {
      const { parts, words } = analyzeChordLine(line);
      words.forEach((w) => {
        if (!w.chord) return;
        const { root, suffix, bass } = w.chord;
        const newCore = transposeSingleNote(root, semitones, table) + suffix + (bass ? '/' + transposeSingleNote(bass, semitones, table) : '');
        parts[w.i] = w.lead + newCore + w.trail;
      });
      if (!preserveColumns) return parts.join('');
      // Mantém cada acorde na mesma coluna (cifra alinhada em cima da letra)
      let out = '';
      let drift = 0;
      const original = line.split(/(\s+)/);
      parts.forEach((p, i) => {
        if (/^\s+$/.test(p) && i > 0 && i < parts.length - 1) {
          let ws = p;
          if (drift > 0) { const cut = Math.min(drift, ws.length - 1); ws = ws.slice(cut); drift -= cut; }
          else if (drift < 0) { ws += ' '.repeat(-drift); drift = 0; }
          out += ws;
        } else {
          drift += p.length - (original[i] || '').length;
          out += p;
        }
      });
      return out;
    }).join('\n');
  }

  // Linha de cifra em HTML com cada acorde clicável (abre o desenho do acorde: chord-diagrams.js)
  function chordLineHtml(line) {
    const { parts, words } = analyzeChordLine(line);
    const chordAt = new Map(words.filter((w) => w.chord).map((w) => [w.i, w]));
    return parts.map((p, i) => {
      const w = chordAt.get(i);
      if (!w) return escapeHtml(p);
      return `${escapeHtml(w.lead)}<span class="chord-tap" data-chord="${escapeHtml(w.core)}">${escapeHtml(w.core)}</span>${escapeHtml(w.trail)}`;
    }).join('');
  }

  function findFirstChord(text) {
    for (const line of String(text || '').split('\n')) {
      const hit = analyzeChordLine(line).words.find((w) => w.chord);
      if (hit) return hit.chord;
    }
    return null;
  }

  // Escolhe sustenidos ou bemóis pelo tom de destino (G +1 vira Ab, não G#)
  function chooseNoteTable(keyChord, semitones) {
    if (!keyChord || NOTE_TO_INDEX[keyChord.root] === undefined) return semitones < 0 ? NOTES_FLAT : NOTES_SHARP;
    const idx = (NOTE_TO_INDEX[keyChord.root] + semitones + 120) % 12;
    const minor = /^(m(?!aj)|min|-)/.test(keyChord.suffix);
    if (minor) return FLAT_MINOR_KEYS.has(idx) ? NOTES_FLAT : SHARP_MINOR_KEYS.has(idx) ? NOTES_SHARP : NOTES_NEUTRAL;
    return FLAT_MAJOR_KEYS.has(idx) ? NOTES_FLAT : SHARP_MAJOR_KEYS.has(idx) ? NOTES_SHARP : NOTES_NEUTRAL;
  }

  function transposeSong(song, semitones) {
    let keyChord = findFirstChord(song.key);
    if (!keyChord) {
      for (const b of song.blocks || []) { keyChord = findFirstChord(b.chords); if (keyChord) break; }
    }
    const table = chooseNoteTable(keyChord, semitones);
    if (song.key) song.key = transposeChordText(song.key, semitones, { table });
    (song.blocks || []).forEach((b) => {
      b.chords = transposeChordText(b.chords, semitones, { table, preserveColumns: !!b.interleaved });
    });
  }

  // =========================================================
  // STATE & OFFLINE PERSISTENCE (LocalStorage + Android Internal Storage)
  // =========================================================
  function readRawPersisted() {
    if (IS_ANDROID_APK) {
      try {
        const nativeRaw = window.AndroidBridge.loadOfflineData();
        if (nativeRaw && nativeRaw.trim().startsWith('{')) return nativeRaw;
      } catch (err) {
        console.warn('Android loadOfflineData falhou:', err);
      }
    }
    try {
      return localStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  }

  function loadState() {
    const defaultWifi = {
      onlyOnWifi: true,
      serverHost: '',
      lastSyncAt: null,
      lastSyncFrom: null,
    };
    const defaultPedal = {
      ...deepClone(DATA.DEFAULT_PEDAL),
      volumeKeys: false,
    };

    try {
      const raw = readRawPersisted();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.songs) && Array.isArray(parsed.setlists)) {
          return {
            songs: parsed.songs,
            setlists: parsed.setlists,
            pedal: { ...defaultPedal, ...(parsed.pedal || {}) },
            wifi: { ...defaultWifi, ...(parsed.wifi || {}) },
            activeView: parsed.activeView || (IS_ANDROID_APK ? 'stage' : 'editor'),
            activeSongId: parsed.activeSongId || parsed.songs[0]?.id || null,
            activeSetlistId: parsed.activeSetlistId || parsed.setlists[0]?.id || null,
            stageSongIndex: 0,
            stageTheme: parsed.stageTheme || 'light',
            stageCols: parsed.stageCols || 1,
            stageAutoFit: parsed.stageAutoFit !== false,
            stageFontScale: parsed.stageFontScale || (IS_ANDROID_APK ? 1.0 : 1.05),
            previewTheme: parsed.previewTheme || 'light',
            sheetFont: parsed.sheetFont || 'nunito',
            dataSavedAt: parsed.dataSavedAt || null,
            loadedFromDefaults: false,
          };
        }
      }
    } catch (err) {
      console.warn('Falha ao carregar estado salvo:', err);
    }

    return {
      songs: deepClone(DATA.DEFAULT_SONGS),
      setlists: deepClone(DATA.DEFAULT_SETLISTS),
      pedal: defaultPedal,
      wifi: defaultWifi,
      activeView: IS_ANDROID_APK ? 'stage' : 'editor',
      activeSongId: DATA.DEFAULT_SONGS[0].id,
      activeSetlistId: DATA.DEFAULT_SETLISTS[0].id,
      stageSongIndex: 0,
      stageTheme: 'light',
      stageCols: 1,
      stageAutoFit: true,
      stageFontScale: IS_ANDROID_APK ? 1.0 : 1.05,
      previewTheme: 'light',
      sheetFont: 'nunito',
      // Nada salvo neste navegador: são só os exemplos. Nunca devem apagar o repertório do PC.
      dataSavedAt: null,
      loadedFromDefaults: true,
    };
  }

  let state = loadState();
  let pcReconciled = false;
  let autoScrollRaf = null;
  let isAutoScrolling = false;
  let learningAction = null;
  let midiAccess = null;
  let pcPublishTimer = null;
  let isMobileSim = false;
  let lastNonStageView = IS_ANDROID_APK ? 'setlist' : 'editor';
  let stageHudTimer = null;
  let stageSwipeConsumed = false;
  let activeColorPopoverCtx = null;

  function serializeState() {
    return JSON.stringify({
      songs: state.songs,
      setlists: state.setlists,
      pedal: state.pedal,
      wifi: state.wifi,
      activeView: state.activeView,
      activeSongId: state.activeSongId,
      activeSetlistId: state.activeSetlistId,
      stageTheme: state.stageTheme,
      stageCols: state.stageCols,
      stageAutoFit: state.stageAutoFit,
      stageFontScale: state.stageFontScale,
      previewTheme: state.previewTheme,
      sheetFont: state.sheetFont,
      dataSavedAt: state.dataSavedAt,
    });
  }

  // skipServerPublish = true para mudanças só de tela (aba, tema, zoom).
  // Sem ele, é edição de verdade: marca a hora para saber qual repertório é o mais novo.
  function saveState(skipServerPublish = false) {
    if (!skipServerPublish) {
      state.dataSavedAt = new Date().toISOString();
      state.loadedFromDefaults = false;
    }
    const json = serializeState();
    try {
      localStorage.setItem(STORAGE_KEY, json);
    } catch (err) {
      console.warn('Erro localStorage:', err);
    }
    if (IS_ANDROID_APK) {
      try {
        window.AndroidBridge.saveOfflineData(json);
      } catch (err) {
        console.warn('Erro AndroidBridge.saveOfflineData:', err);
      }
    } else if (!skipServerPublish && SERVIDOR_PC) {
      schedulePcPublish();
    }
    // Celular conectado à nuvem: manda a edição quando ela sossegar
    if (!skipServerPublish && NUVEM_NO_APARELHO && nuvemCfg().chave) agendarNuvemAparelho(10000);
    updateOfflineStrip();
  }

  function schedulePcPublish() {
    clearTimeout(pcPublishTimer);
    pcPublishTimer = setTimeout(() => { pcPublishTimer = null; publishToPcWifiServer(true); }, 450);
  }

  // ---- Sincronia com o arquivo do PC (que o Claude/MCP também pode alterar) ----
  // pcServerStamp: versão do cifrapalco-db.json que este navegador conhece.
  // pcSyncedSnapshot: como estava o repertório nessa versão (base para juntar mudanças).
  let pcServerStamp = null;
  let pcSyncedSnapshot = null;
  let pcPublishing = false;
  let pcAppVersion = null; // versão dos arquivos do programa quando esta janela abriu
  let pendingRemoteRender = false;

  function rememberServerVersion(stamp, songs, setlists) {
    pcServerStamp = stamp || null;
    pcSyncedSnapshot = { songs: deepClone(songs || []), setlists: deepClone(setlists || []) };
  }

  // Junta 3 versões por id: a base (último sincronizado), a deste navegador e a do arquivo.
  // Quem mudou leva; se os dois mudaram a mesma música, fica a deste navegador.
  function mergeById(baseArr, localArr, remoteArr, remoteNewAtStart) {
    const enc = (x) => JSON.stringify(x);
    const base = new Map((baseArr || []).map((x) => [x.id, enc(x)]));
    const remote = new Map((remoteArr || []).map((x) => [x.id, x]));
    const localIds = new Set((localArr || []).map((x) => x.id));
    const kept = [];
    const conflicts = [];
    for (const item of localArr || []) {
      const b = base.get(item.id);
      const r = remote.get(item.id);
      if (b === undefined) { kept.push(item); continue; }
      const localChanged = enc(item) !== b;
      if (!r) { if (localChanged) kept.push(item); continue; }
      if (!localChanged) kept.push(r);
      else { kept.push(item); if (enc(r) !== b) conflicts.push(item); }
    }
    const arrived = [];
    const added = [];
    for (const r of remoteArr || []) {
      if (localIds.has(r.id)) continue;
      const b = base.get(r.id);
      if (b === undefined) { arrived.push(r); added.push(r); } else if (enc(r) !== b) arrived.push(r);
    }
    return { items: remoteNewAtStart ? [...arrived, ...kept] : [...kept, ...arrived], conflicts, added };
  }

  function refreshViewsSafely() {
    if (state.activeView === 'stage') return; // no palco não mexe na tela; aparece na próxima troca
    const isTyping = () => {
      const el = document.activeElement;
      return !!el && el !== document.body && el.matches('input, textarea, select');
    };
    if (!isTyping()) { switchView(state.activeView); return; }
    if (state.activeView === 'editor') renderEditorLibrary();
    if (pendingRemoteRender) return;
    pendingRemoteRender = true;
    const onFocusOut = () => setTimeout(() => {
      if (isTyping()) return; // foi para outro campo: espera terminar
      document.removeEventListener('focusout', onFocusOut);
      pendingRemoteRender = false;
      switchView(state.activeView);
    }, 200);
    document.addEventListener('focusout', onFocusOut);
  }

  function absorbServerData(db) {
    if (!db || !Array.isArray(db.songs) || !Array.isArray(db.setlists)) return;
    const base = pcSyncedSnapshot || { songs: [], setlists: [] };
    const songsM = mergeById(base.songs, state.songs, db.songs, true);
    const setsM = mergeById(base.setlists, state.setlists, db.setlists, false);
    rememberServerVersion(db.dataSavedAt, db.songs, db.setlists);
    state.songs = songsM.items;
    state.setlists = setsM.items;
    if (!state.songs.some((s) => s.id === state.activeSongId)) state.activeSongId = state.songs[0]?.id || null;
    if (!state.setlists.some((s) => s.id === state.activeSetlistId)) state.activeSetlistId = state.setlists[0]?.id || null;
    const sameAsServer = JSON.stringify(state.songs) === JSON.stringify(db.songs)
      && JSON.stringify(state.setlists) === JSON.stringify(db.setlists);
    if (sameAsServer) {
      state.dataSavedAt = db.dataSavedAt || state.dataSavedAt;
      saveState(true);
    } else {
      saveState(); // tinha mudança deste navegador também: grava a versão juntada
    }
    refreshViewsSafely();
    const titles = songsM.added.map((s) => s.title).filter(Boolean);
    let msg = titles.length
      ? `Música nova no repertório: ${titles.slice(0, 3).join(', ')}${titles.length > 3 ? '…' : ''}`
      : 'Repertório atualizado (mudança feita fora deste navegador).';
    const both = [...songsM.conflicts.map((s) => s.title), ...setsM.conflicts.map((s) => s.name)].filter(Boolean);
    if (both.length) msg += ` · Mantive a sua versão de: ${both.join(', ')}`;
    showToast(msg);
  }

  async function pollPcServerForChanges() {
    if (!SERVIDOR_PC) return;
    if (!pcReconciled || pcPublishing || pcPublishTimer || document.visibilityState !== 'visible') return;
    let ver;
    try {
      const res = await fetch('/api/version', { cache: 'no-store' });
      if (!res.ok) return;
      ver = await res.json();
    } catch {
      return;
    }
    // Programa atualizado no PC (arquivos novos): recarrega sozinho quando for seguro
    if (ver && ver.appVersion) {
      if (!pcAppVersion) pcAppVersion = ver.appVersion;
      else if (ver.appVersion !== pcAppVersion && window.cifrapalcoVersaoNova) window.cifrapalcoVersaoNova();
    }
    const remoteStamp = ver && ver.dataSavedAt;
    if (!remoteStamp || remoteStamp === pcServerStamp) return;
    let db;
    try {
      const res = await fetch('/api/sync', { cache: 'no-store' });
      if (!res.ok) return;
      db = await res.json();
    } catch {
      return;
    }
    if (!db || !db.ok || pcPublishing || pcPublishTimer) return;
    if (db.dataSavedAt === state.dataSavedAt) { rememberServerVersion(db.dataSavedAt, db.songs, db.setlists); return; }
    absorbServerData(db);
  }

  async function publishToPcWifiServer(silent = false) {
    if (!SERVIDOR_PC) return;
    if (!pcReconciled) return; // ainda comparando com o arquivo do PC: não sobrescrever nada
    if (pcPublishing) { schedulePcPublish(); return; }
    pcPublishing = true;
    const sentStamp = state.dataSavedAt;
    const sentSongs = deepClone(state.songs);
    const sentSetlists = deepClone(state.setlists);
    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          songs: sentSongs,
          setlists: sentSetlists,
          pedal: state.pedal,
          activeSetlistId: state.activeSetlistId,
          sheetFont: state.sheetFont,
          dataSavedAt: sentStamp,
          baseSavedAt: pcServerStamp,
        }),
      });
      if (res.status === 409) {
        // O arquivo mudou por fora (ex.: música nova pelo Claude): junta e grava de novo
        const current = await res.json();
        pcPublishing = false;
        absorbServerData(current);
        return;
      }
      if (res.ok) {
        const data = await res.json();
        rememberServerVersion(sentStamp, sentSongs, sentSetlists);
        if (!silent) showToast(`Publicado no Wi-Fi (${data.songCount} músicas)!`);
        refreshPcWifiInfo();
      }
    } catch {
      if (!silent) showToast('Abra pelo Abrir-CifraPalco-PC.bat para ativar o servidor Wi-Fi.');
    } finally {
      pcPublishing = false;
    }
  }

  const getSong = (id) => state.songs.find((s) => s.id === id);
  const getActiveSong = () => getSong(state.activeSongId) || state.songs[0] || null;
  const getActiveSetlist = () => state.setlists.find((s) => s.id === state.activeSetlistId) || state.setlists[0] || null;

  function getPlayableStageSongs() {
    const setlist = getActiveSetlist();
    if (!setlist) return state.songs.map((s, idx) => ({ song: s, num: idx + 1, itemId: s.id }));
    const list = [];
    let num = 1;
    for (const item of setlist.items) {
      if (item.type === 'song') {
        const song = getSong(item.songId);
        if (song) list.push({ song, num: num++, itemId: item.id });
      }
    }
    return list;
  }

  // =========================================================
  // WI-FI ONLY SYNC ENGINE (Android Native + Web Fallback)
  // =========================================================
  function getNetworkStatusInfo() {
    if (IS_ANDROID_APK && typeof window.AndroidBridge.getNetworkStatus === 'function') {
      try {
        return JSON.parse(window.AndroidBridge.getNetworkStatus());
      } catch {}
    }
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    const online = navigator.onLine;
    const type = conn?.type || '';
    if (!online) {
      return { connected: false, onWifi: false, onCellular: false, typeLabel: 'Offline (Modo Palco)' };
    }
    if (type === 'cellular') {
      return { connected: true, onWifi: false, onCellular: true, typeLabel: 'Dados Móveis (4G/5G)' };
    }
    return {
      connected: true,
      onWifi: true,
      onCellular: false,
      typeLabel: type === 'wifi' ? 'Wi-Fi Conectado' : 'Rede Local / Wi-Fi',
    };
  }

  function updateOfflineStrip() {
    const strip = document.getElementById('offlineStrip');
    const badge = document.getElementById('offlineStripBadge');
    const meta = document.getElementById('offlineStripMeta');
    const net = getNetworkStatusInfo();

    const showStrip = IS_ANDROID_APK || isMobileSim || window.innerWidth <= 820 || !net.connected;
    strip.hidden = !showStrip;

    badge.textContent = `Offline: ${state.songs.length} músicas`;
    if (IS_ANDROID_APK && autoSyncStatus && autoSyncStatus.connected) {
      meta.textContent = `Ligado ao PC • atualiza sozinho${state.wifi.lastSyncAt ? ` • último ${formatDateTimePt(state.wifi.lastSyncAt)}` : ''}`;
    } else if (state.wifi.lastSyncAt) {
      meta.textContent = `Atualizado Wi-Fi em ${formatDateTimePt(state.wifi.lastSyncAt)} • ${net.typeLabel}`;
    } else {
      meta.textContent = `Salvo no aparelho • ${net.typeLabel}`;
    }

    const dot = document.getElementById('wifiStatusDot');
    if (dot) {
      dot.className = 'status-dot ' + (net.onWifi ? 'status-dot--ready' : net.onCellular ? 'status-dot--warn' : '');
    }
  }

  async function refreshPcWifiInfo() {
    const urlEl = document.getElementById('pcWifiUrlDisplay');
    const apkEl = document.getElementById('pcApkUrlDisplay');
    const apkBox = document.getElementById('pcApkBox');
    if (!urlEl) return;

    if (!SERVIDOR_PC) {
      document.getElementById('wifiHostPanel').style.display = (IS_ANDROID_APK || IS_WEB_APP) ? 'none' : '';
      urlEl.textContent = 'Execute Abrir-CifraPalco-PC.bat para gerar o endereço Wi-Fi';
      if (apkBox) apkBox.style.display = 'none';
      return;
    }

    try {
      const res = await fetch('/api/info');
      const info = await res.json();
      urlEl.textContent = info.url || location.origin;
      if (info.apkReady && info.apkUrl) {
        apkEl.textContent = info.apkUrl;
        apkBox.style.display = 'flex';
        apkBox.dataset.apkUrl = info.apkUrl;
      } else {
        apkBox.style.display = 'none';
      }
    } catch {
      urlEl.textContent = location.origin;
      if (apkBox) apkBox.style.display = 'none';
    }
  }

  function refreshWifiModalUI() {
    const net = getNetworkStatusInfo();
    const badge = document.getElementById('wifiNetworkBadge');
    const lastLabel = document.getElementById('wifiLastSyncLabel');

    badge.className = 'wifi-pill ' + (net.onWifi ? 'wifi-pill--ok' : net.onCellular ? 'wifi-pill--blocked' : 'wifi-pill--offline');
    if (net.onWifi) {
      badge.textContent = net.typeLabel;
    } else if (net.onCellular) {
      badge.textContent = `⛔ ${net.typeLabel} — Bloqueado pelo modo Só Wi-Fi`;
    } else {
      badge.textContent = `✈ ${net.typeLabel}`;
    }

    lastLabel.textContent = state.wifi.lastSyncAt
      ? `Última atualização via Wi-Fi: ${formatDateTimePt(state.wifi.lastSyncAt)} (${state.songs.length} músicas e ${state.setlists.length} repertórios salvos no aparelho).`
      : `${state.songs.length} músicas e ${state.setlists.length} repertórios salvos localmente no aparelho.`;

    document.getElementById('wifiOnlyToggle').checked = state.wifi.onlyOnWifi !== false;
    document.getElementById('wifiServerHostInput').value = state.wifi.serverHost || '';
    document.getElementById('wifiHostPanel').style.display = IS_ANDROID_APK ? 'none' : '';
    refreshPcWifiInfo();
  }

  function applySyncedPayload(payload, sourceHost) {
    if (!Array.isArray(payload.songs) || !Array.isArray(payload.setlists)) {
      throw new Error('Dados recebidos do PC estão incompletos.');
    }
    state.songs = payload.songs;
    state.setlists = payload.setlists;
    if (payload.pedal) {
      state.pedal = { ...state.pedal, ...payload.pedal };
    }
    if (payload.sheetFont) {
      state.sheetFont = payload.sheetFont;
    }
    if (payload.activeSetlistId && state.setlists.some((s) => s.id === payload.activeSetlistId)) {
      state.activeSetlistId = payload.activeSetlistId;
    } else {
      state.activeSetlistId = state.setlists[0]?.id || null;
    }
    state.activeSongId = state.songs[0]?.id || null;
    state.stageSongIndex = 0;
    state.dataSavedAt = payload.dataSavedAt || state.dataSavedAt || null;
    state.loadedFromDefaults = false;
    state.wifi.lastSyncedStamp = payload.dataSavedAt || null;
    state.wifi.lastSyncAt = new Date().toISOString();
    if (sourceHost) state.wifi.serverHost = sourceHost;
    saveState(true);
    refreshWifiModalUI();
    switchView(state.activeView);
  }

  async function triggerWifiSync() {
    const feedback = document.getElementById('wifiSyncFeedback');
    const btn = document.getElementById('btnSyncNowWifi');
    const hostInput = (document.getElementById('wifiServerHostInput').value || '').trim();
    const wifiOnly = state.wifi.onlyOnWifi !== false;

    state.wifi.serverHost = hostInput;
    saveState(true);
    startPhoneAutoSync(); // a atualização automática passa a usar o mesmo endereço

    feedback.classList.remove('error');

    // Enforce Wi-Fi Only check
    const net = getNetworkStatusInfo();
    if (wifiOnly && !net.onWifi) {
      feedback.classList.add('error');
      feedback.textContent = net.onCellular
        ? '⛔ Bloqueado: você está nos Dados Móveis (4G/5G). Conecte no Wi-Fi para atualizar — seu repertório offline continua salvo!'
        : '⛔ Sem conexão Wi-Fi. Conecte ao Wi-Fi do computador para atualizar — seu repertório offline continua pronto para tocar.';
      return;
    }

    btn.disabled = true;
    btn.textContent = 'Buscando PC...';
    feedback.textContent = 'Procurando computador CifraPalco na sua rede Wi-Fi...';

    // Native Android APK Wi-Fi Discovery + Wi-Fi-Bound HTTP Sync
    if (IS_ANDROID_APK && typeof window.AndroidBridge.discoverAndSyncWifi === 'function') {
      try {
        window.AndroidBridge.discoverAndSyncWifi(hostInput, wifiOnly);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = '↻ Atualizar Wi-Fi';
        feedback.classList.add('error');
        feedback.textContent = 'Erro ao iniciar sincronização Wi-Fi: ' + err.message;
      }
      return;
    }

    // Browser fallback (e.g. phone browser or PC simulation)
    try {
      let targetBase = hostInput;
      if (!targetBase) {
        targetBase = location.origin;
      } else if (!targetBase.startsWith('http')) {
        targetBase = 'http://' + targetBase;
      }
      targetBase = targetBase.replace(/\/+$/, '');

      const res = await fetch(`${targetBase}/api/sync`, { cache: 'no-store' });
      const data = await res.json();
      if (!data.ok) {
        throw new Error(data.message || 'Nenhuma atualização publicada no PC ainda.');
      }
      applySyncedPayload(data, hostInput);
      feedback.textContent = `✓ Atualizado pelo Wi-Fi! ${data.songs.length} músicas e ${data.setlists.length} repertórios salvos offline.`;
      showToast('Repertório atualizado pelo Wi-Fi e salvo offline!');
    } catch (err) {
      feedback.classList.add('error');
      feedback.textContent = `Não foi possível conectar (${err.message}). Verifique se o CifraPalco está aberto no PC e no mesmo Wi-Fi.`;
    } finally {
      btn.disabled = false;
      btn.textContent = '↻ Atualizar Wi-Fi';
    }
  }

  // Native Android callback after background Wi-Fi sync finishes
  window.onAndroidSyncResult = (jsonStr) => {
    const feedback = document.getElementById('wifiSyncFeedback');
    const btn = document.getElementById('btnSyncNowWifi');
    btn.disabled = false;
    btn.textContent = '↻ Atualizar Wi-Fi';
    try {
      const result = JSON.parse(jsonStr);
      if (!result.ok) {
        feedback.classList.add('error');
        feedback.textContent = result.error || 'Falha na sincronização Wi-Fi.';
        refreshWifiModalUI();
        return;
      }
      applySyncedPayload(result.payload, result.host || state.wifi.serverHost);
      feedback.classList.remove('error');
      feedback.textContent = `✓ Atualizado pelo Wi-Fi (${result.host})! ${state.songs.length} músicas salvas offline no aparelho.`;
      showToast(`Sincronizado! ${state.songs.length} músicas salvas offline.`);
    } catch (err) {
      feedback.classList.add('error');
      feedback.textContent = 'Erro ao ler dados recebidos: ' + err.message;
    }
  };

  // =========================================================
  // CELULAR: RECEBE SOZINHO DO PC PELO WI-FI
  // Músicas, repertórios (inclusive a ordem do show) e o próprio app.
  // =========================================================
  let autoSyncStatus = null;
  let pendingAppReload = false;
  let pendingPcPayload = null;

  // Editou algo no celular desde a última vez que recebeu do PC?
  function phoneHasLocalEdits() {
    const synced = state.wifi.lastSyncedStamp;
    return !!synced && !!state.dataSavedAt && state.dataSavedAt !== synced;
  }

  function applyAutoSyncPayload(payload) {
    const inStage = state.activeView === 'stage';
    const playableBefore = getPlayableStageSongs();
    const currentItemId = inStage ? (playableBefore[state.stageSongIndex] || {}).itemId : null;
    const currentSongJson = inStage ? JSON.stringify((playableBefore[state.stageSongIndex] || {}).song || null) : '';
    const canvas = document.getElementById('stageCanvas');
    const scrollTop = canvas ? canvas.scrollTop : 0;

    state.songs = payload.songs;
    state.setlists = payload.setlists;
    if (payload.sheetFont) state.sheetFont = payload.sheetFont;
    // O pedal continua o do celular (cada aparelho tem o seu).
    if (!state.setlists.some((s) => s.id === state.activeSetlistId)) {
      state.activeSetlistId = payload.activeSetlistId && state.setlists.some((s) => s.id === payload.activeSetlistId)
        ? payload.activeSetlistId : (state.setlists[0]?.id || null);
    }
    if (!state.songs.some((s) => s.id === state.activeSongId)) state.activeSongId = state.songs[0]?.id || null;
    state.dataSavedAt = payload.dataSavedAt || state.dataSavedAt;
    state.loadedFromDefaults = false;
    state.wifi.lastSyncedStamp = payload.dataSavedAt || null;
    state.wifi.lastSyncAt = new Date().toISOString();
    pendingPcPayload = null;

    if (inStage) {
      // No palco: continua na MESMA música (mesmo se a ordem mudou) e no mesmo ponto da folha
      const playable = getPlayableStageSongs();
      const idx = currentItemId ? playable.findIndex((p) => p.itemId === currentItemId) : -1;
      if (idx >= 0) state.stageSongIndex = idx;
      else state.stageSongIndex = Math.min(state.stageSongIndex, Math.max(0, playable.length - 1));
      saveState(true);
      const sameSong = idx >= 0 && JSON.stringify(playable[idx].song) === currentSongJson;
      renderStageView();
      if (sameSong && canvas) requestAnimationFrame(() => { canvas.scrollTop = scrollTop; });
    } else {
      saveState(true);
      const el = document.activeElement;
      const typing = !!el && el !== document.body && el.matches('input, textarea, select');
      if (!typing) switchView(state.activeView);
    }
    updateOfflineStrip();
  }

  window.onAndroidAutoSync = (jsonStr) => {
    let result;
    try { result = JSON.parse(jsonStr); } catch { return; }
    const payload = result && result.payload;
    if (!payload || !Array.isArray(payload.songs) || !Array.isArray(payload.setlists)) return;
    if (payload.dataSavedAt && payload.dataSavedAt === state.dataSavedAt) return; // já está igual
    if (phoneHasLocalEdits()) {
      pendingPcPayload = payload;
      showToast('Tem novidade no PC, mas você editou no celular. Toque em "Atualizar Wi-Fi" para receber.');
      return;
    }
    const before = JSON.stringify([state.songs, state.setlists]);
    applyAutoSyncPayload(payload);
    if (before !== JSON.stringify([state.songs, state.setlists])) showToast('Repertório atualizado pelo PC ✓');
  };

  window.onAndroidAutoSyncStatus = (jsonStr) => {
    try { autoSyncStatus = JSON.parse(jsonStr); } catch { autoSyncStatus = null; }
    updateOfflineStrip();
  };

  // Versão nova do programa: troca sozinha, mas nunca no Modo Palco, digitando ou com uma janela aberta.
  // Celular (APK): o Android já baixou os arquivos novos. PC e versão web: recarrega a página.
  function tryApplyAppUpdate() {
    if (!pendingAppReload) return;
    if (IS_ANDROID_APK && typeof window.AndroidBridge.reloadApp !== 'function') return;
    if (state.activeView === 'stage') return; // nunca troca o app no meio do palco
    const el = document.activeElement;
    const digitando = el && el !== document.body && el.matches('input, textarea, select');
    const janelaAberta = !!document.querySelector('dialog[open]');
    if (digitando || janelaAberta) {
      setTimeout(tryApplyAppUpdate, 3000);
      return;
    }
    pendingAppReload = false;
    saveState(true);
    showToast('Atualizando o programa com a versão nova…');
    setTimeout(() => {
      if (IS_ANDROID_APK) window.AndroidBridge.reloadApp();
      else location.reload();
    }, 1200);
  }

  // PC e versão web avisam por aqui quando há versão nova do programa
  window.cifrapalcoVersaoNova = () => {
    if (pendingAppReload) return;
    pendingAppReload = true;
    if (state.activeView === 'stage') {
      showToast('Versão nova do programa. Ela entra quando você sair do Modo Palco.');
      return;
    }
    tryApplyAppUpdate();
  };

  window.onAndroidAppUpdate = () => {
    pendingAppReload = true;
    if (state.activeView === 'stage') {
      showToast('Versão nova do app baixada. Ela entra quando você sair do Modo Palco.');
      return;
    }
    tryApplyAppUpdate();
  };

  function startPhoneAutoSync() {
    if (!IS_ANDROID_APK || typeof window.AndroidBridge.startAutoSync !== 'function') return;
    try {
      window.AndroidBridge.startAutoSync(state.wifi.serverHost || '', state.wifi.onlyOnWifi !== false);
    } catch (err) {
      console.warn('Atualização automática indisponível:', err);
    }
  }

  // =========================================================
  // FOLHA DE CIFRA (PRÉVIA, PALCO E IMPRESSÃO)
  // =========================================================
  function sheetHex(value) {
    return typeof value === 'string' && /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value) ? value : '';
  }

  function normalizeLineSpacing(value) {
    const percent = Number(value) || 100;
    return Math.min(180, Math.max(80, Math.round(percent / 10) * 10));
  }

  function renderSheetPaper(song, containerEl, theme = 'light', scale = 1) {
    if (!containerEl) return;
    containerEl.setAttribute('data-paper-theme', theme);
    containerEl.setAttribute('data-sheet-font', state.sheetFont || 'nunito');
    containerEl.style.setProperty('--sheet-scale', String(scale));

    if (!song) {
      containerEl.innerHTML = `<div class="empty-state">Selecione ou crie uma música para visualizar aqui.</div>`;
      return;
    }

    const blocksHtml = song.blocks.map((block) => {
      const cScale = ((block.chordSize || 100) / 100).toFixed(2);
      const lScale = ((block.lyricSize || 100) / 100).toFixed(2);
      const chordBg = sheetHex(block.chordBg);
      const chordText = sheetHex(block.chordText);
      const blockVars = [
        `--blk-chord-scale:${cScale}`,
        `--blk-lyric-scale:${lScale}`,
        `--blk-line-spacing:${normalizeLineSpacing(block.lineSpacing) / 100}`,
      ];
      if (chordBg) blockVars.push(`--blk-accent:${chordBg}`);
      if (!chordBg && chordText) blockVars.push(`--blk-chord-ink:${chordText}`);

      const lyricBg = sheetHex(block.lyricBg);
      const lyricColor = sheetHex(block.lyricColor);
      const lyricSpanParts = [];
      if (lyricBg) lyricSpanParts.push(`--lyric-mark:${lyricBg}`);
      if (lyricColor) lyricSpanParts.push(`--lyric-ink:${lyricColor}`);
      if (block.lyricBold) lyricSpanParts.push('font-weight:700');
      if (block.lyricItalic) lyricSpanParts.push('font-style:italic');
      const lyricSpanStyle = lyricSpanParts.join(';');
      const label = String(block.label || '').trim();
      const heading = label ? `<h2 class="sheet-block-label">${escapeHtml(label)}</h2>` : '';
      const lyricSpan = (line) => `<span class="sheet-lyric-span${lyricBg ? ' sheet-lyric-span--marked' : ''}" style="${lyricSpanStyle}">${formatInlineLyrics(line)}</span>`;
      const section = (content) => `<section class="sheet-block${block.interleaved ? ' sheet-block--aligned' : ''}" style="${blockVars.join(';')}">${heading}${content}</section>`;

      if (block.interleaved) {
        const cLines = (block.chords || '').split('\n');
        const lLines = (block.lyrics || '').split('\n');
        const maxLen = Math.max(cLines.length, lLines.length);
        let pairsHtml = '';
        for (let i = 0; i < maxLen; i++) {
          const cLine = cLines[i] ?? '';
          const lLine = lLines[i] ?? '';
          pairsHtml += `<div class="sheet-pair">`;
          if (cLine.trim().length > 0) {
            pairsHtml += `<div class="sheet-pair-chords">${chordLineHtml(cLine)}</div>`;
          }
          if (lLine.trim().length > 0) {
            pairsHtml += `<div class="sheet-lyrics">${lyricSpan(lLine)}</div>`;
          }
          pairsHtml += `</div>`;
        }
        return section(pairsHtml);
      }

      // Cifra completa (acordes em cima de cada linha, estilo Cifra Club): fica escondida e
      // abre ao tocar na parte, para a folha continuar curta no tablet.
      const detalhe = String(block.detail || '').replace(/\s+$/, '');
      if (detalhe) {
        const linhas = detalhe.split('\n').map((l) => {
          if (!l.trim()) return '<div class="sheet-full-gap"></div>';
          const ehAcorde = analyzeChordLine(l).words.some((w) => w.chord)
            && analyzeChordLine(l).words.every((w) => w.chord || !/[A-Za-zÀ-ÿ]{2,}/.test(w.core));
          return ehAcorde
            ? `<div class="sheet-full-chords">${chordLineHtml(l)}</div>`
            : `<div class="sheet-full-lyric">${formatInlineLyrics(l)}</div>`;
        }).join('');
        const aberta = blocosAbertos.has(block.id);
        const compacto = (() => {
          const cl = (block.chords || '').split('\n').filter((l) => l.trim().length > 0);
          const ch = cl.length ? `<div class="sheet-chord-stack${chordBg ? ' sheet-chord-stack--tinted' : ''}">${cl.map((line) => `<div class="sheet-chord-line">${chordLineHtml(line)}</div>`).join('')}</div>` : '';
          const ll = (block.lyrics || '').split('\n');
          const ly = ll.some((l) => l.trim()) ? `<div class="sheet-lyrics">${ll.map((line) => (line.trim() ? `<span class="sheet-lyric-line">${lyricSpan(line)}</span>` : '<span class="sheet-lyric-line">&nbsp;</span>')).join('')}</div>` : '';
          return ch + ly;
        })();
        const marcador = `<span class="sheet-full-hint" aria-hidden="true">${aberta ? '▴ resumo' : '▾ cifra completa'}</span>`;
        const titulo = `<h2 class="sheet-block-label">${escapeHtml(label)}${marcador}</h2>`;
        return `<section class="sheet-block sheet-block--expansivel${aberta ? ' is-aberta' : ''}" data-block-id="${escapeHtml(block.id)}" style="${blockVars.join(';')}">${titulo}<div class="sheet-compacta">${compacto}</div><div class="sheet-completa">${linhas}</div></section>`;
      }

      const chordLines = (block.chords || '').split('\n').filter((l) => l.trim().length > 0);
      const chordHtml = chordLines.length
        ? `<div class="sheet-chord-stack${chordBg ? ' sheet-chord-stack--tinted' : ''}">${chordLines.map((line) => `<div class="sheet-chord-line">${chordLineHtml(line)}</div>`).join('')}</div>`
        : '';

      const lyricLines = (block.lyrics || '').split('\n');
      const hasLyrics = lyricLines.some((l) => l.trim().length > 0);
      const lyricsHtml = hasLyrics
        ? `<div class="sheet-lyrics">${lyricLines.map((line) => {
            if (!line.trim()) return `<span class="sheet-lyric-line">&nbsp;</span>`;
            return `<span class="sheet-lyric-line">${lyricSpan(line)}</span>`;
          }).join('')}</div>`
        : '';

      return section(chordHtml + lyricsHtml);
    }).join('');

    const metaBits = [song.artist, song.bpm].filter(Boolean).join(' · ');

    containerEl.innerHTML = `
      <header class="sheet-header">
        <div class="sheet-heading">
          <h1 class="sheet-title">${escapeHtml(song.title || 'Sem título')}</h1>
          ${metaBits ? `<p class="sheet-header-meta">${escapeHtml(metaBits)}</p>` : ''}
        </div>
        <div class="sheet-header-side">
          <img class="sheet-sticker" src="sr-lakes-adesivo.png" width="156" height="220" alt="SR Lakes">
          ${song.key ? `<div class="sheet-key"><span>Tom</span><strong>${escapeHtml(song.key)}</strong></div>` : ''}
        </div>
      </header>
      <div class="sheet-blocks">${blocksHtml}</div>
    `;
  }

  // =========================================================
  // NAVIGATION & VIEW SWITCHING
  // =========================================================
  function setStageHudVisible(visible) {
    const stageView = document.getElementById('viewStage');
    if (!stageView) return;
    const options = document.getElementById('stageOptions');
    stageView.classList.toggle('hud-visible', !!visible);
    clearTimeout(stageHudTimer);
    if (!visible) options.open = false;
    if (visible) {
      stageHudTimer = setTimeout(() => {
        if (!options.open && !document.querySelector('dialog[open]') && document.getElementById('stageDrawer').classList.contains('collapsed')) {
          stageView.classList.remove('hud-visible');
        }
      }, 6000);
    }
  }

  function switchView(viewName) {
    stopAutoScroll();
    if (viewName !== 'stage') {
      lastNonStageView = viewName;
    }
    state.activeView = viewName;
    saveState(true);

    document.body.classList.toggle('stage-pure-mode', viewName === 'stage');
    document.querySelectorAll('.nav-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });
    document.querySelectorAll('[data-mview]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mview === viewName);
    });
    document.getElementById('viewEditor').classList.toggle('view--active', viewName === 'editor');
    document.getElementById('viewSetlist').classList.toggle('view--active', viewName === 'setlist');
    document.getElementById('viewStage').classList.toggle('view--active', viewName === 'stage');

    if (viewName === 'stage') {
      setStageHudVisible(false);
      document.getElementById('stageDrawer').classList.add('collapsed');
    }

    // Versão web: mantém a tela acesa no palco (Wake Lock; iPhone com iOS 16.4+)
    if (IS_WEB_APP) manterTelaAcesa(viewName === 'stage');

    // Keep Android screen awake & immersive fullscreen automatically in Stage Mode
    if (IS_ANDROID_APK) {
      if (typeof window.AndroidBridge.setKeepScreenOn === 'function') {
        window.AndroidBridge.setKeepScreenOn(viewName === 'stage');
      }
      if (typeof window.AndroidBridge.setFullscreen === 'function') {
        window.AndroidBridge.setFullscreen(viewName === 'stage');
      }
    }

    if (viewName === 'editor') renderEditor();
    if (viewName === 'setlist') renderSetlistView();
    if (viewName === 'stage') renderStageView();

    // Versão nova do app esperando: entra assim que sair do palco
    if (pendingAppReload && viewName !== 'stage') setTimeout(tryApplyAppUpdate, 400);
  }

  // =========================================================
  // VIEW 1: EDITOR
  // =========================================================
  function renderEditorLibrary() {
    const query = (document.getElementById('editorSearchInput').value || '').trim().toLowerCase();
    const listEl = document.getElementById('editorSongList');
    const countEl = document.getElementById('libraryCountLabel');

    countEl.textContent = `${state.songs.length} música${state.songs.length === 1 ? '' : 's'} salva${state.songs.length === 1 ? '' : 's'}`;

    const filtered = state.songs.filter((s) => {
      if (!query) return true;
      return `${s.title} ${s.artist} ${s.key}`.toLowerCase().includes(query);
    });

    if (!filtered.length) {
      listEl.innerHTML = `<div class="empty-state" style="padding:24px 12px;font-size:12px;">Nenhuma música encontrada.</div>`;
      return;
    }

    listEl.innerHTML = filtered.map((song) => `
      <button type="button" class="song-item ${song.id === state.activeSongId ? 'active' : ''}" data-song-id="${song.id}" aria-pressed="${song.id === state.activeSongId}">
        <div class="song-item-info">
          <span class="song-item-title">${escapeHtml(song.title || 'Sem título')}</span>
          <span class="song-item-artist">${escapeHtml(song.artist || 'Artista não definido')}</span>
        </div>
        <span class="key-pill">${escapeHtml(song.key || '—')}</span>
      </button>
    `).join('');

    listEl.querySelectorAll('.song-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeSongId = btn.dataset.songId;
        saveState(true);
        renderEditor();
      });
    });
  }

  function renderEditorPreview() {
    const song = getActiveSong();
    const sheetEl = document.getElementById('editorPreviewSheet');
    renderSheetPaper(song, sheetEl, state.previewTheme, 0.94);
    document.getElementById('previewLightBtn').classList.toggle('active', state.previewTheme === 'light');
    document.getElementById('previewDarkBtn').classList.toggle('active', state.previewTheme === 'dark');
    const ef = document.getElementById('editorFontSelect');
    if (ef) ef.value = state.sheetFont || 'nunito';
  }

  function closeColorPopover() {
    const pop = document.getElementById('colorPopover');
    if (pop) pop.hidden = true;
    activeColorPopoverCtx = null;
  }

  function openColorPopover(triggerBtn, block, targetType) {
    const pop = document.getElementById('colorPopover');
    const titleEl = document.getElementById('colorPopoverTitle');
    const swatchesEl = document.getElementById('colorPopoverSwatches');
    const customInput = document.getElementById('colorPopoverCustomInput');
    const noneBtn = document.getElementById('btnColorPopoverNone');

    // Toggle off if clicking same trigger again
    if (!pop.hidden && activeColorPopoverCtx?.block?.id === block.id && activeColorPopoverCtx?.targetType === targetType) {
      closeColorPopover();
      return;
    }

    activeColorPopoverCtx = { block, targetType };

    let swatches = [];
    let currentVal = '';
    if (targetType === 'chordBg') {
      titleEl.textContent = 'Cor da Cifra';
      swatches = DATA.CHORD_BG_SWATCHES.filter((s) => s.bg !== 'transparent').map((s) => ({
        name: s.name, value: s.bg, text: s.text,
      }));
      currentVal = block.chordBg || '';
      customInput.value = currentVal.startsWith('#') ? currentVal : '#2d5a27';
      noneBtn.textContent = 'Sem fundo';
    } else if (targetType === 'lyricBg') {
      titleEl.textContent = 'Fundo da Letra (Marca-texto)';
      swatches = DATA.LYRIC_BG_SWATCHES.filter((s) => s.bg !== 'transparent').map((s) => ({
        name: s.name, value: s.bg,
      }));
      currentVal = block.lyricBg || 'transparent';
      customInput.value = currentVal.startsWith('#') ? currentVal : '#d9ead3';
      noneBtn.textContent = 'Sem fundo';
    } else {
      titleEl.textContent = 'Cor do Texto da Letra';
      swatches = DATA.LYRIC_TEXT_SWATCHES.filter((s) => s.color).map((s) => ({
        name: s.name, value: s.color,
      }));
      currentVal = block.lyricColor || '';
      customInput.value = currentVal.startsWith('#') ? currentVal : '#111111';
      noneBtn.textContent = 'Cor padrão';
    }

    swatchesEl.innerHTML = swatches.map((sw) => `
      <button type="button" class="popover-swatch ${currentVal === sw.value ? 'active' : ''}"
        data-val="${sw.value}" data-text="${sw.text || ''}" style="background:${sw.value}" title="${escapeHtml(sw.name)}"></button>
    `).join('');

    swatchesEl.querySelectorAll('.popover-swatch').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyPopoverColor(btn.dataset.val, btn.dataset.text || null);
        closeColorPopover();
      });
    });

    pop.hidden = false;
    const rect = triggerBtn.getBoundingClientRect();
    const popW = pop.offsetWidth || 248;
    const popH = pop.offsetHeight || 190;
    let left = rect.left;
    let top = rect.bottom + 6;
    if (left + popW > window.innerWidth - 12) left = Math.max(12, window.innerWidth - popW - 12);
    if (top + popH > window.innerHeight - 12) top = Math.max(12, rect.top - popH - 6);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  function applyPopoverColor(value, explicitChordText = null) {
    if (!activeColorPopoverCtx) return;
    const { block, targetType } = activeColorPopoverCtx;
    if (targetType === 'chordBg') {
      if (!value || value === 'transparent') {
        block.chordBg = 'transparent';
        block.chordText = '#d88f21';
      } else {
        block.chordBg = value;
        block.chordText = explicitChordText || (isLightColor(value) ? '#111111' : '#ffffff');
      }
    } else if (targetType === 'lyricBg') {
      block.lyricBg = value || 'transparent';
    } else if (targetType === 'lyricColor') {
      block.lyricColor = value || '';
    }
    saveState();
    renderEditorBlocks();
    renderEditorPreview();
  }

  let draggedBlockId = null;

  function renderEditorBlocks() {
    const song = getActiveSong();
    const container = document.getElementById('blocksContainer');
    const expandedAppearance = new Set([...container.querySelectorAll('.block-appearance[open]')]
      .map((el) => el.closest('[data-block-id]').dataset.blockId));
    if (!song) {
      container.innerHTML = `<div class="empty-state">Crie uma nova música clicando em <strong>+ Nova</strong>.</div>`;
      return;
    }

    document.getElementById('songTitleInput').value = song.title || '';
    document.getElementById('songArtistInput').value = song.artist || '';
    document.getElementById('songKeyInput').value = song.key || '';
    document.getElementById('songBpmInput').value = song.bpm || '';

    if (!song.blocks.length) {
      container.innerHTML = `<div class="empty-state">Clique em um dos botões coloridos acima (<strong>Intro</strong>, <strong>Estrofe</strong>, <strong>Refrão</strong>...) para montar sua cifra.</div>`;
      return;
    }

    container.innerHTML = song.blocks.map((block, index) => {
      const chordBgNone = !block.chordBg || block.chordBg === 'transparent';
      const lyricBgNone = !block.lyricBg || block.lyricBg === 'transparent';
      const lyricColorDefault = !block.lyricColor;
      const chordSize = block.chordSize || 100;
      const lyricSize = block.lyricSize || 100;
      const lineSpacing = normalizeLineSpacing(block.lineSpacing);
      const dotBg = chordBgNone ? '#f0b443' : block.chordBg;

      return `
        <div class="block-card" data-block-id="${block.id}" draggable="true" style="--blk-line-spacing:${lineSpacing / 100}">
          <div class="block-card-head">
            <span class="drag-grip" title="Arraste para reordenar">⋮⋮</span>
            <span class="block-number" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span>
            <span class="block-color-dot" style="background:${dotBg}"></span>
            <input type="text" class="block-label-input" data-field="label" value="${escapeHtml(block.label || '')}" placeholder="Nome da parte">
            <div class="block-head-actions">
              <button type="button" class="block-icon-btn" data-action="moveUp" aria-label="Mover parte para cima" ${index === 0 ? 'disabled' : ''}>↑</button>
              <button type="button" class="block-icon-btn" data-action="moveDown" aria-label="Mover parte para baixo" ${index === song.blocks.length - 1 ? 'disabled' : ''}>↓</button>
              <button type="button" class="block-icon-btn" data-action="duplicate">Duplicar</button>
              <button type="button" class="block-icon-btn block-icon-btn--del" data-action="delete" aria-label="Excluir parte">✕</button>
            </div>
          </div>

          <div class="block-card-body">
            <details class="block-appearance" ${expandedAppearance.has(block.id) ? 'open' : ''}>
              <summary><span class="appearance-icon" aria-hidden="true">Aa</span> Personalizar cores e texto <span class="appearance-chevron" aria-hidden="true">⌄</span></summary>
            <div class="style-toolbar">
              <button type="button" class="color-trigger-btn" data-open-color="chordBg" title="Escolher cor da barra de cifra">
                <span class="color-trigger-dot ${chordBgNone ? 'color-trigger-dot--none' : ''}" style="${chordBgNone ? '' : `background:${block.chordBg}`}"></span>
                <span>Cifra</span>
                <span class="color-trigger-caret">▾</span>
              </button>

              <button type="button" class="color-trigger-btn" data-open-color="lyricBg" title="Escolher cor de fundo (marca-texto) da letra">
                <span class="color-trigger-dot ${lyricBgNone ? 'color-trigger-dot--none' : ''}" style="${lyricBgNone ? '' : `background:${block.lyricBg}`}"></span>
                <span>Fundo</span>
                <span class="color-trigger-caret">▾</span>
              </button>

              <button type="button" class="color-trigger-btn" data-open-color="lyricColor" title="Escolher cor do texto da letra">
                <span class="color-trigger-dot" style="background:${lyricColorDefault ? 'linear-gradient(135deg,#111 50%,#fff 50%)' : block.lyricColor}"></span>
                <span>Texto</span>
                <span class="color-trigger-caret">▾</span>
              </button>

              <span class="toolbar-sep" aria-hidden="true"></span>

              <div class="size-stepper" title="Tamanho da cifra só deste bloco">
                <span class="size-stepper-label">Cifra</span>
                <button type="button" class="size-step-btn" data-action="chordSizeDown">−</button>
                <span class="size-stepper-val">${chordSize}%</span>
                <button type="button" class="size-step-btn" data-action="chordSizeUp">+</button>
              </div>

              <div class="size-stepper" title="Tamanho da letra só deste bloco">
                <span class="size-stepper-label">Letra</span>
                <button type="button" class="size-step-btn" data-action="lyricSizeDown">−</button>
                <span class="size-stepper-val">${lyricSize}%</span>
                <button type="button" class="size-step-btn" data-action="lyricSizeUp">+</button>
              </div>

              <div class="size-stepper" role="group" aria-label="Espaçamento de linha deste bloco">
                <span class="size-stepper-label">Entrelinhas</span>
                <button type="button" class="size-step-btn" data-action="lineSpacingDown" aria-label="Diminuir o espaçamento de linha">−</button>
                <output class="size-stepper-val" data-line-spacing>${lineSpacing}%</output>
                <button type="button" class="size-step-btn" data-action="lineSpacingUp" aria-label="Aumentar o espaçamento de linha">+</button>
              </div>

              <button type="button" class="fmt-toggle ${block.lyricBold ? 'active' : ''}" data-action="toggleBold" title="Negrito"><strong>B</strong></button>
              <button type="button" class="fmt-toggle ${block.lyricItalic ? 'active' : ''}" data-action="toggleItalic" title="Itálico"><em>I</em></button>
            </div>
            </details>

            <div class="block-field-group">
              <div class="block-field-label">
                <span>Cifra / Aviso de Banda</span>
                <label class="mode-switch-inline">
                  <input type="checkbox" data-field="interleaved" ${block.interleaved ? 'checked' : ''}>
                  <span>Alinhar linha a linha</span>
                </label>
              </div>
              <textarea class="block-textarea block-textarea--chords" data-field="chords" rows="${Math.max(1, (block.chords || '').split('\n').length)}" placeholder="Ex: Dm7  Am7  Gm7">${escapeHtml(block.chords || '')}</textarea>
            </div>

            <div class="block-field-group">
              <div class="block-field-label">
                <span>Letra</span>
                <small>Opcional</small>
              </div>
              <textarea class="block-textarea block-textarea--lyrics" data-field="lyrics" rows="${Math.max(2, Math.min(8, (block.lyrics || '').split('\n').length))}" placeholder="Digite a letra aqui...">${escapeHtml(block.lyrics || '')}</textarea>
            </div>

            <details class="block-field-group block-detail" ${block.detail ? 'open' : ''}>
              <summary class="block-field-label">
                <span>Cifra completa (aparece ao tocar na parte)</span>
                <small>Opcional</small>
              </summary>
              <textarea class="block-textarea block-textarea--detail" data-field="detail" rows="${Math.max(3, Math.min(14, (block.detail || '').split('\n').length))}" placeholder="Cole aqui do Cifra Club: acordes em cima da letra, linha a linha">${escapeHtml(block.detail || '')}</textarea>
            </details>
          </div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('.block-card').forEach((card) => {
      const blockId = card.dataset.blockId;
      const getBlock = () => song.blocks.find((b) => b.id === blockId);

      card.querySelectorAll('[data-field]').forEach((input) => {
        const eventName = input.type === 'checkbox' ? 'change' : 'input';
        input.addEventListener(eventName, () => {
          const b = getBlock();
          if (!b) return;
          const field = input.dataset.field;
          b[field] = input.type === 'checkbox' ? input.checked : input.value;
          saveState();
          renderEditorPreview();
        });
      });

      card.querySelectorAll('[data-open-color]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const b = getBlock();
          if (!b) return;
          openColorPopover(btn, b, btn.dataset.openColor);
        });
      });

      card.querySelectorAll('[data-action]').forEach((el) => {
        const action = el.dataset.action;
        el.addEventListener('click', () => {
          const b = getBlock();
          if (!b) return;
          const idx = song.blocks.findIndex((x) => x.id === blockId);

          if (action === 'chordSizeUp') {
            b.chordSize = Math.min(180, (b.chordSize || 100) + 10);
            saveState(); renderEditorBlocks(); renderEditorPreview();
          } else if (action === 'chordSizeDown') {
            b.chordSize = Math.max(70, (b.chordSize || 100) - 10);
            saveState(); renderEditorBlocks(); renderEditorPreview();
          } else if (action === 'lyricSizeUp') {
            b.lyricSize = Math.min(180, (b.lyricSize || 100) + 10);
            saveState(); renderEditorBlocks(); renderEditorPreview();
          } else if (action === 'lyricSizeDown') {
            b.lyricSize = Math.max(70, (b.lyricSize || 100) - 10);
            saveState(); renderEditorBlocks(); renderEditorPreview();
          } else if (action === 'lineSpacingUp' || action === 'lineSpacingDown') {
            const current = normalizeLineSpacing(b.lineSpacing);
            const delta = action === 'lineSpacingUp' ? 10 : -10;
            const spacing = normalizeLineSpacing(current + delta);
            if (spacing === current) return;
            b.lineSpacing = spacing;
            card.style.setProperty('--blk-line-spacing', String(spacing / 100));
            card.querySelector('[data-line-spacing]').textContent = `${spacing}%`;
            saveState(); renderEditorPreview();
          } else if (action === 'toggleBold') {
            b.lyricBold = !b.lyricBold;
            saveState(); renderEditorBlocks(); renderEditorPreview();
          } else if (action === 'toggleItalic') {
            b.lyricItalic = !b.lyricItalic;
            saveState(); renderEditorBlocks(); renderEditorPreview();
          } else if (action === 'duplicate') {
            const copy = deepClone(b);
            copy.id = uid('blk');
            song.blocks.splice(idx + 1, 0, copy);
            saveState(); renderEditorBlocks(); renderEditorPreview();
            showToast('Bloco duplicado!');
          } else if (action === 'delete') {
            song.blocks.splice(idx, 1);
            saveState(); renderEditorBlocks(); renderEditorPreview();
          } else if (action === 'moveUp' && idx > 0) {
            [song.blocks[idx - 1], song.blocks[idx]] = [song.blocks[idx], song.blocks[idx - 1]];
            saveState(); renderEditorBlocks(); renderEditorPreview();
          } else if (action === 'moveDown' && idx < song.blocks.length - 1) {
            [song.blocks[idx], song.blocks[idx + 1]] = [song.blocks[idx + 1], song.blocks[idx]];
            saveState(); renderEditorBlocks(); renderEditorPreview();
          }
        });
      });

      card.addEventListener('dragstart', (e) => {
        if (['TEXTAREA', 'INPUT'].includes(document.activeElement?.tagName)) {
          e.preventDefault(); return;
        }
        draggedBlockId = blockId;
        card.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', blockId);
      });
      card.addEventListener('dragend', () => {
        draggedBlockId = null;
        card.classList.remove('dragging');
        container.querySelectorAll('.drag-over').forEach((n) => n.classList.remove('drag-over'));
      });
      card.addEventListener('dragover', (e) => {
        if (!draggedBlockId || draggedBlockId === blockId) return;
        e.preventDefault();
        card.classList.add('drag-over');
      });
      card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('drag-over');
        if (!draggedBlockId || draggedBlockId === blockId) return;
        const fromIdx = song.blocks.findIndex((b) => b.id === draggedBlockId);
        const toIdx = song.blocks.findIndex((b) => b.id === blockId);
        if (fromIdx < 0 || toIdx < 0) return;
        const [moved] = song.blocks.splice(fromIdx, 1);
        song.blocks.splice(toIdx, 0, moved);
        saveState(); renderEditorBlocks(); renderEditorPreview();
      });
    });
  }

  function renderEditor() {
    if (!getActiveSong() && state.songs.length) state.activeSongId = state.songs[0].id;
    renderEditorLibrary();
    renderEditorBlocks();
    renderEditorPreview();
  }

  // =========================================================
  // VIEW 2: SETLIST / REPERTÓRIOS
  // =========================================================
  let draggedSetItem = null;

  function renderSetlistView() {
    if (!getActiveSetlist() && state.setlists.length) state.activeSetlistId = state.setlists[0].id;
    renderSetlistTabs();
    renderSetlistPool();
    renderSetlistBoard();
  }

  function renderSetlistTabs() {
    const tabsEl = document.getElementById('setlistTabs');
    tabsEl.innerHTML = state.setlists.map((sl) => {
      const count = sl.items.filter((i) => i.type === 'song' && getSong(i.songId)).length;
      return `
        <button type="button" class="setlist-tab ${sl.id === state.activeSetlistId ? 'active' : ''}" data-setlist-id="${sl.id}" aria-pressed="${sl.id === state.activeSetlistId}">
          <div>
            <span class="setlist-tab-name">${escapeHtml(sl.name || 'Sem nome')}</span>
            <span class="setlist-tab-sub">${escapeHtml(sl.band || 'Show')}</span>
          </div>
          <span class="key-pill" aria-label="${count} música${count === 1 ? '' : 's'}">${count}</span>
        </button>
      `;
    }).join('');

    const selected = tabsEl.querySelector('.active');
    if (selected && tabsEl.clientHeight > 0) {
      const listBox = tabsEl.getBoundingClientRect();
      const tabBox = selected.getBoundingClientRect();
      if (tabBox.left < listBox.left || tabBox.right > listBox.right) {
        tabsEl.scrollLeft += tabBox.left - listBox.left - 12;
      }
      if (tabBox.top < listBox.top || tabBox.bottom > listBox.bottom) {
        tabsEl.scrollTop += tabBox.top - listBox.top;
      }
    }

    tabsEl.querySelectorAll('.setlist-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeSetlistId = btn.dataset.setlistId;
        state.stageSongIndex = 0;
        saveState(true);
        renderSetlistView();
        tabsEl.querySelector('.active')?.focus({ preventScroll: true });
      });
    });
  }

  function renderSetlistPool() {
    const query = (document.getElementById('setlistPoolSearch').value || '').trim().toLowerCase();
    const poolEl = document.getElementById('setlistPoolList');
    const setlist = getActiveSetlist();
    const inSetIds = new Set((setlist?.items || []).filter((i) => i.type === 'song').map((i) => i.songId));

    const filtered = state.songs.filter((s) => {
      if (!query) return true;
      return `${s.title} ${s.artist} ${s.key}`.toLowerCase().includes(query);
    });

    poolEl.innerHTML = filtered.map((song) => {
      const alreadyIn = inSetIds.has(song.id);
      return `
        <div class="pool-card" draggable="true" data-pool-song-id="${song.id}">
          <div class="pool-card-info">
            <div class="pool-card-title">${escapeHtml(song.title)}</div>
            <div class="pool-card-meta">${escapeHtml(song.artist || '—')} • Tom <strong>${escapeHtml(song.key || '—')}</strong> ${alreadyIn ? '• ✓ no show' : ''}</div>
          </div>
          <button type="button" class="pool-add-btn" data-add-song="${song.id}" title="Adicionar ao repertório">+</button>
        </div>
      `;
    }).join('');

    poolEl.querySelectorAll('[data-add-song]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sl = getActiveSetlist();
        if (!sl) return;
        sl.items.push({ id: uid('it'), type: 'song', songId: btn.dataset.addSong });
        saveState();
        renderSetlistView();
        showToast('Música adicionada ao repertório!');
      });
    });

    poolEl.querySelectorAll('.pool-card').forEach((card) => {
      card.addEventListener('dragstart', (e) => {
        draggedSetItem = { source: 'pool', id: card.dataset.poolSongId };
        e.dataTransfer.effectAllowed = 'copy';
        e.dataTransfer.setData('text/plain', card.dataset.poolSongId);
      });
      card.addEventListener('dragend', () => {
        draggedSetItem = null;
        document.getElementById('setlistCards').classList.remove('drop-target-active');
      });
    });
  }

  function renderSetlistBoard() {
    const sl = getActiveSetlist();
    const cardsEl = document.getElementById('setlistCards');

    if (!sl) {
      cardsEl.innerHTML = `<div class="empty-state">Crie um novo repertório clicando em <strong>+ Show</strong>.</div>`;
      return;
    }

    document.getElementById('setlistNameInput').value = sl.name || '';
    document.getElementById('setlistBandInput').value = sl.band || '';

    const songCount = sl.items.filter((i) => i.type === 'song' && getSong(i.songId)).length;
    document.getElementById('setlistSongCount').textContent = `${songCount} música${songCount === 1 ? '' : 's'}`;
    document.getElementById('setlistDurationEst').textContent = `~${Math.round(songCount * 3.8)} min`;

    if (!sl.items.length) {
      cardsEl.innerHTML = `<div class="empty-state">Repertório vazio. Arraste músicas da biblioteca à esquerda ou clique em <strong>+</strong>.</div>`;
      return;
    }

    let songNumber = 0;
    cardsEl.innerHTML = sl.items.map((item, idx) => {
      if (item.type === 'divider') {
        return `
          <div class="set-divider-card" draggable="true" data-item-id="${item.id}">
            <span class="drag-grip">⋮⋮</span>
            <span class="set-divider-tag">Bloco</span>
            <span class="set-divider-title">${escapeHtml(item.title)}</span>
            <div class="set-card-actions">
              <button type="button" class="block-icon-btn" data-set-action="up" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''}>↑</button>
              <button type="button" class="block-icon-btn" data-set-action="down" data-idx="${idx}" ${idx === sl.items.length - 1 ? 'disabled' : ''}>↓</button>
              <button type="button" class="block-icon-btn block-icon-btn--del" data-set-action="remove" data-idx="${idx}">✕</button>
            </div>
          </div>
        `;
      }

      const song = getSong(item.songId);
      if (!song) return '';
      songNumber += 1;
      const padded = String(songNumber).padStart(2, '0');

      return `
        <div class="set-card" draggable="true" data-item-id="${item.id}" style="--card-accent:${song.accent || '#f0b443'}">
          <span class="drag-grip">⋮⋮</span>
          <span class="set-card-num">${padded}</span>
          <div class="set-card-main">
            <div class="set-card-title">${escapeHtml(song.title)}</div>
            <div class="set-card-sub">${escapeHtml(song.artist || 'Sem artista')} ${song.bpm ? `• ${escapeHtml(song.bpm)}` : ''}</div>
          </div>
          <span class="key-pill">${escapeHtml(song.key || '—')}</span>
          <div class="set-card-actions">
            <button type="button" class="block-icon-btn" data-set-action="play" data-song-num="${songNumber - 1}" title="Tocar esta música">▶</button>
            <button type="button" class="block-icon-btn hide-on-phone" data-set-action="edit" data-song-id="${song.id}">Editar</button>
            <button type="button" class="block-icon-btn" data-set-action="up" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="block-icon-btn" data-set-action="down" data-idx="${idx}" ${idx === sl.items.length - 1 ? 'disabled' : ''}>↓</button>
            <button type="button" class="block-icon-btn block-icon-btn--del" data-set-action="remove" data-idx="${idx}">✕</button>
          </div>
        </div>
      `;
    }).join('');

    cardsEl.querySelectorAll('[data-set-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.setAction;
        const idx = Number(btn.dataset.idx);
        if (act === 'remove') {
          sl.items.splice(idx, 1); saveState(); renderSetlistView();
        } else if (act === 'up' && idx > 0) {
          [sl.items[idx - 1], sl.items[idx]] = [sl.items[idx], sl.items[idx - 1]];
          saveState(); renderSetlistView();
        } else if (act === 'down' && idx < sl.items.length - 1) {
          [sl.items[idx], sl.items[idx + 1]] = [sl.items[idx + 1], sl.items[idx]];
          saveState(); renderSetlistView();
        } else if (act === 'edit') {
          state.activeSongId = btn.dataset.songId;
          switchView('editor');
        } else if (act === 'play') {
          state.stageSongIndex = Number(btn.dataset.songNum) || 0;
          switchView('stage');
        }
      });
    });

    cardsEl.querySelectorAll('[data-item-id]').forEach((card) => {
      const targetItemId = card.dataset.itemId;
      card.addEventListener('dragstart', (e) => {
        draggedSetItem = { source: 'setlist', id: targetItemId };
        card.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', targetItemId);
      });
      card.addEventListener('dragend', () => {
        draggedSetItem = null;
        card.classList.remove('dragging');
        cardsEl.querySelectorAll('.drag-over').forEach((n) => n.classList.remove('drag-over'));
      });
      card.addEventListener('dragover', (e) => {
        if (!draggedSetItem) return;
        if (draggedSetItem.source === 'setlist' && draggedSetItem.id === targetItemId) return;
        e.preventDefault();
        card.classList.add('drag-over');
      });
      card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        card.classList.remove('drag-over');
        if (!draggedSetItem) return;
        const toIdx = sl.items.findIndex((i) => i.id === targetItemId);
        if (toIdx < 0) return;

        if (draggedSetItem.source === 'setlist') {
          const fromIdx = sl.items.findIndex((i) => i.id === draggedSetItem.id);
          if (fromIdx < 0 || fromIdx === toIdx) return;
          const [moved] = sl.items.splice(fromIdx, 1);
          sl.items.splice(toIdx, 0, moved);
        } else if (draggedSetItem.source === 'pool') {
          sl.items.splice(toIdx, 0, { id: uid('it'), type: 'song', songId: draggedSetItem.id });
          showToast('Música encaixada na sequência!');
        }
        draggedSetItem = null;
        saveState();
        renderSetlistView();
      });
    });
  }

  // =========================================================
  // VIEW 3: MODO PALCO (TELA CHEIA BRANCA + AUTO-FIT CABER TUDO)
  // =========================================================
  function applyScaleMetrics(sheetEl, scale) {
    sheetEl.style.setProperty('--sheet-scale', String(scale.toFixed(3)));
    const gap = Math.max(8, Math.min(24, Math.round(scale * 13)));
    const lh = scale < 0.95 ? 1.24 : 1.34;
    sheetEl.style.setProperty('--sheet-gap', `${gap}px`);
    sheetEl.style.setProperty('--sheet-lh', String(lh));
  }

  function fitSongToViewport() {
    if (state.activeView !== 'stage') return;
    const canvas = document.getElementById('stageCanvas');
    const sheetEl = document.getElementById('stageSheet');
    if (!canvas || !sheetEl) return;

    const cs = getComputedStyle(canvas);
    const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const availH = Math.max(0, canvas.clientHeight - padY - 6);
    const availW = Math.max(0, canvas.clientWidth - padX);

    if (!state.stageAutoFit) {
      canvas.classList.remove('auto-fit-locked');
      const useTwo = state.stageCols === 2 && availW >= 620;
      sheetEl.classList.toggle('two-columns', useTwo);
      applyScaleMetrics(sheetEl, state.stageFontScale);
      return;
    }

    canvas.classList.add('auto-fit-locked');

    const minScale = 0.88;
    const fits = () => sheetEl.scrollHeight <= availH && sheetEl.scrollWidth <= availW + 4;
    const measureBestScale = (twoCols) => {
      sheetEl.classList.toggle('two-columns', twoCols);
      applyScaleMetrics(sheetEl, minScale);
      if (!fits()) return null;

      let lo = minScale;
      let hi = twoCols ? 1.65 : 1.85;
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        applyScaleMetrics(sheetEl, mid);
        if (fits()) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      return lo;
    };

    // On wide landscape tablets/monitors, compare 1-col vs 2-col unless user picked 2-col explicitly
    let chosenTwoCols = state.stageCols === 2 && availW >= 620;
    let bestScale = measureBestScale(chosenTwoCols);
    if (!chosenTwoCols && availW >= 820 && (bestScale === null || bestScale < 0.96)) {
      const twoColScale = measureBestScale(true);
      if (twoColScale !== null && (bestScale === null || twoColScale > bestScale * 1.18)) {
        chosenTwoCols = true;
        bestScale = twoColScale;
      }
    }

    sheetEl.classList.toggle('two-columns', chosenTwoCols);
    applyScaleMetrics(sheetEl, bestScale ?? minScale);
    canvas.classList.toggle('auto-fit-locked', bestScale !== null && fits());
  }

  function renderStageView() {
    const viewStage = document.getElementById('viewStage');
    viewStage.setAttribute('data-stage-theme', state.stageTheme);

    const selectEl = document.getElementById('stageSetlistSelect');
    selectEl.innerHTML = state.setlists.map((sl) =>
      `<option value="${sl.id}" ${sl.id === state.activeSetlistId ? 'selected' : ''}>${escapeHtml(sl.name)}</option>`
    ).join('');

    const playable = getPlayableStageSongs();
    if (state.stageSongIndex >= playable.length) state.stageSongIndex = Math.max(0, playable.length - 1);
    if (state.stageSongIndex < 0) state.stageSongIndex = 0;

    const currentEntry = playable[state.stageSongIndex] || null;
    const prevEntry = playable[state.stageSongIndex - 1] || null;
    const nextEntry = playable[state.stageSongIndex + 1] || null;

    document.getElementById('stageCounter').textContent = playable.length
      ? `${state.stageSongIndex + 1} / ${playable.length}` : '0 / 0';

    document.getElementById('stageKeyBadge').textContent = currentEntry?.song.key || '—';
    document.getElementById('stageSongTitle').textContent = currentEntry?.song.title || 'Repertório vazio';
    document.getElementById('stageSongArtist').textContent = currentEntry?.song.artist || '';

    // Discreet bottom-right corner hint
    const cornerText = document.getElementById('stageCornerText');
    if (cornerText) {
      const pos = playable.length ? `${state.stageSongIndex + 1}/${playable.length}` : '0/0';
      cornerText.textContent = nextEntry
        ? `${pos} · Próx: ${nextEntry.song.title} (${nextEntry.song.key || '—'})`
        : `${pos} · Última`;
    }

    const stageSheet = document.getElementById('stageSheet');
    renderSheetPaper(currentEntry?.song || null, stageSheet, state.stageTheme, state.stageFontScale);

    document.getElementById('btnAutoFit').classList.toggle('active', !!state.stageAutoFit);
    document.getElementById('btnCols1').classList.toggle('active', state.stageCols === 1);
    document.getElementById('btnCols2').classList.toggle('active', state.stageCols === 2);
    document.getElementById('btnStageTheme').textContent = state.stageTheme === 'light' ? 'Claro' : 'Escuro';
    const sf = document.getElementById('stageFontSelect');
    if (sf) sf.value = state.sheetFont || 'nunito';

    const btnPrev = document.getElementById('btnStagePrev');
    const btnNext = document.getElementById('btnStageNext');
    btnPrev.disabled = !prevEntry;
    btnNext.disabled = !nextEntry;
    document.getElementById('stagePrevName').textContent = prevEntry
      ? `${String(prevEntry.num).padStart(2, '0')} • ${prevEntry.song.title} (${prevEntry.song.key || '—'})`
      : 'Início do show';
    document.getElementById('stageNextName').textContent = nextEntry
      ? `${String(nextEntry.num).padStart(2, '0')} • ${nextEntry.song.title} (${nextEntry.song.key || '—'})`
      : 'Fim do show';

    updatePedalHudLabels();
    renderStageDrawer();
    if (typeof palcoTransmitir === 'function') { palcoTransmitir(); palcoPintar(); }

    requestAnimationFrame(() => fitSongToViewport());
  }

  function renderStageDrawer() {
    const sl = getActiveSetlist();
    const listEl = document.getElementById('stageDrawerList');
    if (!sl) { listEl.innerHTML = ''; return; }

    let playIdx = 0;
    listEl.innerHTML = sl.items.map((item) => {
      if (item.type === 'divider') {
        return `<div class="drawer-divider">${escapeHtml(item.title)}</div>`;
      }
      const song = getSong(item.songId);
      if (!song) return '';
      const myIdx = playIdx++;
      const active = myIdx === state.stageSongIndex;
      return `
        <button type="button" class="drawer-song-btn ${active ? 'active' : ''}" data-jump-idx="${myIdx}">
          <span class="drawer-song-num">${String(myIdx + 1).padStart(2, '0')}</span>
          <span class="drawer-song-name">${escapeHtml(song.title)}</span>
          <span class="key-pill">${escapeHtml(song.key || '—')}</span>
        </button>
      `;
    }).join('');

    listEl.querySelectorAll('[data-jump-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        goToStageSong(Number(btn.dataset.jumpIdx));
        if (window.innerWidth < 960 || isMobileSim) {
          document.getElementById('stageDrawer').classList.add('collapsed');
        }
      });
    });
  }

  function goToStageSong(index) {
    const playable = getPlayableStageSongs();
    if (!playable.length) return;
    const clamped = Math.max(0, Math.min(playable.length - 1, index));
    state.stageSongIndex = clamped;
    stopAutoScroll();
    renderStageView();
    document.getElementById('stageCanvas').scrollTo({ top: 0, behavior: 'instant' });
  }

  function stageStepNext() {
    flashPedalLed();
    const canvas = document.getElementById('stageCanvas');
    if (state.pedal.smartScroll) {
      const remaining = canvas.scrollHeight - (canvas.scrollTop + canvas.clientHeight);
      if (remaining > 28) {
        canvas.scrollBy({ top: canvas.clientHeight * 0.72, behavior: 'smooth' });
        return;
      }
    }
    const playable = getPlayableStageSongs();
    if (state.stageSongIndex < playable.length - 1) {
      goToStageSong(state.stageSongIndex + 1);
    } else {
      showToast('Última música do repertório!');
    }
  }

  function stageStepPrev() {
    flashPedalLed();
    const canvas = document.getElementById('stageCanvas');
    if (state.pedal.smartScroll && canvas.scrollTop > 28) {
      canvas.scrollBy({ top: -canvas.clientHeight * 0.72, behavior: 'smooth' });
      return;
    }
    if (state.stageSongIndex > 0) {
      goToStageSong(state.stageSongIndex - 1);
    } else {
      showToast('Primeira música do repertório!');
    }
  }

  function stageScrollDown() {
    flashPedalLed();
    const canvas = document.getElementById('stageCanvas');
    canvas.scrollBy({ top: canvas.clientHeight * 0.55, behavior: 'smooth' });
  }

  function stageScrollUp() {
    flashPedalLed();
    const canvas = document.getElementById('stageCanvas');
    canvas.scrollBy({ top: -canvas.clientHeight * 0.55, behavior: 'smooth' });
  }

  function flashPedalLed() {
    const led = document.getElementById('pedalLed');
    if (!led) return;
    led.classList.add('flash');
    setTimeout(() => led.classList.remove('flash'), 240);
  }

  function toggleAutoScroll() {
    if (isAutoScrolling) {
      stopAutoScroll();
    } else {
      isAutoScrolling = true;
      document.getElementById('btnAutoScroll').classList.add('active');
      const canvas = document.getElementById('stageCanvas');
      let lastTs = performance.now();
      const step = (ts) => {
        if (!isAutoScrolling) return;
        const dt = (ts - lastTs) / 1000;
        lastTs = ts;
        canvas.scrollTop += 26 * dt;
        if (canvas.scrollTop + canvas.clientHeight >= canvas.scrollHeight - 2) {
          stopAutoScroll(); return;
        }
        autoScrollRaf = requestAnimationFrame(step);
      };
      autoScrollRaf = requestAnimationFrame(step);
    }
  }

  function stopAutoScroll() {
    isAutoScrolling = false;
    if (autoScrollRaf) cancelAnimationFrame(autoScrollRaf);
    autoScrollRaf = null;
    document.getElementById('btnAutoScroll')?.classList.remove('active');
  }

  // =========================================================
  // PEDAL ENGINE (Keyboard HID + Web MIDI + Android KeyEvent)
  // =========================================================
  function shortKeyLabel(binding) {
    if (!binding) return '—';
    const map = {
      ArrowRight: '→', ArrowLeft: '←', ArrowDown: '↓', ArrowUp: '↑',
      PageDown: 'PgDn', PageUp: 'PgUp', Space: 'Espaço',
      VolumeDown: 'Vol−', VolumeUp: 'Vol+',
    };
    return map[binding.code] || binding.label || binding.code;
  }

  function updatePedalHudLabels() {
    const b = state.pedal.bindings;
    document.getElementById('hintPrevKey').textContent = shortKeyLabel(b.prev);
    document.getElementById('hintNextKey').textContent = shortKeyLabel(b.next);
    document.getElementById('pedalModeSummary').textContent = state.pedal.smartScroll
      ? 'Pedal pronto • Rolar + Trocar'
      : 'Pedal pronto • Troca direta';

    document.getElementById('bindNextDisplay').textContent = b.next?.label || '—';
    document.getElementById('bindPrevDisplay').textContent = b.prev?.label || '—';
    document.getElementById('bindDownDisplay').textContent = b.down?.label || '—';
    document.getElementById('bindUpDisplay').textContent = b.up?.label || '—';
    document.getElementById('pedalSmartScrollToggle').checked = !!state.pedal.smartScroll;
    document.getElementById('pedalVolumeKeysToggle').checked = !!state.pedal.volumeKeys;

    if (IS_ANDROID_APK && typeof window.AndroidBridge.setInterceptVolumeKeys === 'function') {
      window.AndroidBridge.setInterceptVolumeKeys(!!state.pedal.volumeKeys);
    }
  }

  function startPedalLearn(action) {
    learningAction = action;
    const names = { next: 'Próxima Música', prev: 'Música Anterior', down: 'Rolar para Baixo', up: 'Rolar para Cima' };
    document.getElementById('pedalLearnText').textContent = `Aguardando sinal para "${names[action]}" — pise agora no pedal (ou pressione uma tecla)...`;
    document.getElementById('pedalLearnBanner').hidden = false;
  }

  function cancelPedalLearn() {
    learningAction = null;
    document.getElementById('pedalLearnBanner').hidden = true;
  }

  function handleLearnedSignal(signal) {
    if (!learningAction) return;
    state.pedal.bindings[learningAction] = signal;
    saveState();
    updatePedalHudLabels();
    cancelPedalLearn();
    showToast(`Pedal mapeado: ${signal.label}`);
  }

  function triggerPedalActionIfMatched(type, code) {
    if (state.activeView !== 'stage') return false;
    const b = state.pedal.bindings;
    if (b.next?.type === type && b.next?.code === code) { stageStepNext(); return true; }
    if (b.prev?.type === type && b.prev?.code === code) { stageStepPrev(); return true; }
    if (b.down?.type === type && b.down?.code === code) { stageScrollDown(); return true; }
    if (b.up?.type === type && b.up?.code === code) { stageScrollUp(); return true; }

    // Universal stage pedal defaults (PageDown/PageUp/Volume/Media)
    if (type === 'key' && (code === 'PageDown' || code === 'MediaTrackNext' || (state.pedal.volumeKeys && code === 'VolumeDown'))) {
      stageStepNext(); return true;
    }
    if (type === 'key' && (code === 'PageUp' || code === 'MediaTrackPrevious' || (state.pedal.volumeKeys && code === 'VolumeUp'))) {
      stageStepPrev(); return true;
    }
    if (type === 'key' && code === 'Space') {
      stageScrollDown(); return true;
    }
    return false;
  }

  // Native Android KeyEvent bridge (from MainActivity.dispatchKeyEvent)
  window.onAndroidPedalKey = (keyCodeName) => {
    if (learningAction) {
      handleLearnedSignal({ type: 'key', code: keyCodeName, label: keyCodeName });
      return;
    }
    if (document.querySelector('dialog[open]')) return;
    triggerPedalActionIfMatched('key', keyCodeName);
  };

  window.addEventListener('keydown', (e) => {
    if (learningAction) {
      if (e.key === 'Escape') { cancelPedalLearn(); return; }
      e.preventDefault();
      e.stopPropagation();
      handleLearnedSignal({ type: 'key', code: e.code || e.key, label: e.code || e.key });
      return;
    }
    const tag = document.activeElement?.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
    if (document.querySelector('dialog[open]')) return;
    if (state.activeView === 'stage') {
      if (e.key === 'Escape') {
        const stageView = document.getElementById('viewStage');
        setStageHudVisible(!stageView.classList.contains('hud-visible'));
        return;
      }
      if (triggerPedalActionIfMatched('key', e.code || e.key)) e.preventDefault();
    }
  });

  async function connectWebMidi() {
    const statusEl = document.getElementById('midiStatusText');
    if (!navigator.requestMIDIAccess) {
      statusEl.textContent = 'Web MIDI indisponível aqui. Use seu pedal em modo Teclado Bluetooth (HID).';
      return;
    }
    try {
      midiAccess = await navigator.requestMIDIAccess();
      const bindInputs = () => {
        const names = [];
        for (const input of midiAccess.inputs.values()) {
          names.push(input.name || 'Dispositivo MIDI');
          input.onmidimessage = (msg) => {
            const [status, data1, data2] = msg.data;
            const cmd = status & 0xf0;
            if (cmd === 0x80 || (cmd === 0x90 && data2 === 0) || (cmd === 0xb0 && data2 === 0)) return;
            if (cmd !== 0x90 && cmd !== 0xb0 && cmd !== 0xc0) return;
            const code = `MIDI-${cmd.toString(16)}-${data1}`;
            const label = cmd === 0xc0 ? `MIDI PC #${data1}` : cmd === 0xb0 ? `MIDI CC #${data1}` : `MIDI Note #${data1}`;
            if (learningAction) handleLearnedSignal({ type: 'midi', code, label });
            else triggerPedalActionIfMatched('midi', code);
          };
        }
        statusEl.textContent = names.length
          ? `Conectado: ${names.join(', ')} — pronto!`
          : 'MIDI ativado! Conecte seu pedal MIDI via USB/Bluetooth.';
      };
      bindInputs();
      midiAccess.onstatechange = bindInputs;
      showToast('Web MIDI ativado!');
    } catch {
      statusEl.textContent = 'Permissão MIDI negada ou indisponível.';
    }
  }

  // =========================================================
  // TOUCH SWIPE IN STAGE VIEW (Phone / Tablet)
  // =========================================================
  function setupStageSwipe() {
    const canvas = document.getElementById('stageCanvas');
    let startX = 0;
    let startY = 0;
    canvas.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    }, { passive: true });
    canvas.addEventListener('touchend', (e) => {
      if (e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      if (Math.abs(dx) > 75 && Math.abs(dx) > Math.abs(dy) * 1.6) {
        stageSwipeConsumed = true;
        if (dx < 0) stageStepNext();
        else stageStepPrev();
      }
    }, { passive: true });
  }

  // =========================================================
  // MOBILE SIMULATION & RESPONSIVE MODE
  // =========================================================
  function setEditorPreviewOpen(open, moveFocus = true) {
    const editor = document.getElementById('viewEditor');
    const show = document.getElementById('btnShowEditorPreview');
    editor.classList.toggle('editor-preview-open', open);
    show.setAttribute('aria-expanded', String(open));
    if (moveFocus) {
      const target = open ? document.getElementById('btnBackToEditor') : show;
      target.focus();
    }
  }

  function applyMobileClass() {
    const isNarrow = window.innerWidth <= 820;
    const mobileActive = isMobileSim || isNarrow;
    document.body.classList.toggle('is-android-apk', IS_ANDROID_APK);
    document.body.classList.toggle('mobile-sim', isMobileSim);
    document.body.classList.toggle('is-mobile-ui', mobileActive);
    if (!isMobileSim && window.innerWidth > 1120) setEditorPreviewOpen(false, false);

    const btn = document.getElementById('btnToggleMobilePreview');
    if (btn) btn.textContent = isMobileSim ? 'Voltar ao PC' : 'Celular';
    if (IS_ANDROID_APK) {
      document.getElementById('brandSubTag').textContent = 'Android Offline';
    } else if (isMobileSim) {
      document.getElementById('brandSubTag').textContent = 'Prévia APK';
    } else {
      document.getElementById('brandSubTag').textContent = 'Studio & Stage';
    }
    if (mobileActive) {
      document.getElementById('stageDrawer').classList.add('collapsed');
    }
    updateOfflineStrip();
    if (state.activeView === 'stage') renderStageView();
  }

  // =========================================================
  // DIALOG FALLBACK FOR BROWSERS WITHOUT <dialog closedby>
  // =========================================================
  function setupDialogFallbacks() {
    document.querySelectorAll('dialog').forEach((dialog) => {
      dialog.addEventListener('close', () => { dialog.returnValue = ''; });
    });
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e, dialog) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      document.querySelectorAll('dialog[closedby="any"]').forEach((dialog) => {
        let pressedOutside = false;
        dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, dialog); });
        dialog.addEventListener('pointerup', (e) => {
          if (pressedOutside && outside(e, dialog)) dialog.close();
        });
      });
    }
  }

  // =========================================================
  // EVENT WIRING
  // =========================================================
  function wireEvents() {
    document.querySelectorAll('.nav-pill').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    document.querySelectorAll('[data-mview]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.mview));
    });

    // Wi-Fi Modal
    const wifiDialog = document.getElementById('wifiDialog');
    const openWifiModal = () => {
      document.getElementById('wifiSyncFeedback').textContent = '';
      refreshWifiModalUI();
      wifiDialog.showModal();
    };
    document.getElementById('btnOpenWifiModal').addEventListener('click', openWifiModal);
    document.getElementById('btnStripWifiSync').addEventListener('click', openWifiModal);
    document.getElementById('btnMobileNavWifi').addEventListener('click', openWifiModal);

    document.getElementById('wifiOnlyToggle').addEventListener('change', (e) => {
      state.wifi.onlyOnWifi = e.target.checked;
      saveState(true);
      refreshWifiModalUI();
    });
    document.getElementById('btnSyncNowWifi').addEventListener('click', triggerWifiSync);
    document.getElementById('btnPublishPcNow').addEventListener('click', () => publishToPcWifiServer(false));
    document.getElementById('btnCopyApkUrl').addEventListener('click', async () => {
      const url = document.getElementById('pcApkBox').dataset.apkUrl || '';
      if (!url) return;
      try {
        await navigator.clipboard.writeText(url);
        showToast('Link do APK copiado! Abra no navegador do celular no Wi-Fi.');
      } catch {
        showToast(url);
      }
    });

    // Toggle Mobile APK Preview on PC
    const toggleMobileSim = () => {
      isMobileSim = !isMobileSim;
      applyMobileClass();
      if (isMobileSim) {
        switchView('setlist');
        showToast('Prévia da tela do Celular / APK ativada!');
      }
    };
    document.getElementById('btnToggleMobilePreview').addEventListener('click', toggleMobileSim);
    document.getElementById('btnDialogToggleMobile').addEventListener('click', () => {
      wifiDialog.close();
      toggleMobileSim();
    });

    // Editor controls
    document.getElementById('editorSearchInput').addEventListener('input', renderEditorLibrary);

    const bindSongMeta = (elId, field) => {
      document.getElementById(elId).addEventListener('input', (e) => {
        const song = getActiveSong();
        if (!song) return;
        song[field] = e.target.value;
        saveState();
        renderEditorLibrary();
        renderEditorPreview();
      });
    };
    bindSongMeta('songTitleInput', 'title');
    bindSongMeta('songArtistInput', 'artist');
    bindSongMeta('songKeyInput', 'key');
    bindSongMeta('songBpmInput', 'bpm');

    const transposeActiveSong = (semitones) => {
      const song = getActiveSong();
      if (!song) return;
      transposeSong(song, semitones);
      saveState();
      renderEditor();
      showToast(`Tom transposto (${semitones > 0 ? '+½' : '−½'}) → ${song.key || ''}`);
    };
    document.getElementById('btnTransposeUp').addEventListener('click', () => transposeActiveSong(1));
    document.getElementById('btnTransposeDown').addEventListener('click', () => transposeActiveSong(-1));

    document.getElementById('btnNewSong').addEventListener('click', () => {
      const newSong = {
        id: uid('song'), title: 'NOVA MÚSICA', artist: '', key: 'G', bpm: '', accent: '#f0b443',
        blocks: [
          { ...deepClone(DATA.BLOCK_PRESETS.intro), id: uid('blk') },
          { ...deepClone(DATA.BLOCK_PRESETS.verso), id: uid('blk') },
          { ...deepClone(DATA.BLOCK_PRESETS.refrao), id: uid('blk') },
        ],
      };
      state.songs.unshift(newSong);
      state.activeSongId = newSong.id;
      saveState();
      renderEditor();
      document.getElementById('songTitleInput').focus();
      showToast('Nova cifra criada!');
    });

    document.getElementById('btnDeleteSong').addEventListener('click', () => {
      const song = getActiveSong();
      if (!song) return;
      if (!confirm(`Excluir "${song.title}"?`)) return;
      state.songs = state.songs.filter((s) => s.id !== song.id);
      state.setlists.forEach((sl) => {
        sl.items = sl.items.filter((i) => i.type !== 'song' || i.songId !== song.id);
      });
      state.activeSongId = state.songs[0]?.id || null;
      saveState();
      renderEditor();
      showToast('Música excluída.');
    });

    document.getElementById('btnOpenCurrentInStage').addEventListener('click', () => {
      const song = getActiveSong();
      if (!song) return;
      const playable = getPlayableStageSongs();
      const idx = playable.findIndex((p) => p.song.id === song.id);
      if (idx >= 0) {
        state.stageSongIndex = idx;
      } else {
        const sl = getActiveSetlist();
        if (sl) {
          sl.items.push({ id: uid('it'), type: 'song', songId: song.id });
          saveState();
          state.stageSongIndex = getPlayableStageSongs().length - 1;
        }
      }
      switchView('stage');
    });

    document.querySelectorAll('[data-add-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const song = getActiveSong();
        if (!song) return;
        const preset = DATA.BLOCK_PRESETS[btn.dataset.addPreset];
        if (!preset) return;
        song.blocks.push({ ...deepClone(preset), id: uid('blk') });
        saveState();
        renderEditorBlocks();
        renderEditorPreview();
        const container = document.getElementById('blocksContainer');
        container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
      });
    });

    // Font selector (Editor & Stage — offline embedded rounded fonts!)
    const handleFontChange = (fontVal) => {
      state.sheetFont = fontVal;
      saveState();
      renderEditorPreview();
      if (state.activeView === 'stage') renderStageView();
      const ef = document.getElementById('editorFontSelect');
      const sf = document.getElementById('stageFontSelect');
      if (ef) ef.value = fontVal;
      if (sf) sf.value = fontVal;
    };
    document.getElementById('editorFontSelect').addEventListener('change', (e) => handleFontChange(e.target.value));
    document.getElementById('stageFontSelect').addEventListener('change', (e) => handleFontChange(e.target.value));

    // Shared Floating Color Picker Popover
    const colorPop = document.getElementById('colorPopover');
    document.getElementById('btnCloseColorPopover').addEventListener('click', closeColorPopover);
    document.getElementById('colorPopoverCustomInput').addEventListener('input', (e) => {
      applyPopoverColor(e.target.value);
    });
    document.getElementById('btnColorPopoverNone').addEventListener('click', () => {
      applyPopoverColor('');
      closeColorPopover();
    });
    document.addEventListener('pointerdown', (e) => {
      if (colorPop.hidden) return;
      if (colorPop.contains(e.target)) return;
      if (e.target.closest?.('[data-open-color]')) return;
      closeColorPopover();
    });
    document.getElementById('blocksContainer').addEventListener('scroll', closeColorPopover, { passive: true });

    document.getElementById('btnShowEditorPreview').addEventListener('click', () => {
      closeColorPopover();
      setEditorPreviewOpen(true);
    });
    document.getElementById('btnBackToEditor').addEventListener('click', () => setEditorPreviewOpen(false));
    document.getElementById('previewLightBtn').addEventListener('click', () => {
      state.previewTheme = 'light'; saveState(true); renderEditorPreview();
    });
    document.getElementById('previewDarkBtn').addEventListener('click', () => {
      state.previewTheme = 'dark'; saveState(true); renderEditorPreview();
    });
    document.getElementById('btnPrintSheet').addEventListener('click', () => window.print());

    // Setlist View
    document.getElementById('setlistPoolSearch').addEventListener('input', renderSetlistPool);
    document.getElementById('setlistNameInput').addEventListener('input', (e) => {
      const sl = getActiveSetlist(); if (!sl) return;
      sl.name = e.target.value; saveState(); renderSetlistTabs();
    });
    document.getElementById('setlistBandInput').addEventListener('input', (e) => {
      const sl = getActiveSetlist(); if (!sl) return;
      sl.band = e.target.value; saveState(); renderSetlistTabs();
    });

    document.getElementById('btnNewSetlist').addEventListener('click', () => {
      const sl = {
        id: uid('set'), name: `Novo Show ${state.setlists.length + 1}`, band: 'Repertório Sr Lakes',
        items: [{ id: uid('it'), type: 'divider', title: 'Abertura' }],
      };
      state.setlists.unshift(sl);
      state.activeSetlistId = sl.id;
      saveState();
      renderSetlistView();
      showToast('Novo repertório criado!');
    });

    document.getElementById('btnDeleteSetlist').addEventListener('click', () => {
      const sl = getActiveSetlist();
      if (!sl || state.setlists.length <= 1) { showToast('Mantenha pelo menos um repertório.'); return; }
      if (!confirm(`Excluir o repertório "${sl.name}"?`)) return;
      state.setlists = state.setlists.filter((s) => s.id !== sl.id);
      state.activeSetlistId = state.setlists[0]?.id || null;
      saveState();
      renderSetlistView();
    });

    const setlistCardsEl = document.getElementById('setlistCards');
    setlistCardsEl.addEventListener('dragover', (e) => {
      if (!draggedSetItem || draggedSetItem.source !== 'pool') return;
      e.preventDefault();
      setlistCardsEl.classList.add('drop-target-active');
    });
    setlistCardsEl.addEventListener('dragleave', (e) => {
      if (e.target === setlistCardsEl) setlistCardsEl.classList.remove('drop-target-active');
    });
    setlistCardsEl.addEventListener('drop', (e) => {
      setlistCardsEl.classList.remove('drop-target-active');
      if (!draggedSetItem || draggedSetItem.source !== 'pool') return;
      e.preventDefault();
      const sl = getActiveSetlist(); if (!sl) return;
      sl.items.push({ id: uid('it'), type: 'song', songId: draggedSetItem.id });
      draggedSetItem = null;
      saveState(); renderSetlistView();
      showToast('Música adicionada ao final do show!');
    });

    const dividerDialog = document.getElementById('dividerDialog');
    const dividerInput = document.getElementById('dividerTitleInput');
    document.getElementById('btnAddDivider').addEventListener('click', () => {
      dividerInput.value = ''; dividerDialog.showModal();
    });
    dividerDialog.querySelectorAll('.chip-fill').forEach((btn) => {
      btn.addEventListener('click', () => { dividerInput.value = btn.dataset.fill; dividerInput.focus(); });
    });
    dividerDialog.addEventListener('close', () => {
      if (dividerDialog.returnValue === 'confirm' && dividerInput.value.trim()) {
        const sl = getActiveSetlist();
        if (sl) {
          sl.items.push({ id: uid('it'), type: 'divider', title: dividerInput.value.trim() });
          saveState(); renderSetlistView();
        }
      }
    });

    document.getElementById('btnCopySetlistText').addEventListener('click', async () => {
      const sl = getActiveSetlist(); if (!sl) return;
      const lines = [`*${sl.name}*`, sl.band ? `_${sl.band}_` : '', ''];
      let n = 1;
      for (const item of sl.items) {
        if (item.type === 'divider') lines.push(`\n*${item.title}*`);
        else {
          const song = getSong(item.songId);
          if (song) { lines.push(`${n}. ${song.title} ${song.artist ? `(${song.artist}) ` : ''}*${song.key || ''}*`); n++; }
        }
      }
      try {
        await navigator.clipboard.writeText(lines.join('\n').trim());
        showToast('Roteiro copiado para o WhatsApp!');
      } catch { showToast('Não foi possível copiar automaticamente.'); }
    });

    document.getElementById('btnPrintSetlist').addEventListener('click', () => window.print());
    document.getElementById('btnPlaySetlist').addEventListener('click', () => {
      state.stageSongIndex = 0; switchView('stage');
    });

    // Stage controls
    document.getElementById('stageOptions').addEventListener('toggle', () => {
      if (document.getElementById('viewStage').classList.contains('hud-visible')) setStageHudVisible(true);
    });
    document.getElementById('btnExitStage').addEventListener('click', () => {
      switchView(lastNonStageView || 'setlist');
    });
    document.getElementById('btnStageWifi').addEventListener('click', openWifiModal);
    document.getElementById('stageCornerHint').addEventListener('click', (e) => {
      e.stopPropagation();
      setStageHudVisible(true);
    });
    document.getElementById('stageCanvas').addEventListener('click', () => {
      if (stageSwipeConsumed) { stageSwipeConsumed = false; return; }
      const stageView = document.getElementById('viewStage');
      const drawer = document.getElementById('stageDrawer');
      if (!drawer.classList.contains('collapsed')) {
        drawer.classList.add('collapsed');
        return;
      }
      setStageHudVisible(!stageView.classList.contains('hud-visible'));
    });

    document.getElementById('btnAutoFit').addEventListener('click', () => {
      state.stageAutoFit = !state.stageAutoFit;
      saveState(true);
      renderStageView();
      showToast(state.stageAutoFit ? 'Ajuste automático ativado.' : 'Tamanho da cifra ajustado manualmente.');
    });

    document.getElementById('stageSetlistSelect').addEventListener('change', (e) => {
      state.activeSetlistId = e.target.value; state.stageSongIndex = 0;
      saveState(true); renderStageView();
    });
    document.getElementById('btnToggleDrawer').addEventListener('click', () => {
      document.getElementById('stageDrawer').classList.toggle('collapsed');
    });
    document.getElementById('btnCloseDrawer').addEventListener('click', () => {
      document.getElementById('stageDrawer').classList.add('collapsed');
    });
    document.getElementById('btnFontUp').addEventListener('click', () => {
      state.stageAutoFit = false;
      state.stageFontScale = Math.min(1.8, +(state.stageFontScale + 0.1).toFixed(2));
      saveState(true); renderStageView();
    });
    document.getElementById('btnFontDown').addEventListener('click', () => {
      state.stageAutoFit = false;
      state.stageFontScale = Math.max(0.55, +(state.stageFontScale - 0.1).toFixed(2));
      saveState(true); renderStageView();
    });
    document.getElementById('btnCols1').addEventListener('click', () => {
      state.stageCols = 1; saveState(true); renderStageView();
    });
    document.getElementById('btnCols2').addEventListener('click', () => {
      state.stageCols = 2; saveState(true); renderStageView();
    });
    document.getElementById('btnStageTheme').addEventListener('click', () => {
      state.stageTheme = state.stageTheme === 'light' ? 'dark' : 'light';
      saveState(true); renderStageView();
    });
    document.getElementById('btnAutoScroll').addEventListener('click', () => {
      if (state.stageAutoFit) {
        state.stageAutoFit = false;
        renderStageView();
      }
      toggleAutoScroll();
    });
    let androidFs = IS_ANDROID_APK;
    document.getElementById('btnFullscreen').addEventListener('click', () => {
      if (IS_ANDROID_APK && typeof window.AndroidBridge.setFullscreen === 'function') {
        androidFs = !androidFs;
        window.AndroidBridge.setFullscreen(androidFs);
        return;
      }
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
      else document.exitFullscreen?.().catch(() => {});
    });
    document.getElementById('btnStagePrev').addEventListener('click', stageStepPrev);
    document.getElementById('btnStageNext').addEventListener('click', stageStepNext);

    // Android hardware Back button handler
    window.onAndroidBackPressed = () => {
      const openDialog = document.querySelector('dialog[open]');
      if (openDialog) { openDialog.close(); return true; }
      const drawer = document.getElementById('stageDrawer');
      if (state.activeView === 'stage' && !drawer.classList.contains('collapsed')) {
        drawer.classList.add('collapsed');
        return true;
      }
      if (state.activeView === 'stage') {
        switchView('setlist');
        return true;
      }
      return false;
    };

    // Pedal modal
    const pedalDialog = document.getElementById('pedalDialog');
    const openPedalModal = () => { cancelPedalLearn(); updatePedalHudLabels(); pedalDialog.showModal(); };
    document.getElementById('btnOpenPedalModal').addEventListener('click', openPedalModal);
    document.getElementById('btnStagePedalSetup').addEventListener('click', openPedalModal);
    pedalDialog.addEventListener('close', cancelPedalLearn);

    document.getElementById('pedalSmartScrollToggle').addEventListener('change', (e) => {
      state.pedal.smartScroll = e.target.checked; saveState(); updatePedalHudLabels();
    });
    document.getElementById('pedalVolumeKeysToggle').addEventListener('change', (e) => {
      state.pedal.volumeKeys = e.target.checked; saveState(); updatePedalHudLabels();
    });
    pedalDialog.querySelectorAll('[data-learn-action]').forEach((btn) => {
      btn.addEventListener('click', () => startPedalLearn(btn.dataset.learnAction));
    });
    document.getElementById('btnCancelLearn').addEventListener('click', cancelPedalLearn);
    document.getElementById('btnConnectMidi').addEventListener('click', connectWebMidi);
    document.getElementById('btnResetPedalDefaults').addEventListener('click', () => {
      state.pedal = { ...deepClone(DATA.DEFAULT_PEDAL), volumeKeys: false };
      saveState(); updatePedalHudLabels(); showToast('Pedal restaurado!');
    });

    // Backup modal
    const backupDialog = document.getElementById('backupDialog');
    document.getElementById('btnOpenBackupModal').addEventListener('click', () => backupDialog.showModal());
    document.getElementById('btnExportJson').addEventListener('click', () => {
      const payload = { app: 'CifraPalco', exportedAt: new Date().toISOString(), songs: state.songs, setlists: state.setlists, pedal: state.pedal };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `cifrapalco-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Backup baixado!');
    });
    document.getElementById('importJsonInput').addEventListener('change', (e) => {
      const file = e.target.files?.[0]; if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (!Array.isArray(parsed.songs) || !Array.isArray(parsed.setlists)) throw new Error('inválido');
          state.songs = parsed.songs; state.setlists = parsed.setlists;
          if (parsed.pedal) state.pedal = { ...state.pedal, ...parsed.pedal };
          state.activeSongId = state.songs[0]?.id || null;
          state.activeSetlistId = state.setlists[0]?.id || null;
          saveState(); backupDialog.close(); switchView(state.activeView);
          showToast(`Importado: ${state.songs.length} músicas!`);
        } catch { showToast('Arquivo .json inválido.'); }
      };
      reader.readAsText(file);
      e.target.value = '';
    });
    document.getElementById('btnResetSampleData').addEventListener('click', () => {
      if (!confirm('Restaurar os exemplos iniciais?')) return;
      localStorage.removeItem(STORAGE_KEY);
      if (IS_ANDROID_APK) { try { window.AndroidBridge.saveOfflineData(''); } catch {} }
      state = loadState(); saveState(); backupDialog.close(); switchView('editor');
      showToast('Exemplos restaurados!');
    });

    window.addEventListener('resize', applyMobileClass);
    window.addEventListener('online', updateOfflineStrip);
    window.addEventListener('offline', updateOfflineStrip);
  }

  // =========================================================
  // INIT
  // =========================================================
  setupDialogFallbacks();
  setupStageSwipe();
  wireEvents();
  updatePedalHudLabels();
  applyMobileClass();
  switchView(state.activeView || (IS_ANDROID_APK ? 'stage' : 'editor'));

  // No PC: antes de publicar qualquer coisa, compara com o cifrapalco-db.json do servidor.
  // Assim abrir o app em outro navegador (ou depois de limpar o navegador) nunca apaga o repertório.
  async function reconcileWithPcServer() {
    let db = null;
    try {
      const res = await fetch('/api/sync', { cache: 'no-store' });
      if (res.ok) db = await res.json();
    } catch {
      db = null;
    }
    if (!db) { pcReconciled = true; return; } // servidor desligado: segue só com o navegador

    pcReconciled = true;
    if (!db.ok || !Array.isArray(db.songs) || !Array.isArray(db.setlists)) {
      publishToPcWifiServer(true); // PC ainda sem repertório: envia o deste navegador
      return;
    }

    const sameContent = JSON.stringify(db.songs) === JSON.stringify(state.songs)
      && JSON.stringify(db.setlists) === JSON.stringify(state.setlists);
    rememberServerVersion(db.dataSavedAt, db.songs, db.setlists);
    if (sameContent) {
      if (!state.dataSavedAt && db.dataSavedAt) { state.dataSavedAt = db.dataSavedAt; saveState(true); }
      if (!db.dataSavedAt && state.dataSavedAt) publishToPcWifiServer(true);
      return;
    }

    let useServer;
    if (state.loadedFromDefaults) {
      useServer = true;
    } else if (db.dataSavedAt && state.dataSavedAt) {
      useServer = db.dataSavedAt > state.dataSavedAt;
    } else {
      useServer = confirm(
        'O repertório salvo no computador é diferente do que está neste navegador.\n\n'
        + `• Computador (cifrapalco-db.json): ${db.songs.length} músicas, ${db.setlists.length} repertórios`
        + (db.serverUpdatedAt ? `, salvo em ${formatDateTimePt(db.serverUpdatedAt)}` : '') + '\n'
        + `• Este navegador: ${state.songs.length} músicas, ${state.setlists.length} repertórios\n\n`
        + 'OK = usar o do computador\nCancelar = manter o deste navegador (substitui o do computador)',
      );
    }

    if (useServer) {
      state.songs = db.songs;
      state.setlists = db.setlists;
      if (db.pedal) state.pedal = { ...state.pedal, ...db.pedal };
      if (db.sheetFont) state.sheetFont = db.sheetFont;
      state.activeSetlistId = db.activeSetlistId && db.setlists.some((s) => s.id === db.activeSetlistId)
        ? db.activeSetlistId : (db.setlists[0]?.id || null);
      if (!state.songs.some((s) => s.id === state.activeSongId)) state.activeSongId = state.songs[0]?.id || null;
      state.stageSongIndex = 0;
      state.dataSavedAt = db.dataSavedAt || new Date().toISOString();
      state.loadedFromDefaults = false;
      saveState(true);
      switchView(state.activeView);
      showToast(`Repertório carregado do computador (${state.songs.length} músicas).`);
    } else {
      if (!state.dataSavedAt) state.dataSavedAt = new Date().toISOString();
      saveState(true);
      publishToPcWifiServer(true);
    }
  }

  if (SERVIDOR_PC) {
    reconcileWithPcServer();
    // Confere a cada 4 s (e ao voltar para a janela) se o repertório mudou por fora, ex.: pelo Claude
    setInterval(pollPcServerForChanges, 4000);
    window.addEventListener('focus', pollPcServerForChanges);
    document.addEventListener('visibilitychange', pollPcServerForChanges);
  } else {
    pcReconciled = true;
  }

  // =========================================================
  // ATUALIZAÇÃO AUTOMÁTICA PELA INTERNET (repertório no GitHub da banda, via site)
  // • Celular da banda: busca sozinho, sem configurar nada, e só traz as músicas
  //   que o admin colocou ou mudou desde a última vez. O resto fica como está.
  // • Admin (login do painel do site): o que ele cifra vai para todos.
  //   No PC quem conversa com o site é o servidor (server.py); no celular, o app.
  // =========================================================
  function nuvemCfg() {
    try { return JSON.parse(localStorage.getItem(NUVEM_KEY) || '{}') || {}; } catch { return {}; }
  }
  function nuvemGuardar(cfg) {
    try { localStorage.setItem(NUVEM_KEY, JSON.stringify(cfg)); } catch {}
  }

  async function nuvemStatus() {
    if (NUVEM_NO_APARELHO) {
      const c = nuvemCfg();
      return { admin: !!c.chave, ligado: true, ultimoSync: c.ultimoSync, erro: c.erro };
    }
    try {
      const r = await fetch('/api/nuvem', { cache: 'no-store' });
      const st = r.ok ? await r.json() : {};
      return { admin: !!st.conectado, ligado: !!st.conectado, ultimoSync: st.ultimoSync, erro: st.erro };
    } catch {
      return { admin: false, ligado: false, erro: 'Sem conexão com o servidor do PC.' };
    }
  }

  function nuvemPintar(st) {
    nuvemUltimoStatus = st;
    const dot = document.getElementById('nuvemStatusDot');
    if (dot) dot.className = `status-dot ${st.ligado ? (st.erro ? 'status-dot--gold' : 'status-dot--ready') : ''}`;
    const badge = document.getElementById('nuvemBadge');
    if (!badge) return;
    badge.textContent = !st.ligado ? 'Desligado neste PC' : st.erro ? 'Sem internet agora' : st.admin ? 'Admin · enviando e recebendo' : 'Recebendo automático';
    badge.className = `wifi-pill ${st.ligado && !st.erro ? 'wifi-pill--ok' : 'wifi-pill--warn'}`;
    const quando = st.ultimoSync ? `Última atualização: ${formatDateTimePt(st.ultimoSync)}.` : 'Buscando...';
    document.getElementById('nuvemDesc').textContent = st.erro
      ? `${st.erro} As músicas que já estão aqui continuam funcionando.`
      : !st.ligado
        ? 'Neste PC a atualização pela internet liga quando o admin entra (abaixo).'
        : st.admin
          ? `${quando} O que você cifrar aqui vai sozinho para os celulares da banda.`
          : `${quando} Músicas novas ou mudadas pelo admin chegam sozinhas.`;
    document.getElementById('nuvemEntrarPanel').hidden = !!st.admin;
    document.getElementById('nuvemConectadoPanel').hidden = !st.ligado;
    document.getElementById('btnNuvemSair').hidden = !st.admin;
  }

  async function nuvemAtualizarTela() { nuvemPintar(await nuvemStatus()); }

  // Celular: uma rodada. Admin junta e manda; banda só traz o que mudou no site.
  async function nuvemSincronizarAparelho(manual = false) {
    if (!NUVEM_NO_APARELHO || nuvemOcupada) return;
    const cfg = nuvemCfg();
    const net = getNetworkStatusInfo();
    if (!net.connected) return;
    if (!manual && state.wifi.onlyOnWifi && net.onCellular) return;
    nuvemOcupada = true;
    const admin = !!cfg.chave;
    const url = cfg.url || NUVEM_URL;
    const cab = admin ? { Authorization: `Bearer ${cfg.chave}`, 'Content-Type': 'application/json' } : {};
    const enc = (x) => JSON.stringify(x);
    try {
      for (let tentativa = 0; tentativa < 3; tentativa++) {
        const r = await fetch(`${url}/api/cifras`, { headers: cab, cache: 'no-store' });
        if (!r.ok) throw new Error(`o site respondeu ${r.status}`);
        const { dados, versao } = await r.json();
        const remoto = { songs: dados?.songs || [], setlists: dados?.setlists || [] };
        const base = cfg.base || null;
        let juntos;
        let novas = [];
        if (admin) {
          const b = base || { songs: [], setlists: [] };
          const songsM = mergeById(b.songs, state.songs, remoto.songs, true);
          const setsM = mergeById(b.setlists, state.setlists, remoto.setlists, false);
          juntos = { songs: songsM.items, setlists: setsM.items };
          novas = songsM.added;
          if (enc(juntos) !== enc(remoto)) {
            const mudadas = juntos.songs.filter((s) => !b.songs.some((x) => enc(x) === enc(s)));
            const resumo = mudadas.length ? `${mudadas.slice(0, 3).map((s) => s.title).join(', ')} (celular)` : 'repertório atualizado pelo celular';
            const p = await fetch(`${url}/api/cifras`, { method: 'PUT', headers: cab, body: JSON.stringify({ dados: juntos, versao, resumo }) });
            if (p.status === 409) continue;
            if (p.status === 401) {
              nuvemGuardar({ ...nuvemCfg(), chave: null, erro: null });
              throw new Error('a senha do painel mudou; entre de novo como admin');
            }
            if (!p.ok) throw new Error(`o site recusou (${p.status})`);
          }
        } else {
          // Só o que o admin colocou ou mudou desde a última vez entra (ou é trocado) aqui
          const antes = new Map(((base && base.songs) || []).map((s) => [s.id, enc(s)]));
          const antesSets = new Map(((base && base.setlists) || []).map((s) => [s.id, enc(s)]));
          const mudouSongs = remoto.songs.filter((s) => antes.get(s.id) !== enc(s));
          const mudouSets = remoto.setlists.filter((s) => antesSets.get(s.id) !== enc(s));
          const trocar = (lista, chegaram, noInicio) => {
            const porId = new Map(chegaram.map((x) => [x.id, x]));
            const ficou = lista.map((x) => porId.get(x.id) || x);
            const ids = new Set(lista.map((x) => x.id));
            const novos = chegaram.filter((x) => !ids.has(x.id));
            return noInicio ? [...novos, ...ficou] : [...ficou, ...novos];
          };
          const idsAqui = new Set(state.songs.map((s) => s.id));
          novas = mudouSongs.filter((s) => !idsAqui.has(s.id));
          juntos = { songs: trocar(state.songs, mudouSongs, true), setlists: trocar(state.setlists, mudouSets, false) };
        }
        if (enc(juntos.songs) !== enc(state.songs) || enc(juntos.setlists) !== enc(state.setlists)) {
          state.songs = juntos.songs;
          state.setlists = juntos.setlists;
          if (!state.songs.some((s) => s.id === state.activeSongId)) state.activeSongId = state.songs[0]?.id || null;
          if (!state.setlists.some((s) => s.id === state.activeSetlistId)) state.activeSetlistId = state.setlists[0]?.id || null;
          saveState(true);
          refreshViewsSafely();
          const nomes = novas.map((s) => s.title).filter(Boolean);
          if (nomes.length) showToast(`Música nova: ${nomes.slice(0, 3).join(', ')}${nomes.length > 3 ? '…' : ''}`);
        }
        nuvemGuardar({ ...nuvemCfg(), base: admin ? juntos : remoto, erro: null, ultimoSync: new Date().toISOString() });
        return;
      }
      throw new Error('o repertório mudou várias vezes seguidas');
    } catch (err) {
      const msg = String(err.message || err);
      nuvemGuardar({ ...nuvemCfg(), erro: /fetch|network|site respondeu 5/i.test(msg) ? 'Sem conexão com a internet.' : `Não consegui atualizar: ${msg}.` });
    } finally {
      nuvemOcupada = false;
      if (document.getElementById('nuvemDialog')?.open) nuvemAtualizarTela();
      else if (nuvemUltimoStatus) nuvemPintar(await nuvemStatus());
    }
  }

  function agendarNuvemAparelho(ms = 10000) {
    if (!NUVEM_NO_APARELHO) return;
    clearTimeout(nuvemTimer);
    nuvemTimer = setTimeout(() => nuvemSincronizarAparelho(false), ms);
  }

  async function nuvemEntrar(email, senha) {
    const fb = document.getElementById('nuvemFeedback');
    fb.textContent = 'Entrando...';
    try {
      if (NUVEM_NO_APARELHO) {
        const r = await fetch(`${NUVEM_URL}/api/cifras/entrar`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, senha }),
        });
        const corpo = await r.json().catch(() => ({}));
        if (!r.ok || !corpo.chave) throw new Error(r.status === 401 ? 'E-mail ou senha do painel não conferem.' : (corpo.erro || `O site respondeu ${r.status}.`));
        // Vira admin: a partir daqui o que estiver neste aparelho também sobe
        nuvemGuardar({ ...nuvemCfg(), url: NUVEM_URL, chave: corpo.chave, base: nuvemCfg().base || null, erro: null });
        await nuvemSincronizarAparelho(true);
      } else {
        const r = await fetch('/api/nuvem/entrar', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, senha }),
        });
        const corpo = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(corpo.erro || `O servidor respondeu ${r.status}.`);
        pollPcServerForChanges();
      }
      fb.textContent = 'Pronto! Você é o admin: o que cifrar aqui vai para a banda.';
      document.getElementById('nuvemSenha').value = '';
    } catch (err) {
      fb.textContent = err.message || 'Não consegui entrar.';
    }
    nuvemAtualizarTela();
  }

  {
    const nuvemDialog = document.getElementById('nuvemDialog');
    const abrirNuvem = () => {
      document.getElementById('nuvemFeedback').textContent = '';
      nuvemAtualizarTela();
      nuvemDialog.showModal();
    };
    document.getElementById('btnOpenNuvemModal').addEventListener('click', abrirNuvem);
    document.getElementById('btnWifiAbrirNuvem').addEventListener('click', () => {
      document.getElementById('wifiDialog').close();
      abrirNuvem();
    });
    document.getElementById('nuvemEntrarForm').addEventListener('submit', (e) => {
      e.preventDefault();
      nuvemEntrar(document.getElementById('nuvemEmail').value.trim(), document.getElementById('nuvemSenha').value);
    });
    document.getElementById('btnNuvemSync').addEventListener('click', async () => {
      const fb = document.getElementById('nuvemFeedback');
      fb.textContent = 'Atualizando...';
      if (NUVEM_NO_APARELHO) {
        await nuvemSincronizarAparelho(true);
      } else {
        await fetch('/api/nuvem/sincronizar', { method: 'POST' }).catch(() => {});
        pollPcServerForChanges();
      }
      const st = await nuvemStatus();
      nuvemPintar(st);
      fb.textContent = st.erro ? '' : 'Pronto, tudo atualizado.';
    });
    document.getElementById('btnNuvemSair').addEventListener('click', async () => {
      if (!confirm('Sair do modo admin neste aparelho? Ele continua recebendo as músicas, só para de enviar.')) return;
      if (NUVEM_NO_APARELHO) nuvemGuardar({ ...nuvemCfg(), chave: null, erro: null });
      else await fetch('/api/nuvem/sair', { method: 'POST' }).catch(() => {});
      document.getElementById('nuvemFeedback').textContent = 'Saiu do modo admin.';
      nuvemAtualizarTela();
    });

    nuvemAtualizarTela();
    setInterval(() => { if (document.visibilityState === 'visible') nuvemAtualizarTela(); }, 15000);
    if (NUVEM_NO_APARELHO) {
      setTimeout(() => nuvemSincronizarAparelho(false), 3000);
      setInterval(() => { if (document.visibilityState === 'visible') nuvemSincronizarAparelho(false); }, 60000);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') agendarNuvemAparelho(1500); });
    }
  }
  // Versão web: pede ao navegador para não apagar a tela no palco (e pede de novo ao voltar para o app)
  async function manterTelaAcesa(ligar) {
    try {
      if (ligar && 'wakeLock' in navigator) {
        if (!wakeLockAtual) {
          wakeLockAtual = await navigator.wakeLock.request('screen');
          wakeLockAtual.addEventListener('release', () => { wakeLockAtual = null; });
        }
      } else if (!ligar && wakeLockAtual) {
        await wakeLockAtual.release();
        wakeLockAtual = null;
      }
    } catch {}
  }
  if (IS_WEB_APP) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.activeView === 'stage') manterTelaAcesa(true);
    });
  }

  // Tocar numa parte que tem cifra completa abre/fecha (sem mexer nos controles do palco)
  document.addEventListener('click', (e) => {
    const sec = e.target.closest && e.target.closest('.sheet-block--expansivel');
    if (!sec || e.target.closest('.chord-tap')) return;
    e.stopPropagation();
    const id = sec.dataset.blockId;
    const abrir = !sec.classList.contains('is-aberta');
    if (abrir) blocosAbertos.add(id); else blocosAbertos.delete(id);
    sec.classList.toggle('is-aberta', abrir);
    const dica = sec.querySelector('.sheet-full-hint');
    if (dica) dica.textContent = abrir ? '▴ resumo' : '▾ cifra completa';
    if (state.activeView === 'stage') requestAnimationFrame(() => fitSongToViewport());
  }, true);

  // =========================================================
  // PALCO AO VIVO — no show, o admin transmite a música e a banda acompanha
  // Botão "● Ao vivo" no Modo Palco:
  //   • admin: liga/desliga a transmissão (vermelho = transmitindo)
  //   • banda: liga/desliga seguir o admin (azul = seguindo; vem ligado)
  // =========================================================

  function palcoPrefs() {
    try { return { transmitir: false, seguir: true, ...JSON.parse(localStorage.getItem(PALCO_KEY) || '{}') }; } catch { return { transmitir: false, seguir: true }; }
  }
  function palcoGuardar(p) { try { localStorage.setItem(PALCO_KEY, JSON.stringify(p)); } catch {} }
  function palcoSouAdmin() { return !!(nuvemUltimoStatus && nuvemUltimoStatus.admin); }
  function palcoUrl() { return NUVEM_NO_APARELHO ? (nuvemCfg().url || NUVEM_URL) : NUVEM_URL; }

  function palcoPintar() {
    const btn = document.getElementById('btnPalcoAoVivo');
    const dot = document.getElementById('stageLiveDot');
    if (!btn) return;
    const p = palcoPrefs();
    const admin = palcoSouAdmin();
    const transmitindo = admin && p.transmitir;
    const seguindo = !transmitindo && p.seguir && palcoUltimaResposta && palcoUltimaResposta.ativo
      && Date.now() - (palcoUltimaResposta.ts || 0) < 6 * 3600 * 1000;
    btn.classList.toggle('is-on', transmitindo);
    btn.classList.toggle('is-follow', !transmitindo && p.seguir && !admin);
    btn.textContent = transmitindo ? '● Transmitindo' : admin ? '● Ao vivo' : (p.seguir ? '● Seguindo admin' : '○ Seguir admin');
    if (dot) {
      dot.hidden = !(transmitindo || seguindo);
      dot.classList.toggle('is-follow', !transmitindo);
    }
  }

  function palcoAtual() {
    const playable = getPlayableStageSongs();
    const e = playable[state.stageSongIndex];
    if (!e) return null;
    return { setlistId: state.activeSetlistId || '', itemId: e.itemId || '', songId: e.song.id, titulo: e.song.title, tom: e.song.key || '' };
  }

  async function palcoEnviar(corpo) {
    try {
      if (NUVEM_NO_APARELHO) {
        const c = nuvemCfg();
        if (!c.chave) return;
        await fetch(`${palcoUrl()}/api/palco`, {
          method: 'POST', headers: { Authorization: `Bearer ${c.chave}`, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
        });
      } else {
        await fetch('/api/palco/enviar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
      }
    } catch {}
  }

  // Chamado a cada troca de música no palco: o admin transmitindo avisa a banda
  function palcoTransmitir(forcar = false) {
    if (state.activeView !== 'stage' || !palcoSouAdmin() || !palcoPrefs().transmitir) return;
    const a = palcoAtual();
    if (!a) return;
    const chave = JSON.stringify(a);
    if (!forcar && chave === palcoUltimoEnviado) return;
    palcoUltimoEnviado = chave;
    palcoEnviar({ ...a, ativo: true });
  }

  function palcoAplicar(r) {
    palcoUltimaResposta = r;
    if (!r || !r.ativo || !r.ts || r.ts <= palcoUltimoTs) return;
    palcoUltimoTs = r.ts;
    if (Date.now() - r.ts > 6 * 3600 * 1000) return; // transmissão velha (de outro dia)
    let mudouSetlist = false;
    if (r.setlistId && r.setlistId !== state.activeSetlistId && state.setlists.some((s) => s.id === r.setlistId)) {
      state.activeSetlistId = r.setlistId;
      mudouSetlist = true;
    }
    const playable = getPlayableStageSongs();
    let idx = r.itemId ? playable.findIndex((p) => p.itemId === r.itemId) : -1;
    if (idx < 0) idx = playable.findIndex((p) => p.song.id === r.songId);
    if (idx >= 0) {
      if (idx !== state.stageSongIndex || mudouSetlist) {
        goToStageSong(idx);
        saveState(true);
        showToast(`Admin: ${r.titulo || playable[idx].song.title}`);
      }
    } else if (palcoAvisoForaTs !== r.ts) {
      palcoAvisoForaTs = r.ts;
      showToast(`Admin está em "${r.titulo}" (não está neste repertório)`);
    }
  }

  async function palcoPerguntar() {
    if (state.activeView !== 'stage' || document.visibilityState !== 'visible') return;
    const p = palcoPrefs();
    if (palcoSouAdmin() && p.transmitir) return;
    if (!p.seguir) return;
    // Sem transmissão recente: pergunta mais devagar (a cada ~9 s) para poupar bateria e internet
    const parado = !palcoUltimaResposta || !palcoUltimaResposta.ativo || Date.now() - (palcoUltimaResposta.ts || 0) > 15 * 60 * 1000;
    palcoTick += 1;
    if (parado && palcoTick % 6 !== 1) return;
    try {
      const r = await fetch(`${palcoUrl()}/api/palco`, { cache: 'no-store' });
      if (r.ok) palcoAplicar(await r.json());
    } catch {}
    palcoPintar();
  }

  {
    const palcoDialog = document.getElementById('palcoDialog');
    const abrirQrDoShow = async () => {
      const box = document.getElementById('palcoQr');
      palcoDialog.showModal();
      try {
        if (!window.CifraQR) throw new Error();
        box.innerHTML = `${await window.CifraQR.svg(`${palcoUrl()}/palco/`)}<small>Aponte a câmera do celular</small>`;
      } catch {
        box.textContent = `A banda abre ${palcoUrl()}/palco no celular.`;
      }
    };
    document.getElementById('btnPalcoParar').addEventListener('click', () => {
      const p = palcoPrefs();
      p.transmitir = false;
      palcoGuardar(p);
      palcoEnviar({ ativo: false });
      palcoDialog.close();
      showToast('Transmissão desligada.');
      palcoPintar();
    });

    document.getElementById('btnPalcoAoVivo').addEventListener('click', (e) => {
      e.stopPropagation();
      const p = palcoPrefs();
      if (palcoSouAdmin()) {
        // Admin: liga a transmissão e mostra o QR para a banda (de novo, se já estava ligada)
        if (!p.transmitir) {
          p.transmitir = true;
          palcoGuardar(p);
          palcoUltimoEnviado = '';
          palcoTransmitir(true);
        }
        abrirQrDoShow();
      } else {
        p.seguir = !p.seguir;
        palcoGuardar(p);
        palcoUltimoTs = 0;
        showToast(p.seguir ? 'Seguindo o admin: a música troca junto com a dele.' : 'Parou de seguir o admin.');
        if (p.seguir) { palcoTick = 0; palcoPerguntar(); }
      }
      palcoPintar();
    });
    setInterval(palcoPerguntar, 1500);
    setInterval(palcoPintar, 5000);

    // Integrante leu o QR do show (site → "cifrapalco://palco"): atualiza, abre o palco e segue o admin
    window.cifrapalcoConvite = async (texto) => {
      let dados = null;
      try { dados = typeof texto === 'string' ? JSON.parse(texto) : texto; } catch {}
      if (!dados || dados.acao !== 'palco') return;
      const p = palcoPrefs();
      p.seguir = true;
      palcoGuardar(p);
      palcoUltimoTs = 0;
      palcoTick = 0;
      showToast('Entrando no show do admin...');
      await nuvemSincronizarAparelho(true);
      switchView('stage');
      palcoPerguntar();
    };
    if (IS_ANDROID_APK && typeof window.AndroidBridge.takeConvite === 'function') {
      try {
        const pendente = window.AndroidBridge.takeConvite();
        if (pendente) setTimeout(() => window.cifrapalcoConvite(pendente), 800);
      } catch {}
    }
  }

  // Celular: avisa que o app abriu direito e liga o recebimento automático pelo Wi-Fi
  if (IS_ANDROID_APK) {
    try { if (typeof window.AndroidBridge.appBooted === 'function') window.AndroidBridge.appBooted(); } catch {}
    startPhoneAutoSync();
  }
})();
