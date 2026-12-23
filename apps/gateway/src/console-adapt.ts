// Console mobile-adapt injection (dsh-web mobile-adapt approach, gateway edition).
//
// The relayed dsh console is the official desktop Web GUI; below ~1024px it
// auto-collapses the sidebar and its narrow/portrait experience is not adapted
// for phones (the dsh-web project fixes the same official UI with an injected
// portrait-touch layer; this module ports the frame/column core of that layer
// so phones reach the conversation reliably without touching the node).
//
// Mechanism: relayHttp() buffers small text/html GET responses from the node
// and passes them through the injection helpers before streaming them out.
// `injectTransportOwnership()` always declares the relayed page as the
// operator's own console (settings durability); `injectMobileAdapt()` adds the
// viewport layer, whose <style> + <script> only activate when the viewport is
// portrait, has a coarse pointer and is narrower than 1100px (sessionStorage
// 'dsh-gw-force-desktop=1' opts out) — desktop and landscape stay visually
// untouched.
//
// Selector strategy mirrors dsh-remote-web-ui: this cohort's CSS Modules
// classes are hash-prefixed with the semantic name as a stable suffix
// (e.g. `T62Cia_centerCol`), so [class$="_centerCol"] survives rebuilds that
// only change the hash prefix.
//
// Kill switch: DSH_GATEWAY_CONSOLE_ADAPT=0 disables the mobile-adapt layer
// (transport ownership stays injected either way).
// Debug aid: open the console with ?gwAdaptDebug=1 to show a live pill with
// viewport/column geometry.

export const CONSOLE_ADAPT_ENABLED = process.env.DSH_GATEWAY_CONSOLE_ADAPT !== '0'

/** Marker placed in injected pages so a proxy chain cannot double-inject. */
const INJECT_MARKER = 'dsh-gw-mobile-adapt'

/** Marker for the transport-ownership injection (also proxy-chain guarded). */
const TRANSPORT_MARKER = 'dsh-gw-transport-owner'

/** Marker for the console machine-scope injection (also proxy-chain guarded). */
const SCOPE_MARKER = 'dsh-gw-console-scope'

/**
 * Insert one injection payload before </head> (falling back to </body> or
 * document end), shared by every console-HTML injection.
 * @param html - the upstream index document (UTF-8 text).
 * @param payload - the markup/script block to insert.
 * @returns the document with the payload inserted.
 */
function insertBeforeHeadEnd(html: string, payload: string): string {
  const headEnd = html.indexOf('</head>')
  if (headEnd !== -1) return html.slice(0, headEnd) + payload + html.slice(headEnd)
  const bodyEnd = html.lastIndexOf('</body>')
  if (bodyEnd !== -1) return html.slice(0, bodyEnd) + payload + html.slice(bodyEnd)
  return html + payload
}

/**
 * Inject the transport-ownership override into one relayed console HTML
 * document. The relayed page runs under the gateway's authority, not the
 * node's loopback, so the dsh client classifies it as a non-loopback page and
 * disables Host settings persistence (Settings → Model then reports "settings
 * are unavailable in this browser"). Declaring `ownsHost` on the
 * `__DSH_TRANSPORT__` carrier makes `ctx.connection.isLoopback` report the
 * privileged surface as reachable, without replacing the page's HTTP/WebSocket
 * transport — the relay already carries those.
 * @param html - the upstream index document (UTF-8 text).
 * @returns the document with the ownership script inserted before </head> (or </body>).
 */
export function injectTransportOwnership(html: string): string {
  if (html.includes(TRANSPORT_MARKER)) return html
  const payload =
    `<!-- ${TRANSPORT_MARKER} -->` +
    `<script id="${TRANSPORT_MARKER}-js">` +
    `(function(){var t=window.__DSH_TRANSPORT__||(window.__DSH_TRANSPORT__={});t.ownsHost=true})();` +
    `</` + `script>`
  return insertBeforeHeadEnd(html, payload)
}

/**
 * Scope machine-less requests issued by a relayed console page to the machine
 * in its own URL (`/console/<machineId>/...`).
 *
 * The official dsh web builds its fetch/XHR/WebSocket URLs from
 * `location.origin`, so they are absolute paths without a machineId. The
 * gateway can guess from `Referer` for HTTP, but browsers do not send a
 * Referer on a WebSocket upgrade, and a session-level binding is shared by
 * every tab in the browser (opening machine B silently rewired machine A's
 * later requests and WS reconnects to B). This script wraps those three APIs
 * before the app boots and prefixes same-origin paths with the console's own
 * `/console/<machineId>` segment, which the gateway already strips on the way
 * to the node. Requests already carrying the prefix or going to another origin
 * are left untouched.
 * @param html - the upstream index document (UTF-8 text).
 * @returns the document with the scope script inserted before </head> (or </body>).
 */
export function injectConsoleScope(html: string): string {
  if (html.includes(SCOPE_MARKER)) return html
  const payload =
    `<!-- ${SCOPE_MARKER} -->` +
    `<script id="${SCOPE_MARKER}-js">` +
    SCOPE_JS +
    `</` + `script>`
  return insertBeforeHeadEnd(html, payload)
}

const SCOPE_JS = `
(function () {
  var match = new RegExp('^/console/([^/]+)(?:/|$)').exec(location.pathname)
  if (!match) return
  var prefix = '/console/' + match[1]
  function within(pathname) {
    return pathname === prefix || pathname.indexOf(prefix + '/') === 0
  }
  function scoped(raw) {
    try {
      var abs = new URL(String(raw), location.href)
      var proto = abs.protocol
      if (abs.host !== location.host) return null
      if (proto !== 'http:' && proto !== 'https:' && proto !== 'ws:' && proto !== 'wss:') return null
      if (within(abs.pathname)) return null
      return abs
    } catch (e) { return null }
  }
  function scopedHref(raw, ws) {
    var abs = scoped(raw)
    if (abs === null) return null
    if (ws) abs.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    abs.pathname = prefix + abs.pathname
    return abs.href
  }
  var NativeWS = window.WebSocket
  if (typeof NativeWS === 'function') {
    var ScopedWS = function (url, protocols) {
      var next = scopedHref(url, true)
      if (next !== null) url = next
      return protocols === undefined ? new NativeWS(url) : new NativeWS(url, protocols)
    }
    ScopedWS.prototype = NativeWS.prototype
    ScopedWS.CONNECTING = NativeWS.CONNECTING
    ScopedWS.OPEN = NativeWS.OPEN
    ScopedWS.CLOSING = NativeWS.CLOSING
    ScopedWS.CLOSED = NativeWS.CLOSED
    window.WebSocket = ScopedWS
  }
  if (typeof window.fetch === 'function') {
    var nativeFetch = window.fetch
    window.fetch = function (input, init) {
      try {
        if (typeof input === 'string' || (typeof URL === 'function' && input instanceof URL)) {
          var next = scopedHref(input, false)
          if (next !== null) input = next
        } else if (typeof Request === 'function' && input instanceof Request) {
          var reqNext = scopedHref(input.url, false)
          if (reqNext !== null) input = new Request(reqNext, input)
        }
      } catch (e) {}
      return nativeFetch.call(this, input, init)
    }
  }
  var XHR = window.XMLHttpRequest
  if (XHR && XHR.prototype && typeof XHR.prototype.open === 'function') {
    var nativeOpen = XHR.prototype.open
    XHR.prototype.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments)
      try {
        var next = scopedHref(url, false)
        if (next !== null) args[1] = next
      } catch (e) {}
      return nativeOpen.apply(this, args)
    }
  }
})()
`

/**
 * Inject the mobile-adapt layer into one relayed console HTML document.
 * @param html - the upstream index document (UTF-8 text).
 * @param opts - when `marker` is true, a pure-CSS visible dot (no JS required)
 *   is added on narrow portrait screens so a device test can tell whether the
 *   injected document is the one the browser actually renders (open the
 *   console URL with ?gwmark=1).
 * @returns the document with the layer inserted before </head> (or </body>).
 */
export function injectMobileAdapt(html: string, opts: { marker?: boolean; css?: boolean; js?: boolean } = {}): string {
  if (html.includes(INJECT_MARKER)) return html
  // ?gwNoCss=1 strips the injected <style>; ?gwNoJs=1 strips the injected
  // <script>. Both default to on; used as a no-DevTools A/B bisect for the
  // "conversation blanks on portrait while a queued message is steered" bug.
  const showCss = opts.css !== false
  const showJs = opts.js !== false
  const markerCss = opts.marker
    ? '\n@media (max-width:1100px) and (orientation:portrait){html>body::after{content:"◉";position:fixed;right:6px;top:6px;z-index:2147483647;font:20px/1 sans-serif;color:#0f0;text-shadow:0 0 3px #000}}'
    : ''
  let payload = `<!-- ${INJECT_MARKER} -->`
  if (showCss) payload += `<style id="${INJECT_MARKER}-css">${ADAPT_CSS}${markerCss}</style>`
  if (showJs) payload += `<script id="${INJECT_MARKER}-js">${ADAPT_JS}</` + `script>`
  return insertBeforeHeadEnd(html, payload)
}

/**
 * Rules are scoped under body.dsh-gw-mobile so desktop/landscape never sees
 * them. Ported from dsh-remote-web-ui mobile-adapt (Apache-2.0) and trimmed to
 * the frame/column + composer essentials verified against this cohort's
 * semantic class suffixes.
 */
const ADAPT_CSS = `
html,body{height:100%}
/* Leave the AppFrame's native height:100% alone. A 100dvh override re-resolves
   on iOS when the viewport changes (keyboard / queue-dock collapse) and a
   WebKit grid re-layout then squeezes the center column, blanking the
   conversation; the native 100% chain already fills the shell. */
/* Sidebar controls: bigger touch targets — enlarge the BUTTON box, never the
   icon glyph. The _panelIcon class is the <svg> inside the toggle; forcing a
   min-width on it stretches the icon itself to 44px (the "huge button"
   mobile bug). _railFish does not exist in this cohort, so it matched
   nothing; the toggle button lives in _logoRow (class ..._iconButton). */
body.dsh-gw-mobile [class$="_logoRow"] [class*="_iconButton"],body.dsh-gw-mobile [class$="_newSession"]{min-width:44px;min-height:44px}
/* Collapsed rail on phones: pin it to a 0-width track so the sidebar is
   fully hidden and the conversation fills the frame. The AppFrame's
   native narrow solve keeps a 56px icon rail, which has no place on a
   390px phone; the iOS-verified dsh-web reference zeros the track instead.
   (A WebKit "conversation blanks when a queued message is steered in"
   regression was originally blamed on this override and it was dropped in
   ef09fd0; the real cause was the settings-dialog _panel rules matching the
   queue dock's own .panel, fixed by scoping every _panel rule under the
   settings _overlay further down. Keeping the collapsed track pinned to 0 is
   safe now.) */
body.dsh-gw-mobile [class$="_frame"][data-sidebar-collapsed]{grid-template-columns:0 minmax(0,1fr) 0 !important}
body.dsh-gw-mobile [class$="_frame"][data-sidebar-collapsed] [class$="_sidebarCol"]{grid-column:1/2}
body.dsh-gw-mobile [class$="_frame"][data-sidebar-collapsed] [class$="_centerCol"]{grid-column:2/3}
body.dsh-gw-mobile [class$="_frame"][data-sidebar-collapsed] [class$="_detailsCol"]{grid-column:3/4}
/* The right-hand details column has no room on a phone; hide it entirely. */
body.dsh-gw-mobile [class$="_detailsCol"]{display:none !important}
/* On touch, taps leave :hover/:focus stuck, so official Tooltip bubbles stay
   visible on mobile — hide them (user message bubbles have no tooltip role). */
body.dsh-gw-mobile [class*="_bubble"][role="tooltip"]{display:none}
/* PlanReviewPanel shares the _frame/_card suffixes and overflows a narrow
   phone; pin it to the viewport with border-box and cap its height. */
body.dsh-gw-mobile [class$="_composerSeat"] [class$="_frame"]{box-sizing:border-box;width:100%;max-width:100%;padding-left:12px;padding-right:12px;height:auto;max-height:calc(100dvh - 96px);align-items:flex-start;overflow-y:auto}
body.dsh-gw-mobile [class$="_composerSeat"] [class$="_frame"] [class$="_card"]{max-width:none;width:100%}
/* Message list breathing room on narrow screens. */
body.dsh-gw-mobile [class$="_scroll"]{padding:8px 10px}
/* 16px inputs prevent iOS focus zoom. */
body.dsh-gw-mobile [class$="_input"],body.dsh-gw-mobile textarea,body.dsh-gw-mobile input{font-size:16px}
/* Composer clears the iOS home indicator. */
body.dsh-gw-mobile [class$="_composer"]{padding-bottom:calc(4px + env(safe-area-inset-bottom))}
/* Composer toolbar: keep the right group (model + context meter + send) on the
   SAME line as the left tools on phones. The desktop flex-wrap pushes the
   trailing group onto a second line once the model trigger's 45cqw cap is too
   wide; shrink the trigger so its long name truncates (ellipsis) instead. */
body.dsh-gw-mobile [class$="_row"]{flex-wrap:nowrap !important;gap:8px !important}
body.dsh-gw-mobile [class$="_tools"]{gap:8px !important}
body.dsh-gw-mobile [class$="_trailing"]{gap:8px !important}
body.dsh-gw-mobile [class$="_trailing"] [class$="_trigger"]{max-width:96px !important;height:24px !important;min-height:24px !important;font-size:11px !important}
body.dsh-gw-mobile [class$="_trailing"] [class$="_trigger"] [class$="_triggerEffort"]{font-size:11px !important}
/* Slightly smaller message type on phones. */
body.dsh-gw-mobile [class$="_scrollBody"] [class$="_root"],body.dsh-gw-mobile [class$="_scrollBody"] [class$="_bubble"]{font-size:14.5px}
/* Settings dialog: the desktop panel is a two-column layout (188px nav + 157px
   options) that collapses field rows to ~101px on a 390px phone, which forces
   labels/values into one-character-per-line vertical text. Stack a horizontally
   scrollable nav (tabs) above a full-width, scrollable options body instead. */
body.dsh-gw-mobile [class$="_overlay"]{padding:8px!important;align-items:center!important;justify-content:center!important}
/* Scope every _panel rule under the settings _overlay: the queue dock's
   own .panel (a shared CSS-module suffix) was being blown up to ~360px-wide,
   near-full-height by the settings-panel sizing, so the queued-messages box
   replaced the conversation on portrait. Only the settings dialog is an
   _overlay > _panel, so scoping keeps the queue dock compact. */
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"]{width:min(calc(100vw - 48px),360px)!important;max-width:min(calc(100vw - 48px),360px)!important;height:min(calc(100dvh - 52px),820px)!important;max-height:min(calc(100dvh - 52px),820px)!important;flex-direction:column!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"]>[class$="_nav"]{width:100%!important;height:auto!important;flex:0 0 auto!important;flex-direction:row!important;overflow-x:auto!important;border-right:none!important;border-bottom:1px solid rgba(127,127,127,.25)!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"]>[class$="_nav"] [class$="_navList"]{display:flex!important;flex-direction:row!important;flex-wrap:nowrap!important;overflow-x:auto!important;width:auto!important;height:auto!important;gap:4px!important;padding:8px 10px!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"]>[class$="_nav"] [class$="_navCell"]{flex:0 0 auto!important;white-space:nowrap!important;padding:8px 12px!important;border-radius:8px!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"]>[class$="_nav"] [class$="_navTitle"]{white-space:nowrap!important;padding:10px!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"]>[class$="_content"]{box-sizing:border-box!important;width:100%!important;max-width:100%!important;min-width:0!important;flex:1 1 auto!important;display:flex!important;flex-direction:column!important;overflow:hidden!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"]>[class$="_content"] [class$="_options"]{box-sizing:border-box!important;width:100%!important;max-width:100%!important;min-width:0!important;flex:1 1 auto!important;overflow-y:auto!important;padding:14px 16px!important;border:none!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_options"] *{box-sizing:border-box!important;max-width:100%!important;min-width:0!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_section"],body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_row"]{width:100%!important;min-width:0!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_rowText"],body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_desc"]{min-width:0!important}
/* The General tab's font-size row (字号大小): the generic [class$="_options"] *
   min-width:0 — needed so long labels wrap inside the 360px-capped panel — also
   overrides the theme stepper's own min-width:72px / height:36px and the value
   cell's min-width:18px, collapsing the pill into a tiny sliver on phones.
   Restore the control's intrinsic size (the selectors below carry higher
   specificity than the * rule, so they win the !important tie) and reveal its
   up/down arrows (no hover on touch), so the setting stays readable and usable
   instead of a tiny clump. */
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_stepper"]{min-width:72px!important;height:36px!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_stepper"] [class$="_value"]{min-width:18px!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_stepper"] [class$="_arrows"]{opacity:1!important}
/* Settings section bodies (the tab sub-pages) still lay out for the desktop
   ~800px pane; inside a 360px capped panel their own two-column grids and long
   headline/action rows crush. Give the scroll area a modest inset (the 4px
   earlier left content crowding the panel's 32px rounded corners) and let the
   section-internal rows/cards wrap to the full content width instead of
   truncating their long labels or overflowing their action row. */
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_rowHead"]{flex-wrap:wrap!important;row-gap:8px!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_rowActions"]{flex-wrap:wrap!important;row-gap:6px!important;margin-left:auto!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_addActions"]{flex-direction:column!important;align-items:stretch!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_addActions"] [class$="_addButton"]{width:100%!important;min-width:0!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_cards"]{grid-template-columns:1fr!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_tabs"]{gap:16px!important;overflow-x:auto!important;flex-wrap:nowrap!important}
body.dsh-gw-mobile [class$="_overlay"] [class$="_panel"] [class$="_tabs"] [class$="_tab"]{flex:0 0 auto!important;white-space:nowrap!important}
`

/**
 * The injected script: viewport gate + a debug pill behind ?gwAdaptDebug=1.
 * Runs in the console page (classic browser scope; no imports).
 */
const ADAPT_JS = `
(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  if (window.__dshGwAdaptInstalled) return
  window.__dshGwAdaptInstalled = true
  var KEY = 'dsh-gw-force-desktop'

  // ---- Engine polyfills FIRST (this head script runs before the app bundle):
  // vendor browsers on older Chromium (HeyTap Chrome/115, many built-ins) lack
  // Promise.withResolvers / AbortSignal.any and crash the dsh client boot, so
  // its mux/events chain never starts and session lists never load. ----
  if (typeof Promise !== 'undefined' && typeof Promise.withResolvers !== 'function') {
    try {
      Promise.withResolvers = function () {
        var resolve_
        var reject_
        var promise = new Promise(function (resolve, reject) { resolve_ = resolve; reject_ = reject })
        return { promise: promise, resolve: resolve_, reject: reject_ }
      }
    } catch (e) {}
  }
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any !== 'function') {
    try {
      AbortSignal.any = function (signals) {
        var c = new AbortController()
        var fire = function () {
          try { c.abort(new DOMException('Aborted by AbortSignal.any', 'AbortError')) } catch (e) { c.abort() }
        }
        var list = signals && typeof signals[Symbol.iterator] === 'function' ? Array.from(signals) : []
        for (var i = 0; i < list.length; i++) {
          var s = list[i]
          if (s && s.aborted) { fire(); break }
          if (s && typeof s.addEventListener === 'function') s.addEventListener('abort', fire, { once: true })
        }
        return c.signal
      }
    } catch (e) {}
  }
  // ---- WebKit/Firefox Function.prototype.toString normalization: the dsh
  // client validates "plain object/array" by EXACT-matching
  //   Function.prototype.toString.call(Object|Array)
  // against V8's compact single-line "function X() { [native code] }".
  // WebKit (iOS Safari and Chrome/CriOS) and Firefox render the native-code
  // body wrapped in newlines plus indentation, so the exact match fails,
  // snapshotJsonValue rejects every assistant-stream
  // chunk, the session event-feed subscriber throws, and the whole conversation
  // renders zero message rows on iOS. Normalize the native form to V8's exact
  // form so the check passes on every engine. ----
  if (typeof Function !== 'undefined' && Function.prototype && Function.prototype.toString) {
    try {
      var origFunctionToString = Function.prototype.toString
      var functionToStringAlreadyCompact = false
      try { functionToStringAlreadyCompact = origFunctionToString.call(Object) === 'function Object() { [native code] }' } catch (e) {}
      if (!functionToStringAlreadyCompact) {
        Function.prototype.toString = function () {
          var text = origFunctionToString.call(this)
          // Only rewrite genuine native functions (whose source carries the
          // "[native code]" marker); user code passes through untouched.
          if (typeof text === 'string' && text.indexOf('[native code]') !== -1) {
            var prefix = 'function '
            if (text.slice(0, prefix.length) === prefix) {
              var brace = text.indexOf(' {')
              if (brace !== -1) {
                return 'function ' + text.slice(prefix.length, brace) + ' { [native code] }'
              }
            }
          }
          return text
        }
      }
    } catch (e) {}
  }

  var ACTIVE = 'dsh-gw-mobile'
  var pill = null

  function isMobile () {
    try {
      if (!window.matchMedia('(orientation: portrait)').matches) return false
      if (!window.matchMedia('(pointer: coarse)').matches) return false
      if (window.innerWidth >= 1100) return false
      if (window.sessionStorage.getItem(KEY) === '1') return false
      return true
    } catch (e) { return false }
  }

  function collapsed () {
    return document.querySelector('[class$="_frame"][data-sidebar-collapsed]') !== null
  }

  function toggleSidebar () {
    var before = collapsed()
    var el = document.querySelector(
      '[class$="_railFish"] button, [class$="_logoRow"] [class*="_iconButton"], [class$="_panelIcon"]'
    )
    if (el) el.click()
    window.setTimeout(function () {
      if (collapsed() === before) {
        var b = document.querySelector('[class$="_sidebarCol"] button')
        if (b) b.click()
      }
    }, 150)
  }

  function pillText () {
    var c = document.querySelector('[class$="_centerCol"]')
    var s = document.querySelector('[class$="_scroll"]')
    return 'adapt=' + (document.body.classList.contains(ACTIVE) ? 1 : 0) +
      ' w=' + window.innerWidth + 'px' +
      ' center=' + (c ? Math.round(c.getBoundingClientRect().width) : -1) + 'px' +
      ' scroll=' + (s ? Math.round(s.getBoundingClientRect().height) : -1) + 'px' +
      ' collapsed=' + (collapsed() ? 1 : 0)
  }

  function ensurePill () {
    if (pill !== null || !document.body) return
    if (location.search.indexOf('gwAdaptDebug') === -1) return
    pill = document.createElement('div')
    pill.style.cssText = [
      'position:fixed', 'right:6px', 'top:calc(6px + env(safe-area-inset-top))',
      'z-index:2147483000', 'background:rgba(0,0,0,.72)', 'color:#9f6',
      'font:11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace',
      'padding:4px 8px', 'border-radius:8px', 'pointer-events:none', 'white-space:pre'
    ].join(';')
    document.body.appendChild(pill)
  }

  function tick () {
    if (!document.body) return
    var m = isMobile()
    document.body.classList.toggle(ACTIVE, m)
    if (pill === null) ensurePill()
    if (pill !== null) pill.textContent = pillText()
  }

  function start () {
    ensurePill()
    tick()
    window.setInterval(tick, 600)
    window.addEventListener('orientationchange', tick)
    window.addEventListener('resize', tick)
    // Opening a session from the expanded sidebar must fold the sidebar back so
    // the conversation gets the full phone width (the expanded 280px sidebar
    // would otherwise squeeze the center to ~110px on a 390px phone).
    document.addEventListener('click', function (e) {
      if (!document.body.classList.contains(ACTIVE)) return
      var frame = document.querySelector('[class$="_frame"]')
      if (!frame || frame.hasAttribute('data-sidebar-collapsed')) return
      var t = e.target
      if (!(t instanceof Element)) return
      if (t.closest('[class$="_sessionRow"]') !== null || t.closest('[class$="_newSession"]') !== null) {
        window.setTimeout(toggleSidebar, 120)
      }
    }, true)
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start)
  } else {
    start()
  }
})()
`
