/**
 * The in-page half of the coverage harness (R15). One script, injected into a page, that
 *   - lists every distinct interactive control by role and accessible name, with its section, whether it is visible, disabled or
 *     unnamed, and whether anything is listening for it (a "dead control" is an enabled, visible control with no handler of its
 *     own or on any ancestor, no link target and no native behaviour); and
 *   - records, in the capture phase, every control a page's user events reach, so a journey need not be changed to be counted.
 *
 * It is plain JavaScript in a string so it can be given to addInitScript as it is. React keeps each element's props on the
 * element (a key that begins "__reactProps$"), in the production build as in development: that is how a handler is seen without
 * clicking anything. Nothing here clicks, types or submits.
 */
export const PAGE_SCRIPT = String.raw`
(() => {
  if (window.__qedCov) return
  const CANDIDATES = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=tab], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=checkbox], [role=radio], [role=switch], [role=slider], [role=combobox], [role=option], [role=treeitem], [role=spinbutton], [role=searchbox], [role=textbox], [contenteditable=true], [tabindex]:not([tabindex="-1"])'
  const HANDLERS = ['onClick', 'onChange', 'onInput', 'onKeyDown', 'onKeyUp', 'onKeyPress', 'onSubmit', 'onPointerDown', 'onPointerUp', 'onMouseDown', 'onMouseUp', 'onPointerMove', 'onMouseMove', 'onTouchStart', 'onFocus', 'onDoubleClick']
  const propsOf = (el) => { const k = Object.keys(el).find((x) => x.startsWith('__reactProps$')); return k ? el[k] : null }
  const text = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim()
  const visible = (el) => {
    const r = el.getBoundingClientRect(); if (!r.width && !r.height) return false
    const s = getComputedStyle(el); if (s.visibility === 'hidden' || s.display === 'none') return false
    for (let n = el; n && n !== document.body; n = n.parentElement) { if (n.getAttribute('aria-hidden') === 'true' || n.hasAttribute('inert')) return false; const d = getComputedStyle(n); if (d.display === 'none' || d.visibility === 'hidden') return false }
    return true
  }
  const labelledBy = (el) => (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((id) => { const n = document.getElementById(id); return n ? name(n, true) : '' }).join(' ').trim()
  function name(el, inner) {
    if (!inner) { const lb = labelledBy(el); if (lb) return lb }
    const al = el.getAttribute('aria-label'); if (al && al.trim()) return al.trim()
    const tag = el.tagName.toLowerCase()
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      if (el.labels && el.labels.length) return Array.from(el.labels).map((l) => text(l)).join(' ').trim()
      const t = (el.getAttribute('type') || '').toLowerCase()
      if ((t === 'submit' || t === 'button' || t === 'reset') && el.value) return el.value
      return (el.getAttribute('placeholder') || el.getAttribute('title') || '').trim()
    }
    if (tag === 'img') return (el.getAttribute('alt') || el.getAttribute('title') || '').trim()
    let out = ''
    const walk = (n) => {
      if (n.nodeType === 3) { out += n.nodeValue; return }
      if (n.nodeType !== 1) return
      const e = n; if (e.getAttribute('aria-hidden') === 'true') return
      const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden') return
      const t = e.tagName.toLowerCase()
      if (t === 'svg') { const l = e.getAttribute('aria-label') || (e.querySelector('title') ? e.querySelector('title').textContent : ''); out += l ? ' ' + l + ' ' : ''; return }
      if (t === 'img') { out += ' ' + (e.getAttribute('alt') || '') + ' '; return }
      const al2 = e.getAttribute('aria-label'); if (e !== el && al2) { out += ' ' + al2 + ' '; return }
      for (const c of e.childNodes) walk(c)
    }
    walk(el)
    out = out.replace(/\s+/g, ' ').trim()
    return out || (el.getAttribute('title') || '').trim()
  }
  const implicitRole = (el) => {
    const r = el.getAttribute('role'); if (r) return r.split(' ')[0]
    const t = el.tagName.toLowerCase()
    if (t === 'a') return 'link'
    if (t === 'button') return 'button'
    if (t === 'select') return 'combobox'
    if (t === 'textarea') return 'textbox'
    if (t === 'summary') return 'disclosure'
    if (t === 'input') { const ty = (el.getAttribute('type') || 'text').toLowerCase(); return ({ checkbox: 'checkbox', radio: 'radio', range: 'slider', number: 'spinbutton', search: 'searchbox', button: 'button', submit: 'button', reset: 'button', file: 'file-input', color: 'color-input' })[ty] || 'textbox' }
    if (el.getAttribute('contenteditable') === 'true') return 'textbox'
    if (el.hasAttribute('tabindex')) return el.closest('svg') ? 'chart-point' : (el.getAttribute('aria-roledescription') || 'focusable')
    return 'generic'
  }
  const keyOf = (s) => s.toLowerCase().replace(/0x[0-9a-f]+/g, '#').replace(/[₹$€£¥]\s?[\d,.]+(\.\d+)?/g, '#').replace(/\b[0-9a-f]{6,}\b/g, '#').replace(/\d[\d,.:]*/g, '#').replace(/\s+/g, ' ').replace(/#( #)+/g, '#').trim().slice(0, 90)
  const SECTION = 'section, [role=region], form, dialog, [role=dialog], nav, header, aside, [role=group], fieldset, article, [role=tablist], [role=toolbar], [role=menu]'
  function section(el) {
    const s = el.parentElement && el.parentElement.closest(SECTION)
    if (!s) return 'page'
    const lb = labelledBy(s) || s.getAttribute('aria-label')
    if (lb) return keyOf(lb)
    const h = s.querySelector('h1, h2, h3, legend, caption')
    return h ? keyOf(text(h)) : s.tagName.toLowerCase()
  }
  function hasHandler(el) {
    const tag = el.tagName.toLowerCase()
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const p = propsOf(n)
      if (p) for (const h of HANDLERS) if (typeof p[h] === 'function') { if (n === el || h === 'onClick' || h === 'onPointerDown' || h === 'onMouseDown' || h === 'onKeyDown' || h === 'onSubmit') return n === el ? 'own' : 'ancestor' }
      if (tag === 'button' && n.tagName === 'FORM' && p && typeof p.onSubmit === 'function' && (el.getAttribute('type') || 'submit') === 'submit') return 'form'
    }
    if (tag === 'a' && el.getAttribute('href') && el.getAttribute('href') !== '#') return 'link'
    if (tag === 'summary') return 'native'
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return el.readOnly ? '' : 'native'
    if (el.form && (el.getAttribute('type') || 'submit') === 'submit') return 'native-form'
    return ''
  }
  /** A control inside one of several like rows (a list item, a table row, a card of a list): its own name is then the row's data. */
  function inRow(el) {
    const r = el.closest('li, tr, article, [role=listitem], [role=row]')
    if (!r || !r.parentElement) return false
    let n = 0
    for (const c of r.parentElement.children) if (c.tagName === r.tagName) n++
    return n >= 2
  }
  function info(el) {
    const role = implicitRole(el), nm = name(el, false), h = hasHandler(el)
    const dis = el.disabled === true || el.getAttribute('aria-disabled') === 'true'
    const ro = el.readOnly === true && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el)
    return { row: inRow(el), rect: { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }, inline: cs.display === 'inline' || cs.display === 'inline-block' && el.tagName === 'A' && !!el.closest('p, li, td, dd, span.small, .small'), role, name: nm, nameKey: keyOf(nm), section: section(el), tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || '', href: el.tagName === 'A' ? (el.getAttribute('href') || '') : '', handler: h, disabled: dis, readOnly: ro, unnamed: nm === '', dead: !dis && !ro && h === '' && el.tagName.toLowerCase() !== 'label', visible: visible(el), expanded: el.getAttribute('aria-expanded'), hasPopup: el.getAttribute('aria-haspopup') || '', download: el.hasAttribute('download') || (el.getAttribute('href') || '').includes('/export') }
  }
  function controls(root) {
    const out = [], seen = new Set()
    for (const el of (root || document).querySelectorAll(CANDIDATES)) {
      if (seen.has(el)) continue; seen.add(el)
      const i = info(el)
      if (i.role === 'generic') continue
      // a landmark or a scroll region that can take focus (so a keyboard can scroll it) is not a control unless something listens on it
      if (['region', 'group', 'article', 'list', 'listitem', 'table', 'row', 'cell', 'main', 'navigation', 'dialog', 'heading', 'figure', 'status', 'alert', 'banner', 'contentinfo', 'complementary', 'form', 'tabpanel', 'toolbar', 'tablist', 'menu'].includes(i.role) && !(i.handler === 'own')) continue
      // a bare focusable container with no role and no handler of its own is not a control (a scroll region, a card): keep chart points and custom widgets that listen
      if (i.role === 'focusable' && !i.handler && !el.getAttribute('aria-label')) continue
      if (!i.visible) continue
      out.push(i)
    }
    return out
  }
  let sink = null
  const EVENTS = ['click', 'change', 'input', 'keydown', 'submit']
  function start(mark) {
    sink = mark
    const last = new WeakMap()
    for (const ev of EVENTS) document.addEventListener(ev, (e) => {
      try {
        let el = e.target && e.target.closest ? e.target.closest(CANDIDATES) : null
        if (!el && e.type === 'submit') return
        if (!el) return
        if (e.type === 'keydown' && !['Enter', ' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Escape'].includes(e.key)) return
        const now = Date.now(), prev = last.get(el)
        if (prev && prev.ev === e.type && now - prev.t < 400) return
        last.set(el, { ev: e.type, t: now })
        const i = info(el)
        sink({ route: location.pathname, width: innerWidth, event: e.type + (e.type === 'keydown' ? ':' + e.key : ''), role: i.role, name: i.name, nameKey: i.nameKey, section: i.section })
      } catch (x) { /* a recorder must never break a page */ }
    }, true)
  }
  window.__qedCov = { controls, info, start }
})()
`
