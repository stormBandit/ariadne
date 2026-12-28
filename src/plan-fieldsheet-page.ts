// The exported field sheet: one HTML file that works with no signal. It makes
// no requests of any kind, and all plan text is escaped into the markup (none of
// it goes into the script). Only what is needed while filming is on it: hook
// beats and sections. Packaging, keywords and pre-publish stay at the desk.

export const EXPORT_VERSION = 1;

export interface SheetPlan {
  id: string;
  working_title: string;
  location: string | null;
  doc: any;
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

const note = (label: string, value: unknown) =>
  value ? `<p class="note"><b>${label}:</b> ${esc(value)}</p>` : '';

const tag = (text: string, kind = '') => ` <span class="tag ${kind}">${text}</span>`;

// One checkbox. `body` is already escaped markup.
const box = (item: any, body: string) => `<li><label>
<input type="checkbox" data-id="${esc(item.id)}"${item.checked ? ' checked' : ''}>
<span>${body}</span></label></li>`;

const text = (value: unknown) => (value ? esc(value) : '<i>(no text)</i>');

function list(heading: string, items: string[]) {
  return items.length ? `<h3>${heading}</h3><ul>${items.join('')}</ul>` : '';
}

const ROLES: Record<string, string> = { thumbnail_frame: 'thumbnail frame', payoff_reaction: 'payoff reaction' };

function shot(item: any) {
  const tags = (item.must_get ? tag('must get', 'must') : '') + (ROLES[item.role] ? tag(ROLES[item.role]) : '');
  return box(item, text(item.text) + tags);
}

function hook(beats: any[]) {
  const items = beats.map((beat) =>
    box(beat, `<b>${text(beat.label)}</b>${note('Say', beat.script)}${note('Shot', beat.shot_note)}`)
  );
  return items.length ? `<section><h2>Hook</h2><ul>${items.join('')}</ul></section>` : '';
}

function section(data: any) {
  const shots: any[] = data.shots ?? [];
  const target = data.target_sec
    ? tag(`${Math.floor(data.target_sec / 60)}:${String(data.target_sec % 60).padStart(2, '0')}`)
    : '';
  return `<section><h2>${data.name ? esc(data.name) : 'Untitled section'}${target}</h2>
${list('Say', (data.talking_points ?? []).map((tp: any) => box(tp, text(tp.text))))}
${list('Vlog shots', shots.filter((s) => s.kind !== 'broll').map(shot))}
${list('B-roll', shots.filter((s) => s.kind === 'broll').map(shot))}
${note('Transition', data.transition_note)}</section>`;
}

const STYLE = `
*{box-sizing:border-box}
body{margin:0 auto;max-width:640px;padding:16px;font:17px/1.4 -apple-system,Roboto,sans-serif;background:#fff;color:#111}
h1{font-size:22px;margin:0 0 4px}h2{font-size:19px;margin:24px 0 8px;border-bottom:2px solid #111}
h3{font-size:13px;margin:12px 0 4px;text-transform:uppercase;color:#555}
h1,h2,span,p{overflow-wrap:anywhere}
ul{list-style:none;margin:0;padding:0}li{border-bottom:1px solid #ddd}
label{display:flex;gap:12px;align-items:flex-start;padding:12px 0;min-height:48px}
input[type=checkbox]{width:24px;height:24px;flex:none;margin:0}
label>span{flex:1;min-width:0}input:checked+span{color:#666}
.note{margin:4px 0 0;font-size:15px;white-space:pre-wrap}.meta{margin:0;font-size:13px;color:#555}
.tag{display:inline-block;font-size:12px;font-weight:400;border:1px solid #888;border-radius:999px;padding:0 8px}
.tag.must{border-color:#b91c1c;color:#b91c1c;font-weight:700}
.warn{border:2px solid #b91c1c;border-radius:8px;padding:10px;font-size:15px}
#actions{margin-top:28px;border-top:2px solid #111;padding-top:12px}
button{font:inherit;width:100%;min-height:48px;margin:0 0 10px;border:1px solid #111;border-radius:8px;background:#111;color:#fff}
textarea{width:100%;min-height:96px;font:16px monospace}
[hidden]{display:none!important}
@media print{body{max-width:none;padding:0;font-size:12pt}#actions,.warn,.screen{display:none!important}
label{padding:5px 0;min-height:0}li,h2,h3{break-inside:avoid}h2,h3{break-after:avoid}input:checked+span{color:#111}}
`;

// Ticks are kept in localStorage where the phone allows it. That is not reliable
// for a local file, so the progress file and the code below it are the real way
// out. Plain ES5 so old phone browsers run it.
const SCRIPT = `
(function () {
  var data = document.body.dataset;
  var boxes = Array.prototype.slice.call(document.querySelectorAll('input[data-id]'));
  var key = 'ariadne-field:' + data.planId + ':' + data.sheet;
  var byId = function (id) { return document.getElementById(id); };
  var say = function (message) { byId('result').textContent = message; };

  byId('no-script').hidden = true;
  byId('actions').hidden = false;

  var kept = false;
  try {
    var saved = JSON.parse(localStorage.getItem(key));
    if (saved) boxes.forEach(function (b) { b.checked = saved.indexOf(b.dataset.id) !== -1; });
    localStorage.setItem(key + ':test', '1');
    localStorage.removeItem(key + ':test');
    kept = true;
    byId('storage').textContent = saved
      ? 'Ticks saved earlier on this phone were restored.'
      : 'This browser accepts saved ticks. Still save your progress before closing.';
  } catch (e) {
    byId('storage').textContent = 'This phone is NOT keeping ticks. Save your progress before closing this page.';
  }

  function ticked() {
    return boxes.filter(function (b) { return b.checked; }).map(function (b) { return b.dataset.id; });
  }
  function progress() {
    return JSON.stringify({
      plan_id: data.planId,
      export_version: Number(data.version),
      exported_at: new Date().toISOString(),
      checked: ticked()
    });
  }
  function count() {
    byId('count').textContent = ticked().length + ' of ' + boxes.length + ' ticked';
  }
  function changed() {
    count();
    byId('code').hidden = true;
    say('');
    if (!kept) return;
    try { localStorage.setItem(key, JSON.stringify(ticked())); } catch (e) { kept = false; }
  }
  document.addEventListener('change', changed);
  count();

  var fileName = 'progress-' + data.sheet.slice(0, 10) + '.json';

  byId('download').addEventListener('click', function () {
    var link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([progress()], { type: 'application/json' }));
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    say('Asked the phone to download ' + fileName + '. Check that it is really there.');
  });

  function shareFile() {
    return new File([progress()], fileName, { type: 'text/plain' });
  }
  try {
    if (navigator.canShare && navigator.canShare({ files: [shareFile()] })) byId('share').hidden = false;
  } catch (e) {}
  byId('share').addEventListener('click', function () {
    navigator.share({ files: [shareFile()] }).then(
      function () { say('Shared.'); },
      function () { say('Not shared. Try another button.'); }
    );
  });

  byId('copy').addEventListener('click', function () {
    var code = byId('code');
    code.value = progress();
    code.hidden = false;
    code.focus();
    code.setSelectionRange(0, code.value.length);
    var byHand = 'Could not copy. Press and hold the text below, then Select All and Copy.';
    function fallback() {
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      say(ok ? 'Copied. Paste it somewhere safe.' : byHand);
    }
    if (!navigator.clipboard) return fallback();
    navigator.clipboard.writeText(code.value).then(function () { say('Copied. Paste it somewhere safe.'); }, fallback);
  });

  byId('print').addEventListener('click', function () { window.print(); });
})();
`;

export function fieldSheetHtml(plan: SheetPlan, now: string) {
  const doc = plan.doc;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="format-detection" content="telephone=no">
<title>Field sheet: ${esc(plan.working_title)}</title>
<style>${STYLE}</style>
</head>
<body data-plan-id="${esc(plan.id)}" data-version="${EXPORT_VERSION}" data-sheet="${esc(now)}">
<h1>${esc(plan.working_title)}</h1>
<p class="meta">${plan.location ? `${esc(plan.location)} · ` : ''}Exported ${esc(now.slice(0, 16).replace('T', ' '))} UTC
<span class="screen">· <span id="count"></span></span></p>
<p class="warn" id="no-script">Scripts are not running, so ticks will not be saved. Open this file in a web browser,
or print it and tick on paper.</p>
${hook(doc.hook_beats ?? [])}
${(doc.sections ?? []).map(section).join('\n')}
<div id="actions" hidden>
<p id="storage" class="meta"></p>
<button type="button" id="share" hidden>Share my progress</button>
<button type="button" id="download">Download my progress</button>
<button type="button" id="copy">Copy progress code</button>
<textarea id="code" readonly hidden aria-label="Progress code"></textarea>
<p id="result" role="status"></p>
<button type="button" id="print">Print</button>
</div>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
