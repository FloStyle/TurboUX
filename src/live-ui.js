// DOM helpers and the stylesheet of the live panels. All class names start with "lv-" and every
// color reads an application custom property first, so the panels follow the chrome theme.
export const LIVE_CSS = `
.lv{font:13px/1.4 system-ui,"Segoe UI",sans-serif;color:var(--chrome-ink,#ededed);min-width:0}
.lv *{box-sizing:border-box}
.lv :focus-visible{outline:2px solid var(--chrome-accent,#bbb);outline-offset:1px}
.lv-head{display:flex;align-items:center;gap:6px;margin:0 0 8px;min-height:26px}
.lv-head h2{flex:1;min-width:0;margin:0;font-size:16px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lv-head .lv-sub{font-size:11px;color:var(--chrome-muted,#bcbcbc);white-space:nowrap}
.lv-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;min-height:24px;padding:2px 8px;border:1px solid var(--chrome-line,#3a3a3a);border-radius:var(--radius,.375rem);background:var(--chrome-raised,#2d2d2d);color:var(--chrome-ink,#ededed);font:inherit;font-size:12px;line-height:1.2;cursor:pointer;white-space:nowrap;text-decoration:none}
.lv-btn:hover:not(:disabled){background:var(--chrome-hover,#3b3b3b)}
.lv-btn:disabled{opacity:.5;cursor:default}
.lv-btn-main{background:var(--chrome-ink,#ededed);border-color:var(--chrome-ink,#ededed);color:#191919;font-weight:600}
.lv-btn-main:hover:not(:disabled){background:#fff}
.lv-btn-quiet{background:transparent;border-color:transparent;color:var(--chrome-muted,#bcbcbc)}
.lv-btn-quiet:hover:not(:disabled){color:var(--chrome-ink,#ededed)}
.lv-btn-danger{color:var(--chrome-error,#f2a79d)}
.lv-icon{min-width:24px;padding:2px 4px}
.lv-input,.lv select,.lv textarea{width:100%;min-width:0;padding:3px 6px;border:1px solid var(--chrome-line,#3a3a3a);border-radius:var(--radius,.375rem);background:#1b1b1b;color:var(--chrome-ink,#ededed);font:inherit;font-size:12px}
.lv textarea{resize:vertical;line-height:1.35}
.lv select{min-height:24px;cursor:pointer}
.lv-field{display:grid;gap:2px;margin:0 0 6px;font-size:11px;color:var(--chrome-muted,#bcbcbc)}
.lv-pair{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.lv-pair-ev{grid-template-columns:4.2em 1fr}
.lv-actions{display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin:6px 0 0}
.lv-muted{color:var(--chrome-muted,#bcbcbc)}
.lv-small{font-size:11px}
.lv-mono{font-family:var(--mono,ui-monospace,Consolas,monospace);font-size:11px}
.lv-clip{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.lv-clamp{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.lv-empty,.lv-loading{padding:8px 0;font-size:12px;color:var(--chrome-muted,#bcbcbc)}
.lv-loading::after{content:"";display:inline-block;width:1.2em;text-align:left;animation:lv-dots 1.2s steps(4) infinite}
@keyframes lv-dots{0%{content:""}25%{content:"."}50%{content:".."}75%{content:"..."}}
.lv-error{padding:6px 8px;border-left:2px solid var(--chrome-error,#f2a79d);background:#2a2020;font-size:12px;color:var(--chrome-ink,#ededed);overflow-wrap:anywhere}
.lv-error .lv-btn{margin-top:4px}
.lv-msg{display:block;min-height:0;font-size:11px;color:var(--chrome-muted,#bcbcbc);overflow-wrap:anywhere}
.lv-msg:empty{display:none}
.lv-msg[data-kind=error]{color:var(--chrome-error,#f2a79d)}
.lv-msg[data-kind=ok]{color:#a9d4b0}
.lv-notice{margin:0 0 8px;padding:6px 8px;border-radius:var(--radius,.375rem);background:#2f2a20;font-size:12px;overflow-wrap:anywhere}
.lv-notice .lv-actions{margin-top:4px}
.lv-answers{display:grid;gap:2px;margin:0 0 8px}
.lv-answer{display:grid;grid-template-columns:2.6em 1fr;align-items:baseline;column-gap:6px;width:100%;padding:4px 6px;border:1px solid transparent;border-radius:var(--radius,.375rem);background:var(--chrome-raised,#2a2a2a);color:inherit;font:inherit;text-align:left;cursor:pointer}
.lv-answer:hover{background:var(--chrome-hover,#3b3b3b)}
.lv-answer[aria-pressed=true]{border-color:var(--chrome-accent,#bbb)}
.lv-answer b{font-size:18px;font-weight:600;text-align:right;font-variant-numeric:tabular-nums}
.lv-answer span{font-size:12px;font-weight:600}
.lv-answer small{grid-column:2;font-size:11px;color:var(--chrome-muted,#bcbcbc);line-height:1.3}
.lv-evbar{display:flex;height:6px;margin:2px 0 3px;border-radius:3px;overflow:hidden;background:#1b1b1b}
.lv-evbar i{display:block;height:100%}
.lv-legend{display:flex;flex-wrap:wrap;gap:2px 8px;margin:0 0 8px;font-size:11px;color:var(--chrome-muted,#bcbcbc)}
.lv-legend span{display:inline-flex;align-items:center;gap:3px}
.lv-chips{display:flex;flex-wrap:wrap;gap:3px;margin:0 0 6px}
.lv-chip{padding:1px 7px;min-height:22px;border:1px solid var(--chrome-line,#3a3a3a);border-radius:11px;background:transparent;color:var(--chrome-muted,#bcbcbc);font:inherit;font-size:11px;cursor:pointer;white-space:nowrap}
.lv-chip:hover{color:var(--chrome-ink,#ededed)}
.lv-chip[aria-pressed=true]{background:var(--chrome-active,#404040);border-color:var(--chrome-accent,#bbb);color:var(--chrome-ink,#ededed)}
.lv-search{margin:0 0 6px}
.lv-group{margin:10px 0 2px;padding:0 0 2px;border-bottom:1px solid #ffffff12;font-size:11px;font-weight:600;letter-spacing:.03em;text-transform:uppercase;color:var(--chrome-muted,#bcbcbc);display:flex;justify-content:space-between;gap:6px}
.lv-row{display:flex;align-items:center;gap:5px;width:100%;min-height:26px;padding:3px 4px;border:0;border-radius:4px;background:transparent;color:inherit;font:inherit;font-size:13px;text-align:left;cursor:pointer}
.lv-row:hover{background:var(--chrome-hover,#333)}
.lv-row[aria-expanded=true]{background:var(--chrome-raised,#2d2d2d)}
.lv-row>.lv-clip{flex:1}
.lv-item{padding:4px 4px 6px;border-bottom:1px solid #ffffff0d}
.lv-item:last-child{border-bottom:0}
.lv-item-head{display:flex;align-items:flex-start;gap:5px;min-width:0}
.lv-link{padding:0;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer;min-width:0}
.lv-link:hover{text-decoration:underline}
.lv-panel{margin:2px 0 8px;padding:8px;border-radius:0 0 var(--radius,.375rem) var(--radius,.375rem);background:var(--chrome-raised,#2a2a2a)}
.lv-badge{display:inline-flex;align-items:center;flex:none;height:17px;padding:0 5px;border-radius:3px;background:#3a3a3a;color:var(--chrome-ink,#ededed);font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
.lv-badge[data-ev=E0]{background:transparent;box-shadow:inset 0 0 0 1px #555;color:#aaa}
.lv-badge[data-ev=E1]{background:#3d4540}.lv-badge[data-ev=E2]{background:#3f5446}.lv-badge[data-ev=E3]{background:#44634d}.lv-badge[data-ev=E4]{background:#4a7555}.lv-badge[data-ev=E5]{background:#56895f}
.lv-badge[data-kind=issue]{background:#4a3a2a;color:#f0d2a8}
.lv-badge[data-kind=error]{background:#4a2c2a;color:var(--chrome-error,#f2a79d)}
.lv-badge[data-kind=warning]{background:#463d26;color:#e9cf8f}
.lv-badge[data-kind=info]{background:#333;color:#bbb}
.lv-badge[data-kind=new]{background:#5a3a24;color:#ffd7b0}
.lv-dot{display:inline-block;flex:none;width:8px;height:8px;border-radius:50%;background:#666}
.lv-dot[data-game=in-progress]{background:#d9b36c}
.lv-dot[data-game=older-version]{background:#8fa9c9}
.lv-dot[data-game=done],.lv-dot[data-game=shipped],.lv-dot[data-game=integrated]{background:#8fc79a}
.lv-dot[data-game=none-known],.lv-dot[data-game=""]{background:transparent;box-shadow:inset 0 0 0 1.5px #777}
.lv-prov{display:inline-flex;align-items:center;flex:none;height:17px;padding:0 5px;border-radius:3px;font-size:10.5px;font-weight:600;white-space:nowrap;background:#333;color:#ccc}
.lv-prov[data-prov=game]{background:#2f4434;color:#b9e0c0}
.lv-prov[data-prov=authored]{background:#2f3a4a;color:#bcd0ea}
.lv-prov[data-prov=ai-placeholder]{background:#4a2c2a;color:var(--chrome-error,#f2a79d)}
.lv-prov[data-prov=ai-accepted]{background:#3e3550;color:#d6c6f2}
.lv-prov[data-prov=unknown]{background:#463d26;color:#e9cf8f}
.lv-sev{flex:none;width:3px;align-self:stretch;border-radius:2px;background:#777}
.lv-sev[data-sev=error]{background:var(--chrome-error,#f2a79d)}
.lv-sev[data-sev=warning]{background:#e3c27a}
.lv-rules{width:100%;margin:0 0 6px;border-collapse:collapse;font-size:11px}
.lv-rules td{padding:2px 3px;border-bottom:1px solid #ffffff0d}
.lv-rules td:not(:first-child){width:2.6em;text-align:right;font-variant-numeric:tabular-nums;color:var(--chrome-muted,#bcbcbc)}
.lv-rules tr{cursor:pointer}
.lv-rules tr:hover td{background:var(--chrome-hover,#333)}
.lv-rules tr[aria-selected=true] td{background:var(--chrome-active,#404040);color:var(--chrome-ink,#ededed)}
.lv-rules th{padding:2px 3px;font-weight:600;font-size:10.5px;text-align:right;color:var(--chrome-muted,#bcbcbc)}
.lv-rules th:first-child{text-align:left}
.lv-details{border-top:1px solid #ffffff12}
.lv-details>summary{display:flex;align-items:center;gap:6px;min-height:28px;padding:4px 0;font-size:12px;font-weight:600;cursor:pointer;list-style:none}
.lv-details>summary::-webkit-details-marker{display:none}
.lv-details>summary::before{content:"";width:0;height:0;border:4px solid transparent;border-left:5px solid var(--chrome-muted,#bcbcbc);margin-right:1px;transition:transform .1s}
.lv-details[open]>summary::before{transform:rotate(90deg) translateX(2px)}
.lv-details>summary>.lv-clip{flex:1}
.lv-details>div{padding:0 0 8px}
.lv-sum-count{font-size:11px;font-weight:400;color:var(--chrome-muted,#bcbcbc);font-variant-numeric:tabular-nums}
.lv-log{max-height:140px;margin:4px 0 0;padding:6px;overflow:auto;border-radius:4px;background:#171717;color:#cfcfcf;font:10.5px/1.4 var(--mono,ui-monospace,Consolas,monospace);white-space:pre-wrap;overflow-wrap:anywhere}
.lv-pack{max-height:260px}
.lv-job{margin:0 0 8px}
.lv-job-line{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--chrome-muted,#bcbcbc)}
.lv-job-line[data-status=failed]{color:var(--chrome-error,#f2a79d)}
.lv-spin{width:10px;height:10px;border:2px solid #666;border-top-color:var(--chrome-ink,#ededed);border-radius:50%;animation:lv-spin .8s linear infinite}
@keyframes lv-spin{to{transform:rotate(360deg)}}
.lv-strip{display:flex;gap:6px;margin:0 -2px 8px;padding:2px 2px 6px;overflow-x:auto;scrollbar-width:thin}
.lv-thumb{flex:none;display:grid;gap:2px;width:112px;padding:0;border:0;background:none;color:var(--chrome-muted,#bcbcbc);font:inherit;font-size:10.5px;text-align:left;cursor:pointer}
.lv-thumb img,.lv-thumb .lv-noimg{display:block;width:112px;height:63px;border-radius:3px;background:#151515;object-fit:cover;box-shadow:inset 0 0 0 1px #ffffff14}
.lv-thumb .lv-noimg{display:grid;place-items:center;color:#777;font-size:10px}
.lv-thumb:hover img{box-shadow:0 0 0 1px var(--chrome-accent,#bbb)}
.lv-thumb[data-default=true] span::after{content:" (default)";color:#888}
.lv-kv{display:grid;grid-template-columns:minmax(64px,38%) 1fr;gap:2px 8px;margin:0 0 6px;font-size:12px}
.lv-kv dt{color:var(--chrome-muted,#bcbcbc);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lv-kv dd{margin:0;min-width:0;overflow-wrap:anywhere}
.lv-swatch{display:inline-block;width:10px;height:10px;margin-right:4px;border-radius:2px;vertical-align:-1px;box-shadow:inset 0 0 0 1px #ffffff30}
.lv-title{margin:0 0 2px;font-size:16px;font-weight:600;overflow-wrap:anywhere}
.lv-meta{margin:0 0 8px;font-size:11px;color:var(--chrome-muted,#bcbcbc);overflow-wrap:anywhere}
.lv-issue{display:grid;gap:4px;margin:0 0 4px;padding:4px 5px;border-radius:4px;background:#ffffff08}
.lv-issue.lv-closed>.lv-clamp{color:var(--chrome-muted,#bcbcbc);text-decoration:line-through}
.lv-issue-head{display:flex;align-items:center;gap:4px;min-width:0}
.lv .lv-issue-state{width:auto;flex:none;max-width:7.5em;min-height:22px;padding:1px 4px;font-size:11px}
.lv-issue-head .lv-btn{min-height:22px;padding:1px 5px;font-size:11px}
.lv-issue .lv-field{margin:0}
.lv-comment-text{margin:2px 0;font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}
.lv-more{margin:4px 0}
.lv a{color:inherit}
.lv .lv-mono{font-family:var(--mono,ui-monospace,Consolas,monospace);font-size:11px}
.lv-group .lv-link{text-transform:inherit;letter-spacing:inherit;font-weight:inherit}
.lv-num{flex:none;min-width:2em;text-align:right;font-size:11px;color:var(--chrome-muted,#bcbcbc);font-variant-numeric:tabular-nums}
.lv-cover{flex:none;font-size:10.5px;color:var(--chrome-muted,#bcbcbc);font-variant-numeric:tabular-nums}
.lv-people{display:inline-flex;flex:none;gap:1px}
.lv-person{display:inline-grid;place-items:center;min-width:17px;height:17px;padding:0 2px;border-radius:9px;background:#2f3a4a;color:#cfe0f5;font-size:9.5px;font-weight:700;letter-spacing:.02em}
.lv-badge[data-kind=ok]{background:#2f4434;color:#b9e0c0}
.lv-badge[data-status=proposed]{background:#3e3550;color:#d6c6f2}
.lv-badge[data-status=pending]{background:#463d26;color:#e9cf8f}
.lv-badge[data-status=requested]{background:#2f3a4a;color:#bcd0ea}
.lv-badge[data-status=rejected]{background:#3a3a3a;color:#999;text-decoration:line-through}
.lv-badge[data-decision=exception]{background:#2f3a4a;color:#bcd0ea}
.lv-badge[data-decision=fix]{background:#463d26;color:#e9cf8f}
.lv-badge[data-decision=wontfix]{background:#3a3a3a;color:#aaa}
.lv-sev[data-sev=ok]{background:#6f9479}
.lv-sev[data-sev=info]{background:#666}
.lv-finding-row{display:flex;align-items:flex-start;gap:2px;min-width:0}
.lv-finding-row>.lv-row{flex:1;min-width:0}
.lv .lv-decide-btn{flex:none;min-height:22px;margin-top:2px;padding:1px 5px;font-size:11px}
.lv-decide{margin:2px 0 6px 8px;padding:6px 8px;border-left:2px solid var(--chrome-line,#3a3a3a);background:#ffffff06;border-radius:0 4px 4px 0}
.lv-decide .lv-chips{margin:4px 0 6px}
.lv-rule-decisions{margin:0 0 4px;padding:0 0 4px;border-bottom:1px solid #ffffff0d;font-size:11px}
.lv-must{margin:0 0 8px}
.lv-must-open>.lv-details>summary{color:#e9cf8f}
.lv-bulk{position:sticky;top:0;z-index:1;margin:0 0 6px;padding:4px 0;background:var(--chrome-panel,#232323)}
.lv-bulk-on{padding:6px;border:1px solid var(--chrome-line,#3a3a3a);border-radius:var(--radius,.375rem)}
.lv-bulk .lv-input{margin:4px 0 0}
.lv-check{display:flex;align-items:center;gap:5px;margin:0 0 4px;cursor:pointer}
.lv input[type=checkbox]{width:14px;height:14px;margin:0;accent-color:#bbb;flex:none}
.lv-sel-row .lv-finding-row{align-items:flex-start}
.lv-sel-row .lv-check-box,.lv-item-head .lv-check-box{margin:6px 2px 0 2px}
.lv-inline-form{margin:6px 0 0}
.lv-subgroup{margin:6px 0 0;font-size:11px;color:var(--chrome-muted,#bcbcbc)}
.lv-sub-head{display:flex;justify-content:space-between;gap:6px;margin:2px 0 3px;font-size:11px;font-weight:600;color:var(--chrome-muted,#bcbcbc)}
.lv-sub-head span+span{font-weight:400}
.lv-intent{display:flex;align-items:center;gap:6px;min-height:22px;padding:1px 4px;font-size:12px;border-radius:3px;background:#ffffff05;margin:0 0 2px}
.lv-name{grid-template-columns:minmax(0,1fr)}
.lv-name .lv-input{margin:0}
.lv-hits{display:grid;margin:2px 0;padding:2px;max-height:220px;overflow:auto;border:1px solid var(--chrome-line,#3a3a3a);border-radius:4px;background:#1b1b1b}
.lv-hit{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:0 6px;padding:3px 4px;border:0;border-radius:3px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.lv-hit:hover,.lv-hit:focus-visible{background:var(--chrome-hover,#333)}
.lv-hit-path{grid-column:1 / -1}
.lv-bind-status{display:flex;flex-wrap:wrap;align-items:center;gap:4px;min-width:0;max-width:100%;min-height:0;margin:2px 0 0}
.lv-bind-status>*{min-width:0;max-width:100%}
.lv-bind-status:empty{display:none}
.lv-bind-status>.lv-clip{flex:1 1 0;min-width:0}
.lv-cands{display:grid;width:100%}
.lv .lv-cand{justify-content:flex-start;min-height:20px;padding:1px 4px}
.lv-tok{min-height:24px;font-size:12px}
.lv-tok-sample{display:inline-grid;place-items:center;flex:none;width:18px;height:18px;border-radius:3px;font-size:12px;line-height:1;color:var(--chrome-ink,#ededed);background:#1b1b1b;overflow:hidden}
.lv-tok-color{box-shadow:inset 0 0 0 1px #ffffff30}
.lv-tok-radius{width:16px;height:16px;border:1.5px solid #999;border-right-color:transparent;border-bottom-color:transparent;background:transparent}
.lv-tok-value{max-width:30%;flex:none;font-size:10.5px}
.lv-tok-name{display:block;color:#bcd0ea;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lv-near{display:grid;grid-template-columns:auto minmax(0,1fr) auto auto minmax(0,1fr) auto;align-items:center;gap:4px;min-height:22px;font-size:11px}
.lv-near .lv-link{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lv-palette{display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:4px}
.lv-pal{display:grid;gap:1px;min-width:0;padding:5px 6px;border:1px solid var(--chrome-line,#3a3a3a);border-radius:var(--radius,.375rem);background:var(--chrome-raised,#2a2a2a);color:inherit;font:inherit;font-size:12px;text-align:left;cursor:grab}
.lv-pal:hover:not(:disabled){border-color:var(--chrome-accent,#bbb)}
.lv-pal:disabled{cursor:default;opacity:.7}
.lv-pal[data-status=candidate]{border-style:dashed}
.lv-concept-img{display:block;width:100%;aspect-ratio:16/9;margin:4px 0 0;border-radius:3px;background:#151515;object-fit:contain;box-shadow:inset 0 0 0 1px #ffffff14}
.lv-noimg.lv-concept-img{display:grid;place-items:center;color:#777;font-size:11px}
.lv-concept-ctl{display:flex;align-items:center;gap:6px;margin:6px 0 0}
.lv-concept-ctl input[type=range]{flex:1;min-width:0;accent-color:#bbb}
.lv-concept-ctl select{width:auto}
.lv-concept .lv-job{margin:6px 0 0}
.lv-upload{margin:0 0 4px}
.lv .lv-file{width:100%;font-size:11px;color:var(--chrome-muted,#bcbcbc)}
.lv-job-result:empty{display:none}
.lv-sync-result{margin:4px 0 0}
.lv-sha{display:block;padding:3px 5px;border-radius:3px;background:#1b1b1b;overflow-wrap:anywhere;user-select:all}
.lv-layers{display:grid}
.lv-layer{display:flex;align-items:center;gap:4px;min-width:0;min-height:22px;padding:1px 4px;border:0;border-radius:3px;background:transparent;color:inherit;font:inherit;font-size:12px;text-align:left;cursor:pointer}
.lv-layer:hover{background:var(--chrome-hover,#333)}
.lv-layer[aria-selected=true]{background:var(--chrome-active,#404040);box-shadow:inset 2px 0 0 var(--chrome-accent,#bbb)}
.lv-layer .lv-badge{height:15px;font-size:10px;max-width:40%;overflow:hidden;text-overflow:ellipsis}
.lv-kv-style dd{display:grid;gap:0}
`;

// h('div', {class: 'x', onclick: fn, 'aria-label': 'y'}, child, 'text', [more])
export function lvH(tag, props, ...kids) {
 const el = document.createElement(tag);
 if (props) for (const [k, v] of Object.entries(props)) {
  if (v == null || v === false) continue;
  if (k === 'class') el.className = v;
  else if (k === 'text') el.textContent = v;
  else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
  else if (k === 'value') el.value = v;
  else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'open' || k === 'hidden') el[k] = !!v;
  else el.setAttribute(k, v === true ? '' : String(v));
 }
 lvAppend(el, kids);
 return el;
}
export function lvAppend(el, kids) {
 for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
 return el;
}
export const lvBtn = (label, onclick, cls = '', props = {}) => lvH('button', { type: 'button', class: ('lv-btn ' + cls).trim(), onclick, ...props }, label);
export function lvSelect(options, value, props = {}) {
 const s = lvH('select', props);
 for (const o of options) { const [v, label] = Array.isArray(o) ? o : [o, o]; s.append(lvH('option', { value: v, selected: v === value }, label)); }
 if (value != null && !options.some(o => (Array.isArray(o) ? o[0] : o) === value)) s.append(lvH('option', { value, selected: true }, value));
 return s;
}
export const lvField = (label, control) => lvH('label', { class: 'lv-field' }, label, control);
export const lvEmpty = text => lvH('p', { class: 'lv-empty' }, text);
export const lvLoading = (text = 'Loading') => lvH('p', { class: 'lv-loading', role: 'status' }, text);
export function lvError(error, retry) {
 const text = error && error.offline ? 'The service does not answer. Check that the TurboUX server runs.' : 'Could not load: ' + ((error && error.message) || error);
 return lvH('div', { class: 'lv-error', role: 'alert' }, lvH('div', null, text), retry ? lvBtn('Retry', retry) : null);
}
export function lvMsg() { return lvH('output', { class: 'lv-msg', 'aria-live': 'polite' }); }
export function lvSay(out, text, kind = '') { out.textContent = text || ''; if (kind) out.dataset.kind = kind; else delete out.dataset.kind; }
export function lvHead(title, sub, ...tools) {
 return lvH('div', { class: 'lv-head' }, lvH('h2', null, title), sub ? lvH('span', { class: 'lv-sub' }, sub) : null, ...tools);
}
export function lvDetails(label, count, open, ontoggle, ...body) {
 const d = lvH('details', { class: 'lv-details', open }, lvH('summary', null, lvH('span', { class: 'lv-clip' }, label), count != null ? lvH('span', { class: 'lv-sum-count' }, count) : null), lvH('div', null, ...body));
 if (ontoggle) d.addEventListener('toggle', () => ontoggle(d.open, d));
 return d;
}
// Two-step button: the first press arms it, the second within 4 s does the action.
export function lvConfirmBtn(label, confirmLabel, action, cls = '') {
 let timer = null;
 const b = lvBtn(label, () => {
  if (!timer) { b.textContent = confirmLabel; b.classList.add('lv-btn-danger'); timer = setTimeout(reset, 4000); return; }
  reset(); action();
 }, cls);
 function reset() { clearTimeout(timer); timer = null; b.textContent = label; b.classList.remove('lv-btn-danger'); }
 return b;
}
export function lvStore(key, value) {
 try { if (value === undefined) return localStorage.getItem(key) || ''; localStorage.setItem(key, value); } catch { /* storage can be blocked */ }
 return value || '';
}
export function lvColor(value) { return /^(#|rgb|hsl)/i.test(String(value || '').trim()); }
