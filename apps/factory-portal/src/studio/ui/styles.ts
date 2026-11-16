/**
 * Studio stylesheet. Self-contained: no @import, no url(), no web fonts.
 * Colour pairs are chosen for >= 4.5:1 contrast (text on --bg and --panel,
 * --on-accent on --accent) in both the light and dark palettes.
 */
export const STUDIO_CSS = `
:root{
  --bg:#f4f5f7;--panel:#ffffff;--sunk:#eef0f3;--text:#16191d;--muted:#4b5360;--line:#c9ced6;
  --accent:#1f4fd1;--on-accent:#ffffff;--accent-soft:#e6ecfc;--focus:#1f4fd1;
  --ok:#0a6b36;--ok-soft:#e3f4ea;--warn:#8a4b00;--warn-soft:#fdf1e0;--bad:#b42318;--bad-soft:#fdeceb;
  --shadow:0 10px 30px rgba(15,20,30,.18);color-scheme:light dark
}
@media (prefers-color-scheme:dark){:root{
  --bg:#0f1216;--panel:#171b21;--sunk:#1f242c;--text:#e8ebef;--muted:#a9b1bc;--line:#3a424d;
  --accent:#8aa6ff;--on-accent:#0b1020;--accent-soft:#1d2840;--focus:#9db5ff;
  --ok:#62d394;--ok-soft:#14281d;--warn:#f2b866;--warn-soft:#2c2112;--bad:#ff8a80;--bad-soft:#2e1716;
  --shadow:0 10px 30px rgba(0,0,0,.5)
}}
*{box-sizing:border-box}
[hidden]{display:none!important}
html,body{height:100%}
body{margin:0;font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--text)}
h1{font-size:22px;margin:0 0 8px}h2{font-size:17px;margin:0 0 8px}h3{font-size:15px;margin:14px 0 6px}
p{margin:6px 0}
a{color:var(--accent)}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.skip{position:absolute;left:8px;top:-40px;background:var(--panel);color:var(--text);padding:8px;border:1px solid var(--line);z-index:10}
.skip:focus{top:8px}
button,input,select,textarea{font:inherit;color:var(--text)}
input,select,textarea,.rt-area{background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:7px 9px;width:100%;min-height:36px}
input[type=checkbox],input[type=radio]{width:18px;height:18px;min-height:0;padding:0;accent-color:var(--accent);flex:none}
input[type=color]{padding:2px;width:48px;height:36px}
textarea{min-height:90px;resize:vertical}
input[aria-invalid=true],textarea[aria-invalid=true]{border-color:var(--bad)}
button{cursor:pointer;border:1px solid var(--line);background:var(--panel);border-radius:6px;padding:7px 12px;min-height:36px;line-height:1.2}
button:hover:not(:disabled){border-color:var(--accent)}
button:disabled{opacity:.55;cursor:not-allowed}
button.primary{background:var(--accent);border-color:var(--accent);color:var(--on-accent);font-weight:600}
button.danger{color:var(--bad);border-color:var(--bad)}
button.ghost{background:transparent;border-color:transparent}
button.ghost:hover:not(:disabled){border-color:var(--line)}
button.link{background:none;border:0;color:var(--accent);text-decoration:underline;padding:2px 4px;min-height:0}
button.icon{padding:4px 8px;min-width:32px}
button.big{padding:12px 20px;font-size:16px}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.row.end{justify-content:flex-end}
.spacer{flex:1}
.mt{margin-top:8px}
.hint{font-size:13px;margin:0 0 6px;color:var(--muted)}
.stack>*+*{margin-top:10px}
.field{margin:10px 0}
.field>label,.field>.flabel{display:block;font-weight:600;margin-bottom:4px}
.field .help{color:var(--muted);font-size:13px;margin:4px 0 0}
.field .err{color:var(--bad);font-size:13px;margin:4px 0 0}
.check{display:flex;gap:8px;align-items:center;margin:8px 0;font-weight:400}
.money{display:flex;align-items:center;gap:6px}
.money span{color:var(--muted);font-weight:600}
.notice{border-radius:8px;padding:10px 12px;margin:10px 0;border:1px solid var(--line);background:var(--sunk)}
.notice.bad{border-color:var(--bad);background:var(--bad-soft)}
.notice.warn{border-color:var(--warn);background:var(--warn-soft)}
.notice.ok{border-color:var(--ok);background:var(--ok-soft)}
.error{color:var(--bad)}
.muted{color:var(--muted)}
.small{font-size:.85em}
.divider{display:flex;align-items:center;gap:.75rem;margin:1.25rem 0 .75rem;color:var(--muted);font-size:.9em}
.divider::before,.divider::after{content:'';flex:1;border-top:1px solid var(--line)}
#emailSignin label{display:block;margin:.5rem 0 .25rem;font-weight:600}
#emailSignin input{width:100%;max-width:100%}
.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:16px;margin:0 0 14px}
.badge{display:inline-block;border-radius:999px;padding:1px 9px;font-size:12px;font-weight:600;border:1px solid currentColor;white-space:nowrap}
.badge.ok{color:var(--ok)}.badge.warn{color:var(--warn)}.badge.bad{color:var(--bad)}.badge.muted{color:var(--muted)}
/* top bar */
.topbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 16px;background:var(--panel);border-bottom:1px solid var(--line);min-height:56px}
.brand{font-weight:700;font-size:16px}
.save{font-size:13px;color:var(--muted);display:inline-flex;align-items:center;gap:6px}
.save::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--muted)}
.save.saved::before{background:var(--ok)}.save.saving::before{background:var(--accent)}
.save.offline::before,.save.error::before{background:var(--bad)}.save.offline,.save.error{color:var(--bad)}
.save.dirty::before{background:var(--warn)}
.tools{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.account{display:flex;gap:6px;align-items:center;font-size:13px;color:var(--muted)}
.toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);background:var(--text);color:var(--bg);padding:10px 16px;border-radius:8px;box-shadow:var(--shadow);max-width:min(560px,calc(100vw - 32px));z-index:50}
.toast.bad{background:var(--bad);color:#fff}
/* screens */
.screen{max-width:960px;margin:24px auto;padding:0 16px}
.narrow{max-width:520px;margin:40px auto}
.store-list{list-style:none;margin:0;padding:0}
.store-list li{display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--line)}
.store-list li:last-child{border-bottom:0}
.store-list .name{flex:1;min-width:0;font-weight:600;overflow-wrap:anywhere}
.tpl-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px;margin-top:6px}
.tpl{display:block;border:2px solid var(--line);border-radius:10px;padding:12px;cursor:pointer;background:var(--panel)}
.tpl:has(input:checked){border-color:var(--accent);background:var(--accent-soft)}
.tpl:focus-within{outline:3px solid var(--focus);outline-offset:2px}
.tpl .tname{display:flex;gap:8px;align-items:center;font-weight:700}
.tpl .tdesc{color:var(--muted);font-size:13px;margin:6px 0 0}
fieldset{border:0;padding:0;margin:12px 0}
legend{font-weight:600;padding:0}
/* editor */
.editor{display:grid;grid-template-columns:300px minmax(0,1fr) 350px;height:calc(100vh - 57px);min-height:480px}
.col{min-width:0;min-height:0;overflow:auto;background:var(--panel)}
.left{border-right:1px solid var(--line);display:flex;flex-direction:column}
.right{border-left:1px solid var(--line);padding:12px}
.center{background:var(--bg);display:flex;flex-direction:column}
.mtabs{display:none}
.ltabs{display:flex;border-bottom:1px solid var(--line);overflow-x:auto;flex:none}
.ltabs button{flex:1;border:0;border-bottom:3px solid transparent;border-radius:0;background:transparent;padding:10px 6px;white-space:nowrap}
.ltabs button[aria-selected=true]{border-bottom-color:var(--accent);font-weight:700}
.lbody{padding:12px;overflow:auto;flex:1}
.list{list-style:none;margin:0;padding:0}
.list li{display:flex;align-items:center;gap:4px;padding:4px;border:1px solid var(--line);border-radius:8px;margin-bottom:6px;background:var(--panel)}
.list li.sel{border-color:var(--accent);background:var(--accent-soft)}
.list li.fixed{background:var(--sunk)}
.list li.drop-before{box-shadow:0 -3px 0 var(--accent)}
.list li.drop-after{box-shadow:0 3px 0 var(--accent)}
.list li.dragging{opacity:.5}
.list li.hidden-block .pick{text-decoration:line-through;color:var(--muted)}
.list .pick{flex:1;min-width:0;text-align:left;border:0;background:transparent;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:6px}
.list .grip{cursor:grab;color:var(--muted);padding:0 4px;user-select:none}
.list .sub{display:block;font-size:12px;color:var(--muted)}
.sec-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin:14px 0 6px}
.sec-head h3{margin:0}
.ptools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 12px;background:var(--panel);border-bottom:1px solid var(--line)}
.seg{display:inline-flex}
.seg button{border-radius:0;margin-left:-1px}
.seg button:first-child{border-radius:6px 0 0 6px;margin-left:0}
.seg button:last-child{border-radius:0 6px 6px 0}
.seg button[aria-pressed=true]{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.frame-wrap{flex:1;overflow:auto;display:flex;justify-content:center;align-items:flex-start;padding:12px}
#preview{border:1px solid var(--line);background:#fff;height:100%;min-height:420px;width:100%;transition:width .2s}
#preview.dev-tablet{width:768px;max-width:100%}
#preview.dev-mobile{width:375px;max-width:100%}
.checklist{list-style:none;margin:8px 0 0;padding:0}
.checklist li{display:flex;gap:8px;align-items:flex-start;padding:4px 0}
.checklist .mark{flex:none;width:20px;height:20px;border-radius:50%;border:2px solid var(--muted);display:inline-flex;align-items:center;justify-content:center;font-size:12px;margin-top:6px}
.checklist li.done .mark{background:var(--ok);border-color:var(--ok);color:var(--panel)}
.checklist li.done .link{color:var(--muted)}
.checklist .hint{display:block;font-size:12px;color:var(--muted);padding-left:4px}
details>summary{cursor:pointer;font-weight:700;padding:4px 0}
.insp-head{display:flex;align-items:center;gap:8px;justify-content:space-between;margin-bottom:6px}
.list-field{border:1px solid var(--line);border-radius:8px;padding:8px;margin:6px 0}
.list-field>legend{padding:0 4px}
.list-item{border:1px dashed var(--line);border-radius:8px;padding:8px;margin:8px 0;background:var(--sunk)}
.list-item .row{justify-content:flex-end}
.img-pick{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.img-pick img,.thumb{width:72px;height:72px;object-fit:cover;border-radius:6px;border:1px solid var(--line);background:var(--sunk)}
.thumb-fallback{display:flex;align-items:center;justify-content:center;font-size:11px;color:var(--muted);text-align:center;padding:4px;overflow:hidden}
.rt-tools{display:flex;gap:4px;flex-wrap:wrap;margin-bottom:4px}
.rt-area{min-height:110px;overflow:auto}
.rt-area:focus{outline:3px solid var(--focus);outline-offset:1px}
.rt-area ul,.rt-area ol{padding-left:22px}
.rt-area p{margin:0 0 6px}
/* dialogs */
dialog{border:1px solid var(--line);border-radius:12px;padding:0;background:var(--panel);color:var(--text);box-shadow:var(--shadow);width:min(640px,calc(100vw - 24px));max-height:calc(100vh - 24px)}
dialog.wide{width:min(900px,calc(100vw - 24px))}
dialog::backdrop{background:rgba(10,12,16,.55)}
.dlg{display:flex;flex-direction:column;max-height:calc(100vh - 26px)}
.dlg-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 16px;border-bottom:1px solid var(--line)}
.dlg-head h2{margin:0}
.dlg-body{padding:12px 16px;overflow:auto}
.dlg-foot{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;padding:12px 16px;border-top:1px solid var(--line)}
.catalog{list-style:none;margin:8px 0 0;padding:0}
.catalog li{display:flex;gap:10px;align-items:center;border:1px solid var(--line);border-radius:8px;padding:10px;margin-bottom:8px}
.catalog .cbody{flex:1;min-width:0}
.catalog .cdesc{color:var(--muted);font-size:13px;margin:2px 0 0}
.drop{border:2px dashed var(--line);border-radius:10px;padding:14px;text-align:center}
.drop.over{border-color:var(--accent);background:var(--accent-soft)}
.media-grid{list-style:none;margin:12px 0 0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}
.media-grid li{border:1px solid var(--line);border-radius:8px;padding:8px;display:flex;flex-direction:column;gap:6px}
.media-grid .thumb{width:100%;height:110px}
.media-grid .alt{font-size:12px;color:var(--muted);overflow-wrap:anywhere}
progress{width:100%;height:10px}
.issues{list-style:none;margin:6px 0 12px;padding:0}
.issues li{display:flex;gap:8px;align-items:flex-start;padding:8px;border-radius:8px;margin-bottom:6px}
.issues.err li{background:var(--bad-soft)}
.issues.warn li{background:var(--warn-soft)}
.issues .msg{flex:1}
.versions{list-style:none;margin:0;padding:0}
.versions li{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid var(--line)}
.table-wrap{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:13px}
th,td{border-bottom:1px solid var(--line);padding:6px;text-align:left;vertical-align:top}
td code{overflow-wrap:anywhere;word-break:break-all}
.ro-banner{margin:8px 12px}
@media (max-width:1100px){.editor{grid-template-columns:260px minmax(0,1fr) 300px}}
@media (max-width:900px){
  .editor{display:flex;flex-direction:column;height:auto;min-height:calc(100vh - 57px)}
  .mtabs{display:flex;position:sticky;top:0;z-index:5;background:var(--panel);border-bottom:1px solid var(--line)}
  .mtabs button{flex:1;border:0;border-radius:0;border-bottom:3px solid transparent;background:transparent;padding:10px 4px}
  .mtabs button[aria-pressed=true]{border-bottom-color:var(--accent);font-weight:700}
  .col{border:0;overflow:visible}
  .editor[data-view=edit] .center,.editor[data-view=edit] .right{display:none}
  .editor[data-view=preview] .left,.editor[data-view=preview] .right{display:none}
  .editor[data-view=inspect] .left,.editor[data-view=inspect] .center{display:none}
  #preview{height:70vh}
  .topbar{padding:8px 12px}
}
@media (max-width:480px){
  body{font-size:15px}
  .screen{padding:0 12px;margin:12px auto}
  .card{padding:12px}
  .tools button{padding:6px 8px}
  .brand{display:none}
}
@media (prefers-reduced-motion:reduce){#preview{transition:none}}
`;
