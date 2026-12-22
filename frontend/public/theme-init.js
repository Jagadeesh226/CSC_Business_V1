// Sets the colour theme before the app's styles paint, so there is no flash of
// the wrong theme. A separate file (not inline) because the site's
// Content-Security-Policy allows scripts from 'self' only. Same key and rules as
// src/lib/theme.ts: a saved "light" or "dark", otherwise the device setting.
;(function () {
  var theme = 'light'
  try {
    var saved = window.localStorage.getItem('csc-theme')
    if (saved === 'light' || saved === 'dark') theme = saved
    else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) theme = 'dark'
  } catch (e) {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) theme = 'dark'
  }
  var root = document.documentElement
  root.setAttribute('data-theme', theme)
  root.style.colorScheme = theme
})()
