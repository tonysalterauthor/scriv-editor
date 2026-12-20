// RTF <-> simple paragraph model, for Scrivener document files.
// A model is { paras: [{ align, runs: [{ text, b, i, u, s }] }], fmt }
// where fmt keeps the original header, font table, colour table, paragraph
// formatting and font, so a saved file keeps the look it had in Scrivener.
(function (root) {
  const SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'header', 'footer',
    'headerl', 'headerr', 'headerf', 'footerl', 'footerr', 'footerf', 'xmlnstbl', 'listtable',
    'listoverridetable', 'fldinst', 'themedata', 'colorschememapping', 'latentstyles', 'datastore',
    'generator', 'rsidtbl', 'mmathPr', 'expandedcolortbl', 'NeXTGraphic', 'object', 'shp',
    'filetbl', 'revtbl', 'pgdsctbl', 'bkmkstart', 'bkmkend', 'footnote', 'annotation', 'atnid',
    'atnauthor', 'atndate', 'atnref', 'nonshppict', 'userprops', 'docvar', 'pn', 'pntext']);
  const PARFMT = new Set(['fi', 'li', 'ri', 'sl', 'slmult', 'sa', 'sb', 'tx', 'pardirnatural',
    'partightenfactor', 'qnatural']);
  const SYM = { emdash: '\u2014', endash: '\u2013', bullet: '\u2022', lquote: '\u2018', rquote: '\u2019',
    ldblquote: '\u201C', rdblquote: '\u201D', tab: '\t', line: '\n', emspace: '\u2003', enspace: '\u2002',
    qmspace: '\u2005', cell: '\t' };

  function decoder(cp) {
    try { return new TextDecoder(cp === 65001 ? 'utf-8' : 'windows-' + cp); }
    catch (e) { try { return new TextDecoder('cp' + cp); } catch (e2) { return new TextDecoder('windows-1252'); } }
  }

  function parse(src) {
    const paras = [];
    let para = { align: 'l', runs: [] };
    const stack = [];
    let st = { skip: false, b: 0, i: 0, u: 0, s: 0, uc: 1, fresh: true, cap: null, start: 0, align: 'l' };
    let dec = decoder(1252), bytes = [], pendingSkip = 0;
    const fmt = { header: '', fonttbl: '', colortbl: '', parfmt: '', f: null, fs: null };
    let sawPard = false, parfmtDone = false, firstGroup = true;

    const add = (t) => {
      if (st.skip || !t) return;
      parfmtDone = true;
      const last = para.runs[para.runs.length - 1];
      if (last && last.b === st.b && last.i === st.i && last.u === st.u && last.s === st.s) last.text += t;
      else para.runs.push({ text: t, b: st.b, i: st.i, u: st.u, s: st.s });
    };
    const flush = () => { if (bytes.length) { const t = dec.decode(new Uint8Array(bytes)); bytes = []; add(t); } };
    const endPara = () => { flush(); para.align = st.align; paras.push(para); para = { align: st.align, runs: [] }; };
    const byte = (n) => { if (pendingSkip > 0) { pendingSkip--; return; } if (!st.skip) bytes.push(n); };

    let i = 0;
    const n = src.length;
    while (i < n) {
      const c = src[i];
      if (c === '{') {
        flush();
        if (firstGroup && stack.length === 1 && !fmt.header) { /* first inner group marks end of header */ }
        stack.push(st);
        st = Object.assign({}, st, { fresh: true, cap: null, start: i });
        i++;
        continue;
      }
      if (c === '}') {
        flush();
        if (st.cap && !fmt[st.cap]) fmt[st.cap] = src.slice(st.start, i + 1);
        st = stack.pop() || st;
        i++;
        continue;
      }
      if (c === '\\') {
        const d = src[i + 1];
        if (d === undefined) break;
        if (/[a-zA-Z]/.test(d)) {
          let j = i + 1;
          while (j < n && /[a-zA-Z]/.test(src[j])) j++;
          const word = src.slice(i + 1, j);
          let k = j;
          if (src[k] === '-' || /[0-9]/.test(src[k] || '')) { k++; while (k < n && /[0-9]/.test(src[k])) k++; }
          const numStr = src.slice(j, k);
          const num = numStr === '' ? null : parseInt(numStr, 10);
          if (src[k] === ' ') k++;
          const raw = src.slice(i, k).trimEnd();
          i = k;
          const wasFresh = st.fresh;
          st.fresh = false;
          if (word === 'u') {
            flush();
            let v = num; if (v < 0) v += 65536;
            add(String.fromCharCode(v));
            pendingSkip = st.uc;
            continue;
          }
          if (word === 'bin') { i += (num || 0); continue; }
          if (word !== 'ansicpg') flush();
          pendingSkip = 0;
          if (wasFresh && SKIP.has(word)) {
            if (!fmt.header && word === 'fonttbl') fmt.header = src.slice(0, st.start).trimEnd();
            if (word === 'fonttbl' || word === 'colortbl') st.cap = word;
            st.skip = true;
            continue;
          }
          if (st.skip) continue;
          switch (word) {
            case 'ansicpg': dec = decoder(num); break;
            case 'uc': st.uc = num == null ? 1 : num; break;
            case 'par': case 'sect': case 'page': case 'row': endPara(); break;
            case 'b': st.b = num === 0 ? 0 : 1; break;
            case 'i': st.i = num === 0 ? 0 : 1; break;
            case 'ul': st.u = num === 0 ? 0 : 1; break;
            case 'ulnone': st.u = 0; break;
            case 'strike': st.s = num === 0 ? 0 : 1; break;
            case 'plain': st.b = st.i = st.u = st.s = 0; break;
            case 'pard':
              st.align = 'l';
              if (!sawPard && paras.length === 0) { sawPard = true; }
              break;
            case 'qc': st.align = 'c'; break;
            case 'qr': st.align = 'r'; break;
            case 'qj': st.align = 'j'; break;
            case 'ql': st.align = 'l'; break;
            case 'f': if (fmt.f == null && !parfmtDone) fmt.f = num; break;
            case 'fs': if (fmt.fs == null) fmt.fs = num; break;
            default:
              if (SYM[word] !== undefined) add(SYM[word]);
              else if (sawPard && !parfmtDone && PARFMT.has(word)) fmt.parfmt += raw;
          }
          continue;
        }
        if (d === "'") {
          const h = parseInt(src.substr(i + 2, 2), 16);
          i += 4;
          st.fresh = false;
          if (!isNaN(h)) byte(h);
          continue;
        }
        i += 2;
        st.fresh = false;
        if (d === '*') { flush(); st.skip = true; continue; }
        if (d === '\n' || d === '\r') { endPara(); continue; }
        flush();
        if (d === '\\' || d === '{' || d === '}') add(d);
        else if (d === '~') add('\u00A0');
        else if (d === '_') add('\u2011');
        continue;
      }
      if (c === '\r' || c === '\n') { i++; continue; }
      // plain text run
      st.fresh = false;
      let j = i;
      while (j < n && !'\\{}\r\n'.includes(src[j])) j++;
      for (let k = i; k < j; k++) {
        const code = src.charCodeAt(k);
        if (pendingSkip > 0) { pendingSkip--; continue; }
        if (code > 127 && code < 256) byte(code);
        else { flush(); add(src[k]); }
      }
      i = j;
    }
    flush();
    if (para.runs.length) { para.align = st.align; paras.push(para); }
    if (!paras.length) paras.push({ align: 'l', runs: [] });
    return { paras, fmt };
  }

  // ---- model -> RTF ----
  function esc(t) {
    let o = '';
    for (let k = 0; k < t.length; k++) {
      const ch = t[k], code = t.charCodeAt(k);
      if (ch === '\\' || ch === '{' || ch === '}') o += '\\' + ch;
      else if (ch === '\t') o += '\\tab ';
      else if (ch === '\n') o += '\\line\n';
      else if (ch === '\u00A0') o += '\\~';
      else if (code > 127) o += '\\u' + (code > 32767 ? code - 65536 : code) + '?';
      else o += ch;
    }
    return o;
  }

  const DEFAULT_FMT = {
    header: '{\\rtf1\\ansi\\ansicpg1252\\cocoartf2761\n\\cocoatextscaling0\\cocoaplatform0',
    fonttbl: '{\\fonttbl\\f0\\froman\\fcharset0 TimesNewRomanPSMT;}',
    colortbl: '{\\colortbl;\\red255\\green255\\blue255;}',
    parfmt: '\\fi720\\sl288\\slmult1\\pardirnatural\\partightenfactor0',
    f: 0, fs: 24
  };

  function write(paras, fmt) {
    fmt = fmt && fmt.header ? fmt : DEFAULT_FMT;
    const f = fmt.f == null ? 0 : fmt.f, fs = fmt.fs == null ? 24 : fmt.fs;
    let o = fmt.header + '\n' + (fmt.fonttbl || DEFAULT_FMT.fonttbl) + '\n' + (fmt.colortbl || '') + '\n';
    paras.forEach((p, idx) => {
      const al = { c: '\\qc', r: '\\qr', j: '\\qj' }[p.align] || '';
      o += '\\pard' + (fmt.parfmt || '') + al + '\n\\f' + f + '\\fs' + fs + ' ';
      let cur = { b: 0, i: 0, u: 0, s: 0 };
      for (const r of p.runs) {
        let sw = '';
        if (r.b !== cur.b) sw += r.b ? '\\b' : '\\b0';
        if (r.i !== cur.i) sw += r.i ? '\\i' : '\\i0';
        if (r.u !== cur.u) sw += r.u ? '\\ul' : '\\ulnone';
        if (r.s !== cur.s) sw += r.s ? '\\strike' : '\\strike0';
        if (sw) o += sw + ' ';
        cur = r;
        o += esc(r.text);
      }
      let off = '';
      if (cur.b) off += '\\b0'; if (cur.i) off += '\\i0'; if (cur.u) off += '\\ulnone'; if (cur.s) off += '\\strike0';
      if (off) o += off + ' ';
      o += idx < paras.length - 1 ? '\\par\n' : '';
    });
    return o + '}';
  }

  function plain(paras) { return paras.map(p => p.runs.map(r => r.text).join('')).join('\n'); }

  const api = { parse, write, plain, DEFAULT_FMT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RTF = api;
})(typeof window !== 'undefined' ? window : globalThis);
