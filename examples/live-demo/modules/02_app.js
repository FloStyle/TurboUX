
// Page state. The golden setup steps and the flow "when" expressions read and call these globals.
var app = { page: 'title', focus: 0, tab: 0, popup: null, popupFocus: 1, lang: 'en', master: 8, music: 6, subtitles: true };
var MENU = ['play', 'collection', 'settings', 'quit'];
var ROWS = ['master', 'music', 'subtitles', 'language', 'reset'];
function t(key) { return TEXT[app.lang][key]; }
function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
function prompt(glyphs, label) { return '<div class="prompt">' + glyphs.map(function (g) { return '<img alt="" src="' + GLYPH[g] + '">'; }).join('') + '<span>' + esc(label) + '</span></div>'; }
function head(title, crumbs) { return '<header class="head"><h1 class="page-title">' + esc(title) + '</h1><span class="crumbs">' + esc(crumbs) + '</span></header>'; }
function bar(items) { return '<footer class="bar">' + items.join('') + '</footer>'; }
function meter(n) { return '<span class="meter"><i style="width:' + n * 10 + '%"></i></span>'; }

function titleScreen() {
  return '<div class="screen title-screen"><img class="logo" src="img/logo.svg" alt=""><h1 class="game-name">DEMO GAME</h1><div class="press">' + esc(t('start')) + '</div></div>' +
    bar([prompt(['Key_Any'], t('startKey'))]);
}
function menuScreen() {
  var items = MENU.map(function (k, i) { return '<div class="menu-item' + (i === app.focus ? ' focus' : '') + '">' + esc(t(k)) + '</div>'; }).join('');
  return head(t('home'), 'DEMO GAME') +
    '<nav class="panel menu-panel">' + items + '</nav>' +
    '<section class="panel news"><h2 class="news-title">' + esc(t('newsTitle')) + '</h2><p class="news-text">' + esc(t('newsText')) + '</p><div class="news-card"></div>' +
    '<div class="meta"><span class="meta-build">' + esc(t('build')) + '</span> <span class="meta-sep">|</span> <span class="meta-region">' + esc(t('region')) + '</span></div></section>' +
    bar([prompt(['Key_Enter'], t('select')), prompt(['Key_Esc'], t('quit'))]);
}
function listScreen() {
  var kind = TABS[app.tab], list = LIST[kind];
  var tabs = TABS.map(function (k, i) { return '<div class="tab' + (i === app.tab ? ' active' : '') + '">' + esc(t(k)) + '</div>'; }).join('');
  var tiles = list.map(function (it, i) {
    return '<div class="tile' + (i === app.focus ? ' focus' : '') + '">' + (it.icon ? '<img src="' + it.icon + '" alt="">' : '<span class="value">' + esc(it.value) + '</span>') + '<span class="name">' + esc(it.name) + '</span></div>';
  }).join('');
  var cur = list[Math.min(app.focus, list.length - 1)];
  return head(t('collection'), t('home') + ' / ' + t('collection')) +
    '<section class="panel collection"><div class="tabs">' + tabs + '</div><h2 class="list-head">' + esc(t(kind)) + ': ' + list.length + ' ' + esc(t('owned')) + '</h2><div class="grid">' + tiles + '</div></section>' +
    '<aside class="panel detail"><h2 class="detail-name">' + esc(cur.name) + '</h2><p class="detail-text">' + esc(t(kind)) + '</p></aside>' +
    bar([prompt(['Key_Q', 'Key_E'], t('tabs')), prompt(['Key_Enter'], t('select')), prompt(['Key_Esc'], t('back'))]);
}
function settingsScreen() {
  var value = {
    master: '<span class="val">' + app.master + '</span>' + meter(app.master),
    music: '<span class="val">' + app.music + '</span>' + meter(app.music),
    subtitles: '<span class="val">' + esc(t(app.subtitles ? 'on' : 'off')) + '</span>',
    language: '<span class="val">' + esc(t('langName')) + '</span>',
    reset: ''
  };
  var rows = ROWS.map(function (k, i) { return '<div class="row' + (i === app.focus ? ' focus' : '') + '"><span class="' + (k === 'reset' ? 'reset-button' : 'label') + '">' + esc(t(k)) + '</span><span>' + value[k] + '</span></div>'; }).join('');
  return head(t('settings'), t('home') + ' / ' + t('settings')) + '<section class="panel settings">' + rows + '</section>' +
    bar([prompt(['Key_Left', 'Key_Right'], t('change')), prompt(['Key_Enter'], t('select')), prompt(['Key_Esc'], t('back'))]);
}
function popupLayer() {
  var p = app.popup;
  var buttons = ['yes', 'no'].map(function (k, i) { return '<div class="' + k + (i === app.popupFocus ? ' focus' : '') + '">' + esc(t(k)) + '</div>'; }).join('');
  return '<div class="veil"></div><div class="popup" role="dialog"><h2 class="popup-title">' + esc(t(p + 'Title')) + '</h2><p class="popup-text">' + esc(t(p + 'Text')) + '</p><div class="popup-buttons">' + buttons + '</div></div>' +
    bar([prompt(['Key_Enter'], t('confirm')), prompt(['Key_Esc'], t('cancel'))]);
}

// The whole stage is rendered again on each change, like a real UI framework would do.
function render() {
  var S = document.getElementById('stage');
  var body = app.page === 'title' ? titleScreen() : app.page === 'menu' ? menuScreen() : app.page === 'list' ? listScreen() : settingsScreen();
  if (app.popup) body = body.replace(/<footer class="bar">[\s\S]*<\/footer>$/, '') + popupLayer();
  S.innerHTML = '<div class="screen" data-page="' + app.page + '">' + body + '</div>';
}

function go(page) { app.page = page; app.focus = 0; app.popup = null; if (page === 'list') app.tab = 0; render(); }
function setTab(i) { app.tab = (i + TABS.length) % TABS.length; app.focus = 0; render(); }
function openPopup(kind) { app.popup = kind; app.popupFocus = 1; render(); }
function closePopup() { app.popup = null; render(); }
function setLanguage(lang) { app.lang = lang === 'fr' ? 'fr' : 'en'; render(); }
function resetSettings() { app.master = 8; app.music = 6; app.subtitles = true; }

function move(dx, dy) {
  if (app.popup) { if (dx) app.popupFocus = dx < 0 ? 0 : 1; return; }
  if (app.page === 'menu') app.focus = (app.focus + dy + MENU.length) % MENU.length;
  else if (app.page === 'list') { var n = LIST[TABS[app.tab]].length, f = app.focus + dx + dy * 3; if (f >= 0 && f < n) app.focus = f; }
  else if (app.page === 'settings') {
    if (dy) app.focus = (app.focus + dy + ROWS.length) % ROWS.length;
    var row = ROWS[app.focus];
    if (dx && (row === 'master' || row === 'music')) app[row] = Math.max(0, Math.min(10, app[row] + dx));
    if (dx && row === 'subtitles') app.subtitles = !app.subtitles;
    if (dx && row === 'language') app.lang = app.lang === 'en' ? 'fr' : 'en';
  }
}
function activate() {
  if (app.popup) {
    var kind = app.popup, yes = app.popupFocus === 0;
    app.popup = null;
    if (yes && kind === 'quit') app.page = 'title';
    if (yes && kind === 'reset') resetSettings();
    return;
  }
  if (app.page === 'menu') { var k = MENU[app.focus]; if (k === 'quit') return openPopup('quit'); go(k === 'play' ? 'list' : k === 'collection' ? 'list' : 'settings'); }
  else if (app.page === 'settings' && ROWS[app.focus] === 'reset') openPopup('reset');
}
function back() {
  if (app.popup) { app.popup = null; return; }
  if (app.page === 'menu') return openPopup('quit');
  if (app.page === 'list' || app.page === 'settings') { app.focus = app.page === 'settings' ? 2 : 1; app.page = 'menu'; }
}
document.addEventListener('keydown', function (e) {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (app.page === 'title') { if (e.key !== 'Shift') { e.preventDefault(); go('menu'); } return; }
  var k = e.key;
  if (k === 'ArrowUp') move(0, -1); else if (k === 'ArrowDown') move(0, 1);
  else if (k === 'ArrowLeft') move(-1, 0); else if (k === 'ArrowRight') move(1, 0);
  else if (k === 'Enter' || k === ' ') activate();
  else if (k === 'Escape' || k === 'Backspace') back();
  else if (app.page === 'list' && !app.popup && (k === 'q' || k === 'Q' || k === 'PageUp')) return setTab(app.tab - 1);
  else if (app.page === 'list' && !app.popup && (k === 'e' || k === 'E' || k === 'PageDown')) return setTab(app.tab + 1);
  else return;
  e.preventDefault();
  render();
});
document.querySelector('.demo-tools').addEventListener('click', function (e) {
  var b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.go) go(b.dataset.go);
  if (b.dataset.lang) setLanguage(b.dataset.lang);
});

// Fit the 1920 x 1080 stage into its box. In a 1920 x 1080 frame with the tools hidden, the scale is 1.
function fit() {
  var box = document.querySelector('.stage-box'), S = document.getElementById('stage');
  var w = box.clientWidth, h = box.clientHeight, k = Math.min(w / 1920, h / 1080);
  S.style.transform = 'scale(' + k + ')';
  S.style.left = Math.round((w - 1920 * k) / 2) + 'px';
  S.style.top = Math.round((h - 1080 * k) / 2) + 'px';
}
addEventListener('resize', fit);
fit();
render();
