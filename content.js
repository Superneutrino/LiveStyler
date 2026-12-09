// Live Styler content script: applies your saved CSS to every page of a site,
// and draws the editor panel (Colors / Element / CSS) when you open it.
(() => {
  if (window.__liveStyler) return;
  window.__liveStyler = true;

  const api = globalThis.browser ?? globalThis.chrome;
  const HOST = location.hostname || 'local-file';
  const KEY = 'site:' + HOST;
  const SEP = '\u0001';

  // ---------------------------------------------------------------- state
  // vars:  { '--color-text': '#222' }
  // rules: { '<media>\u0001<selector>': { 'color': 'red' } }
  let state = { enabled: true, vars: {}, rules: {}, extra: '' };
  let lastContextEl = null;

  const clean = v => String(v).replace(/\s*!important\s*$/i, '').trim();
  const ruleKey = (media, sel) => (media || '') + SEP + sel;
  const splitKey = k => { const i = k.indexOf(SEP); return [k.slice(0, i), k.slice(i + 1)]; };

  function buildCss(forExport) {
    const out = [];
    const vars = Object.entries(state.vars).filter(([, v]) => v !== '');
    if (vars.length) out.push(':root {\n' + vars.map(([k, v]) => `  ${k}: ${v} !important;`).join('\n') + '\n}');
    for (const [key, props] of Object.entries(state.rules)) {
      const list = Object.entries(props).filter(([, v]) => v !== '');
      if (!list.length) continue;
      const [media, sel] = splitKey(key);
      let block = `${sel} {\n` + list.map(([p, v]) => `  ${p}: ${v} !important;`).join('\n') + '\n}';
      if (media) block = `@media ${media} {\n` + block.replace(/^/gm, '  ') + '\n}';
      out.push(block);
    }
    if (state.extra.trim()) out.push(state.extra.trim());
    let css = out.join('\n\n');
    if (forExport) css = `/* Theme for ${HOST}, made with Live Styler */\n\n` + css + '\n';
    return css;
  }

  // ---------------------------------------------------------------- applying
  const styleEl = document.createElement('style');
  styleEl.setAttribute('data-live-styler', '');
  function placeStyle() {
    const root = document.documentElement;
    if (root && root.lastElementChild !== styleEl) root.appendChild(styleEl);
  }
  function apply() {
    styleEl.textContent = state.enabled ? buildCss(false) : '';
    placeStyle();
  }
  // Keep our styles last, so they win over the site's own.
  if (document.documentElement) {
    new MutationObserver(() => { if (document.documentElement.lastElementChild !== styleEl) placeStyle(); })
      .observe(document.documentElement, { childList: true });
  }

  let saveTimer = 0;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => api.storage.local.set({ [KEY]: state }), 300);
  }
  function changed() { apply(); save(); refreshCssTab(); }

  Promise.resolve(api.storage.local.get(KEY)).then(r => {
    if (r && r[KEY]) state = Object.assign({ enabled: true, vars: {}, rules: {}, extra: '' }, r[KEY]);
    apply();
  });

  document.addEventListener('contextmenu', e => { lastContextEl = e.target; }, true);
  api.runtime.onMessage.addListener(msg => {
    if (!msg) return;
    if (msg.cmd === 'toggle') togglePanel();
    if (msg.cmd === 'inspectLast') {
      openPanel();
      if (lastContextEl && lastContextEl.nodeType === 1) selectElement(boxOf(lastContextEl));
    }
    if (msg.cmd === 'colorsLast' && lastContextEl && lastContextEl.nodeType === 1) showColorsFor(lastContextEl);
  });

  // ---------------------------------------------------------------- reading the site's CSS
  const fetched = new Map();
  async function getSheets() {
    const out = [];
    for (const sheet of document.styleSheets) {
      if (sheet.ownerNode === styleEl) continue;
      let rules = null;
      try { rules = sheet.cssRules; } catch (e) { rules = null; }
      if (!rules && sheet.href) {
        if (!fetched.has(sheet.href)) {
          let parsed = null;
          try {
            const r = await api.runtime.sendMessage({ cmd: 'fetchCss', url: sheet.href });
            if (r && r.text) { const s = new CSSStyleSheet(); s.replaceSync(r.text); parsed = s.cssRules; }
          } catch (e) { parsed = null; }
          fetched.set(sheet.href, parsed);
        }
        rules = fetched.get(sheet.href);
      }
      if (rules) out.push({ href: sheet.href, rules, media: (sheet.media && sheet.media.mediaText) || '' });
    }
    return out;
  }

  function walk(rules, media, cb) {
    for (const r of rules) {
      if (r.selectorText !== undefined && r.style) cb(r, media);
      else if (r.styleSheet) { try { walk(r.styleSheet.cssRules, media, cb); } catch (e) {} }
      else if (r.media && r.cssRules) walk(r.cssRules, r.media.mediaText, cb);
      else if (r.cssRules) walk(r.cssRules, media, cb);
    }
  }

  // Declarations exactly as written (shorthands kept), e.g. [['margin', '0 auto']].
  function decls(style) {
    const text = style.cssText, out = [];
    let depth = 0, q = null, start = 0;
    for (let i = 0; i <= text.length; i++) {
      const c = text[i];
      if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '(') depth++;
      else if (c === ')') depth--;
      else if ((c === ';' || i === text.length) && depth === 0) {
        const part = text.slice(start, i).trim(); start = i + 1;
        const k = part.indexOf(':');
        if (k > 0) out.push([part.slice(0, k).trim(), part.slice(k + 1).trim()]);
      }
    }
    return foldShorthands(out);
  }

  // Browsers sometimes spell "font: inherit" as 11 separate font-* lines.
  // Fold 3+ lines of one family with the same value back into one.
  const SHORT = ['font', 'margin', 'padding', 'border', 'background', 'outline', 'inset', 'flex',
    'grid', 'transition', 'animation', 'list-style', 'text-decoration', 'columns', 'overflow', 'gap'];
  function foldShorthands(list) {
    const out = [];
    const used = new Set();
    list.forEach(([p, v], i) => {
      if (used.has(i)) return;
      const fam = SHORT.find(s => p.startsWith(s + '-'));
      if (fam) {
        const same = list.map((d, j) => [d, j]).filter(([[q, w], j]) => !used.has(j) && q.startsWith(fam + '-') && w === v);
        if (same.length >= 3 && !list.some(([q]) => q === fam)) {
          same.forEach(([, j]) => used.add(j));
          out.push([fam, v]);
          return;
        }
      }
      out.push([p, v]);
    });
    return out;
  }

  function splitSelectors(sel) {
    const out = []; let depth = 0, start = 0;
    for (let i = 0; i < sel.length; i++) {
      const c = sel[i];
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === ',' && depth === 0) { out.push(sel.slice(start, i).trim()); start = i + 1; }
    }
    out.push(sel.slice(start).trim());
    return out;
  }

  // ---------------------------------------------------------------- colors helpers
  const cctx = document.createElement('canvas').getContext('2d');
  function isColor(v) {
    v = String(v).trim();
    if (!v || /^(inherit|initial|unset|revert|currentcolor|none)$/i.test(v)) return false;
    return CSS.supports('color', v);
  }
  const rootStyle = () => getComputedStyle(document.documentElement);
  const pretty = name => {
    const s = name.replace(/^--/, '').replace(/^color-/, '').replace(/-/g, ' ');
    return s.charAt(0).toUpperCase() + s.slice(1);
  };

  // ---------------------------------------------------------------- site variables
  let varInfo = null; // { names: [], defaults: {}, presets: { label: {vars} } }
  async function collectVars() {
    const sheets = await getSheets();
    const defaults = {}, presets = {}, names = new Set();
    for (const s of sheets) walk(s.rules, s.media, (r, media) => {
      const vs = decls(r.style).filter(([p]) => p.startsWith('--')).map(([p, v]) => [p, clean(v)]);
      if (!vs.length) return;
      const sel = r.selectorText.trim();
      const rootish = /^(:root|html)(\s*,\s*(:root|html))?$/.test(sel);
      if (rootish && !media) vs.forEach(([p, v]) => { defaults[p] = v; names.add(p); });
      else if (/^(:root|html)?\[data-[\w-]+(=["']?[^\]]+)?\]$/.test(sel) ||
               /^(:root|html)\.[\w-]+$/.test(sel) ||
               /^(body)?\.(dark|light|theme-[\w-]+)$/.test(sel) ||
               (rootish && media)) {
        if (vs.length < 3) return;
        const m = sel.match(/=["']?([^"'\]]+)/) || sel.match(/\.([\w-]+)$/);
        const label = (m ? m[1] : sel) + (media ? ` (${media})` : '');
        presets[label] = Object.assign(presets[label] || {}, Object.fromEntries(vs));
        vs.forEach(([p]) => names.add(p));
      }
    });
    const cs = rootStyle();
    const list = [...names].filter(n => cs.getPropertyValue(n).trim() !== '' || defaults[n]);
    list.sort();
    varInfo = { names: list, defaults, presets };
    return varInfo;
  }
  const groupOf = name => {
    const p = name.replace(/^--/, '').split('-');
    if (p[0] === 'color' && p[1]) return p[1];
    return p[0];
  };

  // ---------------------------------------------------------------- matched rules for an element
  async function matchedRules(el) {
    const sheets = await getSheets();
    const list = [];
    for (const s of sheets) walk(s.rules, s.media, (r, media) => {
      if (media) { try { if (!matchMedia(media).matches) return; } catch (e) { return; } }
      const hit = splitSelectors(r.selectorText).some(sel => {
        const base = sel.replace(/::?(before|after|first-line|first-letter|placeholder|selection|marker|backdrop|file-selector-button)\b.*$/i, '').trim();
        if (!base) return false;
        try { return el.matches(base); } catch (e) { return false; }
      });
      if (hit) list.push({ sel: r.selectorText, media, href: s.href, decls: decls(r.style) });
    });
    return list.reverse(); // later rules (which usually win) first
  }

  function selectorFor(el) {
    const okId = id => /^[A-Za-z][\w-]*$/.test(id);
    if (el.id && okId(el.id)) return '#' + el.id;
    const parts = [];
    let e = el;
    while (e && e.nodeType === 1 && e !== document.documentElement && parts.length < 4) {
      if (e !== el && e.id && okId(e.id)) { parts.unshift('#' + e.id); break; }
      const cls = [...e.classList].filter(c => /^[A-Za-z_-][\w-]*$/.test(c)).slice(0, 3);
      parts.unshift(e.localName + (cls.length ? '.' + cls.join('.') : ''));
      if (cls.length && parts.length >= 2) break;
      e = e.parentElement;
    }
    return parts.join(' > ');
  }
  function shortName(el) {
    let s = el.localName;
    if (el.id) s += '#' + el.id;
    const cls = [...el.classList].slice(0, 2);
    if (cls.length) s += '.' + cls.join('.');
    return s;
  }

  // ---------------------------------------------------------------- panel
  let host = null, root = null, panel = null, overlay = null;
  let tab = 'colors', selected = null, inspecting = false, side = 'right';
  const h = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'class') n.className = v;
      else if (v !== false && v !== null && v !== undefined) n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k.nodeType ? k : String(k));
    return n;
  };

  function togglePanel() { if (host && host.isConnected && !host.hidden) closePanel(); else openPanel(); }
  // host.hidden alone doesn't hide it (its inline "all: initial" overrides [hidden]), so set display too.
  function closePanel() { stopInspect(); closePicker(); if (host) { host.hidden = true; host.style.display = 'none'; } }

  function openPanel() {
    if (host && host.isConnected) { host.hidden = false; host.style.display = ''; render(); return; }
    host = document.createElement('live-styler-panel');
    host.setAttribute('style', 'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;');
    root = host.attachShadow({ mode: 'closed' });
    root.append(h('style', {}, PANEL_CSS));
    overlay = h('div', { class: 'overlay', hidden: true }, h('span', { class: 'tag' }));
    panel = h('div', { class: 'panel ' + side });
    panel.addEventListener('pointerdown', e => {
      if (pickerEl && !e.composedPath().includes(pickerEl.anchor)) closePicker();
    });
    root.append(overlay, panel);
    document.documentElement.append(host);
    placeStyle();
    render();
  }

  function render() {
    if (!panel) return;
    closePicker();
    panel.className = 'panel ' + side;
    panel.replaceChildren(
      h('header', {},
        h('b', {}, 'Live Styler'),
        h('span', { class: 'host', title: 'Changes are saved for this site' }, HOST),
        h('label', { class: 'switch', title: 'Turn your changes on or off to compare' },
          h('input', { type: 'checkbox', checked: state.enabled, onchange: e => { state.enabled = e.target.checked; changed(); } }), ' On'),
        h('button', { title: 'Move panel to the other side', onclick: () => { side = side === 'right' ? 'left' : 'right'; render(); } }, '⇆'),
        h('button', { title: 'Close (Alt+Shift+S)', onclick: closePanel }, '✕')),
      h('nav', {},
        ...[['colors', '🎨 Colors'], ['element', '🎯 Element'], ['css', '📄 CSS & Save']].map(([id, label]) =>
          h('button', { class: tab === id ? 'on' : '', onclick: () => { tab = id; render(); } }, label))),
      h('main', {}, tab === 'colors' ? colorsTab() : tab === 'element' ? elementTab() : cssTab()));
  }

  // ---------- Colors tab
  let varFilter = '';
  function colorsTab() {
    const box = h('div', {}, h('p', { class: 'muted' }, 'Reading this site’s settings…'));
    (varInfo ? Promise.resolve(varInfo) : collectVars()).then(info => {
      if (!info.names.length) {
        box.replaceChildren(h('p', { class: 'muted' },
          'This site has no named color settings (CSS variables). Use the 🎯 Element tab: right-click anything on the page and choose “Edit style of this element”.'));
        return;
      }
      const list = h('div', { class: 'vars' });
      const draw = () => {
        const f = varFilter.toLowerCase();
        const names = info.names.filter(n => !f || n.toLowerCase().includes(f) || pretty(n).toLowerCase().includes(f));
        const groups = {};
        names.forEach(n => (groups[groupOf(n)] ||= []).push(n));
        list.replaceChildren(...Object.entries(groups).map(([g, ns]) =>
          h('section', {}, h('h4', {}, g), ...ns.map(varRow))));
        if (!names.length) list.append(h('p', { class: 'muted' }, 'Nothing matches.'));
      };
      const presetSel = h('select', { onchange: e => usePreset(e.target.value, info) },
        h('option', { value: '' }, 'Start from a theme…'),
        h('option', { value: '__default' }, 'Site default'),
        ...Object.keys(info.presets).map(p => h('option', { value: p }, p)));
      const changedCount = Object.keys(state.vars).length;
      underBox = h('div', { class: 'under' });
      drawUnder();
      box.replaceChildren(
        h('div', { class: 'row tools' },
          h('button', { class: 'primary' + (inspecting && inspectFor === 'colors' ? ' active' : ''),
            title: 'Move the mouse over the page to see which color settings are used there. Click to pin.',
            onclick: () => (inspecting ? stopInspect() : startInspect('colors')) },
            inspecting && inspectFor === 'colors' ? 'Hover the page… click to pin (Esc stops)' : '🖱 Point at something')),
        underBox,
        h('div', { class: 'row tools' },
          h('input', { type: 'search', placeholder: `Search ${info.names.length} settings…`, value: varFilter,
            oninput: e => { varFilter = e.target.value; draw(); } }),
          presetSel),
        changedCount ? h('p', { class: 'muted' }, `${changedCount} changed · `,
          h('a', { href: '#', onclick: e => { e.preventDefault(); if (confirm('Undo all color changes on ' + HOST + '?')) { state.vars = {}; changed(); render(); } } }, 'undo all')) : '',
        list);
      draw();
    });
    return box;
  }

  // ----- "Under the mouse": which color settings an element uses
  let underBox = null, underEl = null, varIndex = null;
  const stripPseudo = sel => sel.replace(/::?(before|after|first-line|first-letter|placeholder|selection|marker|backdrop|file-selector-button|hover|focus|focus-within|focus-visible|active|visited)\b(\([^)]*\))?/gi, '').trim();
  async function buildVarIndex() {
    if (varIndex) return varIndex;
    const sheets = await getSheets();
    const idx = [];
    for (const s of sheets) walk(s.rules, s.media, (r, media) => {
      const refs = [...new Set([...r.style.cssText.matchAll(/var\((--[\w-]+)/g)].map(m => m[1]))];
      if (!refs.length) return;
      const sels = splitSelectors(r.selectorText).map(stripPseudo).filter(x => x && !/^(:root|html)$/.test(x));
      if (sels.length) idx.push({ sels, media, vars: refs });
    });
    return (varIndex = idx);
  }
  function varsFor(el) {
    const out = [];
    const add = v => { if (!out.includes(v)) out.push(v); };
    for (let e = el, depth = 0; e && e.nodeType === 1 && e !== document.documentElement && depth < 6; e = e.parentElement, depth++) {
      for (const r of varIndex) {
        if (r.media) { try { if (!matchMedia(r.media).matches) continue; } catch (x) { continue; } }
        if (r.sels.some(s => { try { return e.matches(s); } catch (x) { return false; } })) r.vars.forEach(add);
      }
      (e.getAttribute('style') || '').replace(/var\((--[\w-]+)/g, (m, v) => add(v));
      if (out.length >= 10) break;
    }
    // follow aliases such as --status-live: var(--color-pink)
    for (let i = 0; i < out.length && i < 30; i++) {
      const raw = state.vars[out[i]] ?? (varInfo && varInfo.defaults[out[i]]) ?? '';
      String(raw).replace(/var\((--[\w-]+)/g, (m, v) => add(v));
    }
    return out.filter(v => varInfo && varInfo.names.includes(v)).slice(0, 16);
  }
  let underTimer = 0, underPending = null;
  function showUnder(el) {
    underPending = el;
    if (underTimer) return;
    underTimer = setTimeout(() => {
      underTimer = 0;
      if (underPending !== underEl) { underEl = underPending; drawUnder(); }
    }, 120);
  }
  function drawUnder() {
    if (!underBox) return;
    if (!underEl || !underEl.isConnected || !varIndex) { underBox.replaceChildren(); return; }
    const vars = varsFor(underEl);
    underBox.replaceChildren(
      h('h4', {}, 'Under the mouse: ', h('code', {}, shortName(underEl)),
        h('button', { class: 'reset', title: 'Clear', onclick: () => { underEl = null; drawUnder(); } }, '✕')),
      vars.length ? h('div', { class: 'vars' }, ...vars.map(varRow))
        : h('p', { class: 'muted' }, 'No color settings here. Try the 🎯 Element tab for this one.'));
  }

  function varRow(name) {
    const cur = rootStyle().getPropertyValue(name).trim();
    const val = state.vars[name] ?? cur;
    const paintable = isColor(cur) || isGradient(cur);
    const text = h('input', { class: 'val', value: val, spellcheck: 'false' });
    const resolved = () => rootStyle().getPropertyValue(name).trim();
    const swatch = paintable ? swatchBtn(resolved, v => { text.value = v; set(v); }) : null;
    const reset = h('button', { class: 'reset', title: 'Back to the site’s value', hidden: !(name in state.vars) }, '↺');
    const set = v => {
      state.vars[name] = v; reset.hidden = false; row.classList.add('changed'); changed();
      if (swatch) swatch.paint(resolved());
    };
    text.addEventListener('input', () => set(text.value));
    reset.addEventListener('click', () => {
      delete state.vars[name]; changed();
      const v = resolved();
      text.value = v; if (swatch) swatch.paint(v);
      reset.hidden = true; row.classList.remove('changed');
    });
    const row = h('div', { class: 'var' + (name in state.vars ? ' changed' : ''), 'data-name': name },
      swatch || h('span', { class: 'noswatch' }),
      h('div', { class: 'lbl' }, h('span', {}, pretty(name)), h('code', {}, name)),
      text, reset);
    return row;
  }

  function usePreset(p, info) {
    if (!p) return;
    if (Object.keys(state.vars).length && !confirm('Replace your color changes with this theme?')) { render(); return; }
    state.vars = p === '__default' ? { ...info.defaults } : { ...info.defaults, ...info.presets[p] };
    changed(); render();
  }

  // ---------- Element tab
  function elementTab() {
    const box = h('div', {});
    box.append(h('div', { class: 'row tools' },
      h('button', { class: 'primary' + (inspecting && inspectFor === 'element' ? ' active' : ''), onclick: () => inspecting ? stopInspect() : startInspect('element') },
        inspecting && inspectFor === 'element' ? 'Click something on the page… (Esc to cancel)' : '🎯 Pick an element')));
    if (!selected || !selected.isConnected) {
      box.append(h('p', { class: 'muted' }, 'Pick an element, or right-click anything on the page and choose “Edit style of this element”.'));
      return box;
    }
    // breadcrumb: click a parent to go up
    const chain = [];
    for (let e = selected; e && e.nodeType === 1 && chain.length < 6; e = e.parentElement) chain.unshift(e);
    box.append(h('div', { class: 'crumbs' }, ...chain.map((e, i) =>
      h('button', { class: e === selected ? 'on' : '', title: 'Select this element', onclick: () => selectElement(e) },
        (i ? '› ' : '') + shortName(e)))));

    // the user's own rule for this element
    const own = h('div', { class: 'rule own' });
    const selInput = h('input', { class: 'selector', value: selectorFor(selected), spellcheck: 'false',
      title: 'Which elements your new rule applies to (CSS selector)' });
    const drawOwn = () => {
      const key = ruleKey('', selInput.value.trim());
      own.replaceChildren(
        h('div', { class: 'rhead' }, h('span', {}, 'Your new rule for'), selInput),
        ...Object.entries(state.rules[key] || {}).map(([p, v]) => propRow(key, p, v, false)),
        addRow(key, drawOwn));
    };
    let ownTimer = 0;
    const drawOwnSoon = () => { clearTimeout(ownTimer); ownTimer = setTimeout(drawOwn, 350); };
    const visWrap = h('div', {});
    const drawVis = () => visWrap.replaceChildren(styleControls(selected, () => ruleKey('', selInput.value.trim()), drawOwnSoon, drawVis));
    selInput.addEventListener('change', () => { drawOwn(); drawVis(); });
    drawOwn(); drawVis();
    box.append(visWrap, own);

    const rulesBox = h('div', {}, h('p', { class: 'muted' }, 'Finding the CSS rules for this element…'));
    box.append(rulesBox);
    matchedRules(selected).then(list => {
      if (!list.length) { rulesBox.replaceChildren(h('p', { class: 'muted' }, 'No site rules match this element.')); return; }
      rulesBox.replaceChildren(h('h4', {}, `Site rules for this element (${list.length})`), ...list.map(r => {
        const key = ruleKey(r.media, r.sel);
        const mine = state.rules[key] || {};
        const seen = new Set();
        const rows = r.decls.map(([p, v]) => { seen.add(p); return propRow(key, p, p in mine ? mine[p] : clean(v), true, clean(v)); });
        Object.entries(mine).forEach(([p, v]) => { if (!seen.has(p)) rows.push(propRow(key, p, v, false)); });
        const file = r.href ? r.href.split('/').pop().split('?')[0] : 'inline style';
        const el = h('div', { class: 'rule' },
          h('div', { class: 'rhead' }, h('code', { class: 'sel' }, r.sel), h('span', { class: 'src' }, (r.media ? '@media ' + r.media + ' · ' : '') + file)),
          ...rows);
        el.append(addRow(key, () => { tab = 'element'; render(); }));
        return el;
      }));
    });
    return box;
  }

  // ----- "Style it": visual controls that write into your rule for the element
  let openGroups = new Set(['Colors']);
  function styleControls(el, keyFn, onRule, redraw) {
    const cs = getComputedStyle(el);
    const mine = () => state.rules[keyFn()] || {};
    const setProp = (p, v) => {
      const k = keyFn();
      if (v === null || v === '') { if (state.rules[k]) { delete state.rules[k][p]; if (!Object.keys(state.rules[k]).length) delete state.rules[k]; } }
      else (state.rules[k] ||= {})[p] = v;
      changed(); onRule();
    };
    const px = v => Math.round(parseFloat(v) || 0);
    const slider = (label, min, max, step, value, unit, fn) => {
      const out = h('span', { class: 'muted pos' }, value + unit);
      return h('div', { class: 'ctl' }, h('span', { class: 'clbl' }, label),
        h('input', { type: 'range', min, max, step, value, class: 'grow',
          oninput: e => { out.textContent = e.target.value + unit; fn(+e.target.value); } }), out);
    };
    const colorCtl = (label, get, fn) => h('div', { class: 'ctl' }, h('span', { class: 'clbl' }, label),
      swatchBtn(get, fn), h('span', { class: 'muted' }, 'click to pick'));
    const group = (title, props, ...rows) => {
      const changedHere = props.some(p => p in mine());
      const d = h('details', { class: 'cgroup', open: openGroups.has(title) },
        h('summary', {}, h('span', { class: changedHere ? 'chg' : '' }, title),
          changedHere ? h('button', { class: 'reset', title: 'Undo these changes', onclick: e => {
            e.preventDefault(); props.forEach(p => setProp(p, null)); redraw();
          } }, '↺') : ''),
        ...rows);
      d.addEventListener('toggle', () => { d.open ? openGroups.add(title) : openGroups.delete(title); });
      return d;
    };

    // Colors
    const bgNow = () => mine().background ?? (cs.backgroundImage !== 'none' ? cs.backgroundImage : cs.backgroundColor);
    const colors = group('Colors', ['background', 'color'],
      colorCtl('Background', bgNow, v => setProp('background', v)),
      colorCtl('Text', () => mine().color ?? cs.color, v => setProp('color', v)));

    // Border & corners
    const bm = String(mine().border || '').match(/^([\d.]+)px\s+(\w+)\s+(.+)$/);
    const border = { w: bm ? +bm[1] : px(cs.borderTopWidth), s: bm ? bm[2] : (cs.borderTopStyle === 'none' ? 'solid' : cs.borderTopStyle), c: bm ? bm[3] : cs.borderTopColor };
    const writeBorder = () => setProp('border', `${border.w}px ${border.s} ${border.c}`);
    const borderG = group('Border & corners', ['border', 'border-radius'],
      slider('Width', 0, 20, 1, border.w, 'px', v => { border.w = v; writeBorder(); }),
      h('div', { class: 'ctl' }, h('span', { class: 'clbl' }, 'Style'),
        h('select', { onchange: e => { border.s = e.target.value; writeBorder(); } },
          ...['solid', 'dashed', 'dotted', 'double', 'groove', 'ridge', 'none'].map(s => h('option', { value: s, selected: s === border.s }, s)))),
      colorCtl('Color', () => border.c, v => { border.c = v; writeBorder(); }),
      slider('Round corners', 0, 60, 1, px(mine()['border-radius'] ?? cs.borderTopLeftRadius), 'px', v => setProp('border-radius', v + 'px')));

    // Spacing & opacity
    const spacing = group('Spacing & opacity', ['padding', 'opacity'],
      slider('Padding', 0, 60, 1, px(mine().padding ?? cs.paddingTop), 'px', v => setProp('padding', v + 'px')),
      slider('Opacity', 0, 100, 1, Math.round((parseFloat(mine().opacity ?? cs.opacity)) * 100), '%', v => setProp('opacity', String(v / 100))));

    // Shadow
    const sh = parseShadow(mine()['box-shadow'] ?? cs.boxShadow) || { x: 0, y: 4, blur: 12, spread: 0, c: 'rgba(0,0,0,0.35)', inset: false, off: true };
    const writeShadow = () => setProp('box-shadow', `${sh.inset ? 'inset ' : ''}${sh.x}px ${sh.y}px ${sh.blur}px ${sh.spread}px ${sh.c}`);
    const shadowG = group('Shadow & glow', ['box-shadow'],
      sh.off ? h('p', { class: 'muted' }, 'No shadow yet: move a slider to add one.') : '',
      slider('Right / left', -40, 40, 1, sh.x, 'px', v => { sh.x = v; writeShadow(); }),
      slider('Down / up', -40, 40, 1, sh.y, 'px', v => { sh.y = v; writeShadow(); }),
      slider('Softness', 0, 80, 1, sh.blur, 'px', v => { sh.blur = v; writeShadow(); }),
      slider('Size', -20, 40, 1, sh.spread, 'px', v => { sh.spread = v; writeShadow(); }),
      colorCtl('Color', () => sh.c, v => { sh.c = v; writeShadow(); }),
      h('label', { class: 'ctl' }, h('input', { type: 'checkbox', checked: sh.inset, onchange: e => { sh.inset = e.target.checked; writeShadow(); } }), ' Inside (inset)'));

    // Effects (filter, glass, transform)
    const FX = [['blur', 'Blur', 0, 20, 'px', 0], ['brightness', 'Brightness', 0, 200, '%', 100], ['contrast', 'Contrast', 0, 200, '%', 100],
      ['saturate', 'Saturation', 0, 300, '%', 100], ['grayscale', 'Grayscale', 0, 100, '%', 0], ['hue-rotate', 'Hue shift', 0, 360, 'deg', 0],
      ['sepia', 'Sepia', 0, 100, '%', 0], ['invert', 'Invert', 0, 100, '%', 0]];
    const fx = parseFuncs(mine().filter ?? cs.filter);
    const writeFilter = () => {
      const parts = FX.filter(([n, , , , , d]) => (fx[n] ?? d) !== d).map(([n, , , , u, d]) => `${n}(${fx[n] ?? d}${u})`);
      setProp('filter', parts.length ? parts.join(' ') : null);
    };
    const tf = parseFuncs(mine().transform || '');
    const tr = { rotate: tf.rotate ?? 0, scale: tf.scale !== undefined ? Math.round(tf.scale * (tf.scaleUnit === '%' ? 1 : 100)) : 100 };
    const writeTransform = () => setProp('transform', (tr.rotate || tr.scale !== 100) ? `rotate(${tr.rotate}deg) scale(${tr.scale / 100})` : null);
    const glass = px(parseFuncs(mine()['backdrop-filter'] ?? cs.backdropFilter ?? '').blur);
    const effects = group('Effects', ['filter', 'transform', 'backdrop-filter'],
      ...FX.map(([n, label, min, max, unit, d]) => slider(label, min, max, 1, Math.round(fx[n] ?? d), unit, v => { fx[n] = v; writeFilter(); })),
      slider('Glass (blur behind)', 0, 30, 1, glass, 'px', v => setProp('backdrop-filter', v ? `blur(${v}px)` : null)),
      slider('Rotate', -180, 180, 1, tr.rotate, '°', v => { tr.rotate = v; writeTransform(); }),
      slider('Scale', 50, 200, 1, tr.scale, '%', v => { tr.scale = v; writeTransform(); }));

    return h('div', { class: 'stylebox' }, h('h4', {}, '✨ Style it'), colors, borderG, spacing, shadowG, effects);
  }
  function parseFuncs(s) {
    const out = {};
    String(s || '').replace(/([\w-]+)\(\s*(-?[\d.]+)\s*(%|px|deg)?\s*\)/g, (m, n, v, u) => {
      let num = +v;
      if (!u && ['brightness', 'contrast', 'saturate', 'grayscale', 'sepia', 'invert', 'opacity'].includes(n)) num *= 100;
      out[n] = num;
      if (n === 'scale') out.scaleUnit = u || '';
    });
    return out;
  }
  function parseShadow(s) {
    if (!s || s === 'none') return null;
    const first = splitSelectors(s)[0];
    const inset = /\binset\b/.test(first);
    const colorM = first.match(/(rgba?\([^)]*\)|hsla?\([^)]*\)|#[0-9a-f]{3,8}\b|var\([^)]*\))/i);
    const nums = first.replace(colorM ? colorM[0] : '', '').match(/-?[\d.]+(?=px|\b)/g) || [];
    const [x = 0, y = 0, blur = 0, spread = 0] = nums.map(Number);
    return { x, y, blur, spread, c: colorM ? colorM[0] : 'rgba(0,0,0,0.35)', inset };
  }

  function propRow(key, prop, value, fromSite, original) {
    const isMine = state.rules[key] && prop in state.rules[key];
    const val = h('input', { class: 'val', value, spellcheck: 'false' });
    const plain = clean(value);
    const colorProp = /(^|-)color$|^background(-image)?$|^fill$|^stroke$/.test(prop);
    const paintable = isColor(plain) || isGradient(plain) || (colorProp && /var\(/.test(plain));
    const sw = paintable ? swatchBtn(() => clean(val.value), v => { val.value = v; set(v); }) : null;
    const reset = h('button', { class: 'reset', title: fromSite ? 'Back to the site’s value' : 'Remove', hidden: !isMine }, fromSite ? '↺' : '✕');
    const row = h('div', { class: 'prop' + (isMine ? ' changed' : '') });
    const set = v => {
      (state.rules[key] ||= {})[prop] = clean(v);
      row.classList.add('changed'); reset.hidden = false; changed();
    };
    val.addEventListener('input', () => { set(val.value); if (sw) sw.paint(clean(val.value)); });
    reset.addEventListener('click', () => {
      if (state.rules[key]) { delete state.rules[key][prop]; if (!Object.keys(state.rules[key]).length) delete state.rules[key]; }
      changed();
      if (fromSite) { val.value = original; if (sw) sw.paint(original); row.classList.remove('changed'); reset.hidden = true; }
      else row.remove();
    });
    const vars = [...plain.matchAll(/var\((--[\w-]+)/g)].map(m => m[1]);
    row.append(h('span', { class: 'pname' }, prop), sw || h('span', { class: 'noswatch' }), val, reset);
    if (vars.length) row.append(h('div', { class: 'chips' }, ...vars.map(v =>
      h('button', { class: 'chip', title: 'Change this color everywhere on the site', onclick: () => { varFilter = v; tab = 'colors'; render(); } }, '🎨 ' + v))));
    return row;
  }

  function addRow(key, redraw) {
    const p = h('input', { class: 'pname-in', placeholder: 'property', spellcheck: 'false' });
    const v = h('input', { class: 'val', placeholder: 'value', spellcheck: 'false' });
    const add = () => {
      const prop = p.value.trim().toLowerCase(), val = clean(v.value);
      if (!prop || !val) return;
      (state.rules[key] ||= {})[prop] = val; changed(); redraw();
    };
    v.addEventListener('keydown', e => { if (e.key === 'Enter') add(); });
    return h('div', { class: 'prop add' }, p, v, h('button', { title: 'Add', onclick: add }, '+'));
  }

  // ---------- color picker (square + hue + transparency + hex, palette, gradients)
  const isGradient = v => /^\s*(repeating-)?(linear|radial)-gradient\(/i.test(String(v));
  const hx = n => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');
  const toHexA = c => '#' + hx(c.r) + hx(c.g) + hx(c.b) + (c.a < 0.999 ? hx(c.a * 255) : '');
  function parseColor(v) {
    cctx.fillStyle = '#000000';
    cctx.fillStyle = String(v).trim();
    const f = cctx.fillStyle;
    if (f[0] === '#') return { r: parseInt(f.slice(1, 3), 16), g: parseInt(f.slice(3, 5), 16), b: parseInt(f.slice(5, 7), 16), a: 1 };
    const m = f.match(/[\d.]+/g).map(Number);
    return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 };
  }
  // Colors written with var(...) are resolved through a probe inside the panel
  // (the panel inherits the site's CSS variables).
  function resolveColor(v) {
    if (!/var\(/.test(v) || !root) return v;
    const probe = h('span', { style: 'display:none' });
    root.append(probe);
    probe.style.color = v;
    const out = getComputedStyle(probe).color;
    probe.remove();
    return out || v;
  }
  function rgb2hsv({ r, g, b }) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let hh = 0;
    if (d) {
      if (mx === r) hh = ((g - b) / d) % 6; else if (mx === g) hh = (b - r) / d + 2; else hh = (r - g) / d + 4;
      hh *= 60; if (hh < 0) hh += 360;
    }
    return { h: hh, s: mx ? d / mx : 0, v: mx };
  }
  function hsv2rgb(hh, s, v) {
    const f = n => { const k = (n + hh / 60) % 6; return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255; };
    return { r: f(5), g: f(3), b: f(1) };
  }
  const SIDE_WORDS = { 'to top': 0, 'to right': 90, 'to bottom': 180, 'to left': 270, 'to top right': 45, 'to right top': 45,
    'to bottom right': 135, 'to right bottom': 135, 'to bottom left': 225, 'to left bottom': 225, 'to top left': 315, 'to left top': 315 };
  function parseGradient(v) {
    const m = String(v).trim().match(/^(?:repeating-)?(linear|radial)-gradient\(([\s\S]*)\)$/i);
    if (!m) return null;
    const parts = splitSelectors(m[2]);
    const g = { type: m[1].toLowerCase(), angle: 180, shape: 'circle', stops: [] };
    let i = 0;
    const first = parts[0].trim();
    if (g.type === 'linear') {
      const a = first.match(/^(-?[\d.]+)deg$/);
      if (a) { g.angle = +a[1]; i = 1; } else if (/^to /.test(first)) { g.angle = SIDE_WORDS[first] ?? 180; i = 1; }
    } else if (/circle|ellipse|closest|farthest|\bat\b/.test(first)) {
      if (/ellipse/.test(first)) g.shape = 'ellipse';
      i = 1;
    }
    const rest = parts.slice(i);
    rest.forEach((p, k) => {
      const mm = p.trim().match(/^([\s\S]*?)(?:\s+(-?[\d.]+)%)?$/);
      g.stops.push({ c: parseColor(resolveColor(mm[1])), p: mm[2] !== undefined ? +mm[2] : Math.round(k / Math.max(rest.length - 1, 1) * 100) });
    });
    return g.stops.length >= 2 ? g : null;
  }
  function gradientCss(g) {
    const stops = [...g.stops].sort((a, b) => a.p - b.p).map(s => `${toHexA(s.c)} ${Math.round(s.p)}%`).join(', ');
    return g.type === 'linear' ? `linear-gradient(${Math.round(g.angle)}deg, ${stops})` : `radial-gradient(${g.shape}, ${stops})`;
  }

  let palette = [];
  Promise.resolve(api.storage.local.get('palette')).then(r => { palette = (r && r.palette) || []; });
  const savePalette = () => api.storage.local.set({ palette });

  function swatchBtn(get, onPick) {
    const fill = h('span', { class: 'fill' });
    const b = h('button', { class: 'swatch', title: 'Pick a color' }, fill);
    b.paint = v => { fill.style.background = ''; fill.style.background = v; };
    b.paint(get());
    b.addEventListener('click', e => {
      e.stopPropagation();
      if (pickerEl && pickerEl.anchor === b) { closePicker(); return; }
      openPicker(b, get(), v => { onPick(v); b.paint(v); });
    });
    return b;
  }

  let pickerEl = null;
  function closePicker() {
    if (!pickerEl) return;
    pickerEl.remove(); pickerEl = null;
    document.removeEventListener('pointerdown', outsidePage, true);
  }
  function outsidePage(e) { if (!inPanel(e)) closePicker(); }

  function drag(el, fn) {
    el.addEventListener('pointerdown', e => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      const mv = ev => {
        const r = el.getBoundingClientRect();
        fn(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)));
      };
      mv(e);
      const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); };
      el.addEventListener('pointermove', mv);
      el.addEventListener('pointerup', up);
    });
  }

  function openPicker(anchor, value, onChange) {
    closePicker();
    value = String(value || '').trim();
    let mode = isGradient(value) ? 'gradient' : 'solid';
    let solid = parseColor(resolveColor(mode === 'solid' ? value : '#000'));
    let grad = (mode === 'gradient' && parseGradient(value)) ||
      { type: 'linear', angle: 90, shape: 'circle', stops: [{ c: { ...solid }, p: 0 }, { c: { r: 255, g: 255, b: 255, a: 1 }, p: 100 }] };
    if (mode === 'gradient') solid = { ...grad.stops[0].c };
    let active = 0;
    const cur = () => (mode === 'solid' ? solid : grad.stops[active].c);
    const setCur = c => { if (mode === 'solid') solid = c; else grad.stops[active].c = c; };
    let hsv = rgb2hsv(cur());
    const out = () => (mode === 'solid' ? toHexA(solid) : gradientCss(grad));
    const emit = () => onChange(out());

    // controls
    const svKnob = h('span', { class: 'knob' });
    const sv = h('div', { class: 'sv', title: 'Drag to pick shade' }, svKnob);
    const hueKnob = h('span', { class: 'knob' });
    const hue = h('div', { class: 'bar hue', title: 'Hue' }, hueKnob);
    const aTint = h('span', { class: 'tint' });
    const aKnob = h('span', { class: 'knob' });
    const alpha = h('div', { class: 'bar alpha', title: 'Transparency' }, aTint, aKnob);
    const hex = h('input', { class: 'hex', spellcheck: 'false', title: 'Hex color, e.g. #ff6fa3 or #ff6fa380 (last two = transparency)' });
    const apct = h('input', { class: 'apct', type: 'number', min: 0, max: 100, title: 'Opacity %' });
    const gWrap = h('div', { class: 'gwrap' });

    const refresh = () => {
      const c = cur();
      sv.style.background = `hsl(${hsv.h}, 100%, 50%)`;
      svKnob.style.left = hsv.s * 100 + '%'; svKnob.style.top = (1 - hsv.v) * 100 + '%';
      hueKnob.style.left = hsv.h / 360 * 100 + '%';
      aKnob.style.left = c.a * 100 + '%';
      aTint.style.background = `linear-gradient(to right, rgba(${c.r|0},${c.g|0},${c.b|0},0), rgb(${c.r|0},${c.g|0},${c.b|0}))`;
      if (root.activeElement !== hex) hex.value = toHexA(c);
      if (root.activeElement !== apct) apct.value = Math.round(c.a * 100);
      if (mode === 'gradient') {
        const bar = gWrap.querySelector('.gbar .fill');
        if (bar) bar.style.background = gradientCss({ ...grad, type: 'linear', angle: 90 });
        gWrap.querySelectorAll('.stop').forEach((row, i) => {
          row.classList.toggle('on', i === active);
          row.querySelector('.fill').style.background = toHexA(grad.stops[i].c);
        });
      }
    };
    const fromHsv = () => { const rgb = hsv2rgb(hsv.h, hsv.s, hsv.v); setCur({ ...rgb, a: cur().a }); refresh(); emit(); };
    const useColor = c => { setCur(c); hsv = rgb2hsv(c); refresh(); emit(); };

    drag(sv, (x, y) => { hsv.s = x; hsv.v = 1 - y; fromHsv(); });
    drag(hue, x => { hsv.h = x * 360; fromHsv(); });
    drag(alpha, x => { setCur({ ...cur(), a: Math.round(x * 100) / 100 }); refresh(); emit(); });
    hex.addEventListener('input', () => {
      const v = hex.value.trim();
      const val = /^[0-9a-f]{3,8}$/i.test(v) ? '#' + v : v;
      if (CSS.supports('color', val)) useColor(parseColor(val));
    });
    hex.addEventListener('blur', refresh);
    apct.addEventListener('input', () => {
      const n = Math.max(0, Math.min(100, +apct.value || 0));
      setCur({ ...cur(), a: n / 100 }); refresh(); emit();
    });

    // gradient editor
    const drawGradient = () => {
      if (mode !== 'gradient') { gWrap.replaceChildren(); return; }
      const angleLbl = h('span', { class: 'muted' }, Math.round(grad.angle) + '°');
      gWrap.replaceChildren(
        h('div', { class: 'gbar' }, h('span', { class: 'fill' })),
        h('div', { class: 'prow' },
          h('select', { onchange: e => { grad.type = e.target.value; drawGradient(); refresh(); emit(); } },
            h('option', { value: 'linear', selected: grad.type === 'linear' }, 'Linear'),
            h('option', { value: 'radial', selected: grad.type === 'radial' }, 'Radial')),
          grad.type === 'linear'
            ? [h('input', { type: 'range', min: 0, max: 360, value: grad.angle, class: 'grow', title: 'Angle',
                oninput: e => { grad.angle = +e.target.value; angleLbl.textContent = grad.angle + '°'; emit(); } }), angleLbl]
            : h('select', { onchange: e => { grad.shape = e.target.value; emit(); } },
                h('option', { value: 'circle', selected: grad.shape === 'circle' }, 'Circle'),
                h('option', { value: 'ellipse', selected: grad.shape === 'ellipse' }, 'Ellipse'))),
        h('div', { class: 'stops' }, ...grad.stops.map((s, i) => {
          const pos = h('span', { class: 'muted pos' }, Math.round(s.p) + '%');
          return h('div', { class: 'stop' },
            h('button', { class: 'swatch', title: 'Edit this color', onclick: () => { active = i; hsv = rgb2hsv(s.c); refresh(); } }, h('span', { class: 'fill' })),
            h('input', { type: 'range', min: 0, max: 100, value: s.p, class: 'grow', title: 'Position',
              oninput: e => { s.p = +e.target.value; pos.textContent = s.p + '%'; refresh(); emit(); } }),
            pos,
            grad.stops.length > 2 ? h('button', { class: 'reset', title: 'Remove this color', onclick: () => {
              grad.stops.splice(i, 1); active = Math.min(active, grad.stops.length - 1); hsv = rgb2hsv(cur()); drawGradient(); refresh(); emit();
            } }, '✕') : null);
        })),
        h('div', { class: 'prow' },
          h('button', { onclick: () => {
            const sorted = [...grad.stops].sort((a, b) => a.p - b.p);
            const last = sorted[sorted.length - 1], prev = sorted[sorted.length - 2];
            grad.stops.push({ c: { ...cur() }, p: Math.round((last.p + prev.p) / 2) });
            active = grad.stops.length - 1; drawGradient(); refresh(); emit();
          } }, '+ Add color'),
          h('span', { class: 'muted', title: 'Many color settings are used as plain colors, where CSS ignores gradients. If the page goes blank, use the 🎯 Element tab and set a “background” instead.' },
            'Only works on “background” ⓘ')));
    };

    // palette
    const pal = h('div', { class: 'pal' });
    const drawPalette = () => {
      pal.replaceChildren(...palette.map((c, i) => {
        const b = h('button', { class: 'swatch', title: c + '\nClick to use · right-click to remove' }, h('span', { class: 'fill', style: 'background:' + c }));
        b.addEventListener('click', () => {
          if (isGradient(c)) { const g = parseGradient(c); if (g) { grad = g; mode = 'gradient'; active = 0; hsv = rgb2hsv(cur()); drawAll(); emit(); } }
          else if (mode === 'gradient') useColor(parseColor(c));
          else { mode = 'solid'; useColor(parseColor(c)); }
        });
        b.addEventListener('contextmenu', e => { e.preventDefault(); palette.splice(i, 1); savePalette(); drawPalette(); });
        return b;
      }), h('button', { class: 'addpal', title: 'Save the current color to your palette', onclick: () => {
        const v = out();
        if (!palette.includes(v)) { palette.push(v); if (palette.length > 40) palette.shift(); savePalette(); }
        drawPalette();
      } }, '＋'));
    };

    const tabs = h('div', { class: 'ptabs' });
    const drawTabs = () => tabs.replaceChildren(
      h('button', { class: mode === 'solid' ? 'on' : '', onclick: () => { if (mode !== 'solid') { mode = 'solid'; hsv = rgb2hsv(solid); drawAll(); emit(); } } }, 'Solid'),
      h('button', { class: mode === 'gradient' ? 'on' : '', onclick: () => {
        if (mode !== 'gradient') { mode = 'gradient'; grad.stops[0].c = { ...solid }; active = 0; hsv = rgb2hsv(cur()); drawAll(); emit(); }
      } }, 'Gradient'));
    const drawAll = () => { drawTabs(); drawGradient(); refresh(); };

    const eye = window.EyeDropper ? h('button', { title: 'Pick a color from the screen', onclick: () => {
      new window.EyeDropper().open().then(r => { const c = parseColor(r.sRGBHex); c.a = cur().a; useColor(c); }, () => {});
    } }, '💧') : null;

    pickerEl = h('div', { class: 'picker' },
      tabs, gWrap, sv, hue, alpha,
      h('div', { class: 'prow' }, hex, apct, h('span', { class: 'muted' }, '%'), eye),
      h('div', { class: 'plabel' }, 'Palette'), pal);
    pickerEl.anchor = anchor;
    pickerEl.addEventListener('pointerdown', e => e.stopPropagation());
    root.append(pickerEl);
    drawAll(); drawPalette();

    // place it beside the panel, level with the swatch
    const a = anchor.getBoundingClientRect(), p = panel.getBoundingClientRect();
    const w = pickerEl.offsetWidth, hgt = pickerEl.offsetHeight;
    let left = side === 'right' ? p.left - w - 8 : p.right + 8;
    if (left < 8 || left + w > innerWidth - 8) left = Math.max(8, Math.min(innerWidth - w - 8, a.left));
    const top = Math.max(8, Math.min(innerHeight - hgt - 8, a.top - 20));
    Object.assign(pickerEl.style, { left: left + 'px', top: top + 'px' });
    setTimeout(() => document.addEventListener('pointerdown', outsidePage, true), 0);
  }

  // ---------- inspect mode
  // inspectFor: 'element' picks a box to edit; 'colors' shows the color settings under the mouse
  let inspectFor = 'element';
  // A click on a link or bold word inside a post picks the post's box, not the word.
  function boxOf(el) {
    let e = el;
    while (e && e.parentElement && e.parentElement !== document.documentElement) {
      const d = getComputedStyle(e).display;
      if (d !== 'inline' && d !== 'contents') break;
      e = e.parentElement;
    }
    return e || el;
  }
  function startInspect(what = 'element') {
    inspectFor = what;
    if (what === 'colors') buildVarIndex().then(drawUnder);
    inspecting = true; render();
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onPick, true);
    document.addEventListener('mousedown', block, true);
    document.addEventListener('mouseup', block, true);
    document.addEventListener('keydown', onKey, true);
  }
  function stopInspect() {
    if (!inspecting) return;
    inspecting = false;
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onPick, true);
    document.removeEventListener('mousedown', block, true);
    document.removeEventListener('mouseup', block, true);
    document.removeEventListener('keydown', onKey, true);
    if (overlay) overlay.hidden = true;
    render();
  }
  const inPanel = e => e.composedPath().includes(host);
  function block(e) { if (!inPanel(e)) { e.preventDefault(); e.stopPropagation(); } }
  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); stopInspect(); } }
  function onMove(e) {
    if (inPanel(e)) return;
    if (inspectFor === 'colors') { highlight(e.target); showUnder(e.target); }
    else highlight(boxOf(e.target));
  }
  function onPick(e) {
    if (inPanel(e)) return;
    e.preventDefault(); e.stopPropagation();
    if (inspectFor === 'colors') { underEl = e.target; stopInspect(); return; }
    stopInspect();
    selectElement(boxOf(e.target));
  }
  function showColorsFor(el) {
    tab = 'colors'; underEl = el;
    if (!host || !host.isConnected || host.hidden) openPanel(); else render();
    (varInfo ? Promise.resolve(varInfo) : collectVars()).then(buildVarIndex).then(drawUnder);
    highlight(el);
    setTimeout(() => { if (!inspecting && overlay) overlay.hidden = true; }, 1200);
  }
  function highlight(el) {
    if (!overlay || !el || el.nodeType !== 1) return;
    const r = el.getBoundingClientRect();
    Object.assign(overlay.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    overlay.firstChild.textContent = shortName(el);
    overlay.hidden = false;
  }
  function selectElement(el) {
    selected = el; tab = 'element';
    if (!host || !host.isConnected || host.hidden) openPanel(); else render();
    highlight(el);
    setTimeout(() => { if (!inspecting && overlay) overlay.hidden = true; }, 1200);
  }

  // ---------- CSS & Save tab
  let cssPre = null;
  function refreshCssTab() { if (cssPre) cssPre.textContent = buildCss(true); }
  function cssTab() {
    cssPre = h('pre', { class: 'code' }, buildCss(true));
    const extra = h('textarea', { class: 'code', spellcheck: 'false', placeholder: '/* Any extra CSS rules you like, e.g.\nbody { font-size: 15px; } */' }, state.extra);
    let t = 0;
    extra.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { state.extra = extra.value; changed(); }, 250); });
    const file = h('input', { type: 'file', accept: '.css,text/css', hidden: true, onchange: e => importFile(e.target.files[0]) });
    return h('div', {},
      h('div', { class: 'row tools' },
        h('button', { class: 'primary', onclick: () => download(`${HOST}-theme.css`, buildCss(true)) }, '💾 Export .css'),
        h('button', { onclick: e => copy(buildCss(true), e.target) }, '📋 Copy'),
        h('button', { onclick: () => file.click() }, '📂 Import .css'), file),
      h('p', { class: 'muted' }, 'Saved automatically for ' + HOST + '. Export gives you a theme file with just your changes.'),
      h('h4', {}, 'Extra CSS (live)'), extra,
      h('h4', {}, 'Your whole theme'), cssPre,
      h('p', {}, h('button', { class: 'danger', onclick: () => {
        if (confirm('Delete all your changes for ' + HOST + '? This can’t be undone (export first if you want to keep them).')) {
          state = { enabled: true, vars: {}, rules: {}, extra: '' }; changed(); render();
        }
      } }, 'Delete all changes for this site')));
  }

  function download(name, text) {
    const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/css' })), download: name });
    root.append(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }
  function copy(text, btn) {
    const done = () => { const o = btn.textContent; btn.textContent = '✔ Copied'; setTimeout(() => { btn.textContent = o; }, 1500); };
    navigator.clipboard.writeText(text).then(done, () => {
      const ta = h('textarea', {}, text); root.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); done();
    });
  }
  function importFile(f) {
    if (!f) return;
    f.text().then(text => {
      if ((Object.keys(state.vars).length || Object.keys(state.rules).length || state.extra.trim()) &&
          !confirm('Replace your current changes for ' + HOST + ' with ' + f.name + '?')) return;
      const s = new CSSStyleSheet();
      try { s.replaceSync(text); } catch (e) { alert('Could not read that CSS file.'); return; }
      const vars = {}, rules = {}, extra = [];
      const take = (media, r) => {
        const sel = r.selectorText.trim();
        for (const [p, v] of decls(r.style)) {
          if (!media && p.startsWith('--') && /^(:root|html)$/.test(sel)) vars[p] = clean(v);
          else (rules[ruleKey(media, sel)] ||= {})[p] = clean(v);
        }
      };
      for (const r of s.cssRules) {
        if (r.selectorText !== undefined && r.style && !(r.cssRules && r.cssRules.length)) take('', r);
        else if (r.media && r.cssRules && [...r.cssRules].every(x => x.selectorText !== undefined)) [...r.cssRules].forEach(x => take(r.media.mediaText, x));
        else extra.push(r.cssText);
      }
      state = { enabled: true, vars, rules, extra: extra.join('\n\n') };
      changed(); render();
    });
  }

  // ---------------------------------------------------------------- panel look
  const PANEL_CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  .panel { position: fixed; top: 8px; bottom: 8px; width: 380px; display: flex; flex-direction: column;
    background: #1f2023; color: #e8e8ea; font-size: 12.5px; line-height: 1.4; border: 1px solid #3a3b40;
    border-radius: 10px; box-shadow: 0 8px 30px rgba(0,0,0,.45); overflow: hidden; }
  .panel.right { right: 8px; } .panel.left { left: 8px; }
  header { display: flex; align-items: center; gap: 8px; padding: 8px 10px; background: #2a2b2f; border-bottom: 1px solid #3a3b40; }
  header b { font-size: 13px; color: #ff6fa3; }
  header .host { flex: 1; color: #9a9aa2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  header .switch { display: flex; align-items: center; gap: 3px; color: #c8c8cc; cursor: pointer; }
  nav { display: flex; border-bottom: 1px solid #3a3b40; }
  nav button { flex: 1; border: 0; border-radius: 0; background: transparent; padding: 8px 4px; color: #9a9aa2; }
  nav button.on { color: #fff; box-shadow: inset 0 -2px #ff6fa3; }
  main { flex: 1; overflow: auto; padding: 10px; }
  button, select { font: inherit; color: #e8e8ea; background: #34353a; border: 1px solid #44454b; border-radius: 6px; padding: 4px 8px; cursor: pointer; }
  button:hover, select:hover { background: #3e3f45; }
  button.primary { background: #c8336b; border-color: #c8336b; color: #fff; }
  button.primary.active { background: #ff6fa3; color: #1f2023; }
  button.danger { color: #ff8a80; }
  input, textarea { font: inherit; color: #e8e8ea; background: #17181a; border: 1px solid #3a3b40; border-radius: 5px; padding: 4px 6px; min-width: 0; }
  input:focus, textarea:focus { outline: 1px solid #ff6fa3; }
  .swatch { position: relative; width: 26px; height: 22px; padding: 0; border: 1px solid #555; border-radius: 4px; overflow: hidden; flex: none; cursor: pointer;
    background: repeating-conic-gradient(#8a8a8a 0 25%, #d0d0d0 0 50%) 0 0 / 8px 8px; }
  .swatch:hover { border-color: #ff6fa3; background: repeating-conic-gradient(#8a8a8a 0 25%, #d0d0d0 0 50%) 0 0 / 8px 8px; }
  .swatch .fill { position: absolute; inset: 0; }
  .noswatch { width: 26px; flex: none; }
  .picker { position: fixed; width: 250px; padding: 10px; background: #26272b; color: #e8e8ea; border: 1px solid #4a4b52; border-radius: 10px;
    box-shadow: 0 12px 34px rgba(0,0,0,.55); font-size: 12px; z-index: 3; }
  .ptabs { display: flex; gap: 4px; margin-bottom: 8px; }
  .ptabs button { flex: 1; }
  .ptabs button.on { background: #c8336b; border-color: #c8336b; color: #fff; }
  .sv { position: relative; height: 150px; border-radius: 6px; cursor: crosshair; touch-action: none; }
  .sv::before, .sv::after { content: ''; position: absolute; inset: 0; border-radius: 6px; }
  .sv::before { background: linear-gradient(to right, #fff, rgba(255,255,255,0)); }
  .sv::after { background: linear-gradient(to top, #000, rgba(0,0,0,0)); }
  .knob { position: absolute; z-index: 1; width: 12px; height: 12px; border: 2px solid #fff; border-radius: 50%;
    box-shadow: 0 0 0 1px rgba(0,0,0,.7); transform: translate(-50%, -50%); pointer-events: none; }
  .bar { position: relative; height: 12px; margin-top: 10px; border-radius: 6px; cursor: pointer; touch-action: none; }
  .bar .knob { top: 50%; }
  .hue { background: linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00); }
  .alpha { background: repeating-conic-gradient(#8a8a8a 0 25%, #d0d0d0 0 50%) 0 0 / 8px 8px; }
  .alpha .tint { position: absolute; inset: 0; border-radius: 6px; }
  .prow { display: flex; gap: 6px; align-items: center; margin-top: 10px; }
  .prow .hex { flex: 1; font-family: ui-monospace, Consolas, monospace; }
  .prow .apct { width: 52px; }
  .prow .grow, .stop .grow { flex: 1; min-width: 0; accent-color: #ff6fa3; }
  .plabel { margin-top: 10px; font-size: 10.5px; letter-spacing: .06em; text-transform: uppercase; color: #ff9ec0; }
  .pal { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 5px; }
  .pal .swatch { width: 22px; height: 22px; }
  .addpal { width: 22px; height: 22px; padding: 0; line-height: 1; }
  .gwrap:empty { display: none; }
  .gwrap { margin-bottom: 8px; }
  .gbar { position: relative; height: 22px; border-radius: 5px; overflow: hidden;
    background: repeating-conic-gradient(#8a8a8a 0 25%, #d0d0d0 0 50%) 0 0 / 8px 8px; }
  .gbar .fill { position: absolute; inset: 0; }
  .stops { margin-top: 6px; }
  .stop { display: flex; gap: 6px; align-items: center; margin: 4px 0; }
  .stop.on .swatch { border-color: #ff6fa3; box-shadow: 0 0 0 1px #ff6fa3; }
  .stop .pos { width: 32px; text-align: right; margin: 0; }
  .row { display: flex; gap: 6px; align-items: center; margin-bottom: 8px; }
  .row input[type=search] { flex: 1; }
  .muted { color: #9a9aa2; margin: 6px 0; }
  .muted a { color: #ff9ec0; }
  h4 { margin: 12px 0 6px; font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: #ff9ec0; }
  .var { display: flex; align-items: center; gap: 6px; padding: 3px 4px; border-radius: 5px; }
  .var:hover { background: #26272b; }
  .var.changed .lbl span { color: #ffd36b; }
  .lbl { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .lbl span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .lbl code, code.sel { font-family: ui-monospace, Consolas, monospace; font-size: 10.5px; color: #8b8b93; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .var .val { width: 120px; font-family: ui-monospace, Consolas, monospace; font-size: 11px; }
  .reset { padding: 1px 6px; }
  .crumbs { display: flex; flex-wrap: wrap; gap: 3px; margin-bottom: 8px; }
  .crumbs button { padding: 2px 6px; font-size: 11px; font-family: ui-monospace, Consolas, monospace; }
  .crumbs button.on { border-color: #ff6fa3; color: #fff; }
  .rule { border: 1px solid #36373c; border-radius: 7px; padding: 6px; margin-bottom: 8px; background: #232428; }
  .rule.own { border-color: #c8336b; }
  .rhead { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; flex-wrap: wrap; }
  .rhead .selector { flex: 1; font-family: ui-monospace, Consolas, monospace; font-size: 11px; }
  code.sel { color: #ffd36b; font-size: 11px; white-space: normal; word-break: break-word; flex: 1; }
  .src { color: #75757d; font-size: 10.5px; }
  .prop { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; padding: 2px 0; }
  .prop.changed .pname { color: #ffd36b; }
  .pname { width: 118px; font-family: ui-monospace, Consolas, monospace; font-size: 11px; color: #7fd3ff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .prop .val { flex: 1; font-family: ui-monospace, Consolas, monospace; font-size: 11px; }
  .prop.add .pname-in { width: 118px; font-family: ui-monospace, Consolas, monospace; font-size: 11px; }
  .chips { width: 100%; padding-left: 123px; }
  .chip { font-size: 10.5px; padding: 1px 6px; margin: 1px 3px 1px 0; border-radius: 10px; }
  textarea.code { width: 100%; min-height: 110px; font-family: ui-monospace, Consolas, monospace; font-size: 11px; resize: vertical; }
  pre.code { white-space: pre-wrap; word-break: break-word; background: #17181a; border: 1px solid #3a3b40; border-radius: 5px; padding: 8px; font-family: ui-monospace, Consolas, monospace; font-size: 11px; max-height: 300px; overflow: auto; margin: 0; }
  .stylebox { margin-bottom: 10px; }
  .stylebox > h4 { margin-top: 4px; }
  .cgroup { border: 1px solid #36373c; border-radius: 7px; background: #232428; margin-bottom: 6px; padding: 0 8px; }
  .cgroup[open] { padding-bottom: 6px; }
  .cgroup summary { cursor: pointer; padding: 6px 0; font-weight: 600; display: flex; align-items: center; justify-content: space-between; list-style: none; }
  .cgroup summary::before { content: '▸'; color: #75757d; margin-right: 6px; }
  .cgroup[open] summary::before { content: '▾'; }
  .cgroup summary > span { flex: 1; }
  .cgroup summary .chg { color: #ffd36b; }
  .ctl { display: flex; align-items: center; gap: 6px; padding: 3px 0; }
  .ctl .clbl { width: 112px; color: #c8c8cc; flex: none; }
  .ctl .grow { flex: 1; min-width: 0; accent-color: #ff6fa3; }
  .ctl input[type=checkbox] { accent-color: #ff6fa3; }
  .ctl .pos { width: 46px; text-align: right; margin: 0; }
  .ctl select { flex: 1; }
  .under { margin-bottom: 8px; }
  .under:empty { display: none; }
  .under h4 { display: flex; align-items: center; gap: 6px; }
  .under h4 code { flex: 1; text-transform: none; letter-spacing: 0; color: #ffd36b; font-family: ui-monospace, Consolas, monospace; }
  .under .vars { border: 1px solid #c8336b; border-radius: 7px; padding: 4px; background: #26222a; }
  .overlay { position: fixed; pointer-events: none; background: rgba(255,111,163,.18); outline: 2px solid #ff6fa3; z-index: 1; }
  .overlay .tag { position: absolute; left: 0; top: -20px; background: #ff6fa3; color: #1f2023; font: 11px ui-monospace, Consolas, monospace; padding: 1px 5px; border-radius: 3px; white-space: nowrap; }
  [hidden] { display: none !important; }
  `;
})();
