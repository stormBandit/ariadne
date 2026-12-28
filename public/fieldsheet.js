// Field sheet export and import, in the plan page header (both the editor and
// the field view). Needs plan.js; classes are prefixed fs-.
(() => {
  const meta = document.querySelector('#plan-header .plan-header-meta');
  if (!meta) return;

  const panel = document.createElement('details');
  panel.className = 'fs-panel';
  panel.innerHTML = `
    <summary>Field sheet (no signal needed)</summary>
    <p class="fs-hint">A single file with the hook and sections as checkboxes, for your phone.</p>
    <button type="button" class="small" id="fs-export">Download field sheet</button>
    <p class="fs-hint">Back from filming? Bring your ticks in. This only ticks boxes, it never unticks or edits.</p>
    <label class="fs-label">Progress file <input type="file" id="fs-file" accept=".json,.txt,application/json,text/plain"></label>
    <label class="fs-label">or paste the progress code <textarea id="fs-code" rows="3"></textarea></label>
    <button type="button" class="small secondary" id="fs-import">Import pasted code</button>
    <p id="fs-result" role="status"></p>`;
  meta.after(panel);

  const file = qs('fs-file');
  const code = qs('fs-code');
  const buttons = [qs('fs-export'), qs('fs-import'), file];

  function say(message, failed = false) {
    const result = qs('fs-result');
    result.textContent = message;
    result.className = failed ? 'error-text' : '';
  }

  // Both directions read the plan on the server, so anything unsaved goes first.
  async function run(task) {
    for (const button of buttons) button.disabled = true;
    say('Working…');
    try {
      if (!(await Planner.flush())) throw new Error('some changes are not saved yet. Fix that first.');
      say(await task());
    } catch (error) {
      say(`That did not work: ${error.message}`, true);
    } finally {
      for (const button of buttons) button.disabled = false;
    }
  }

  async function download() {
    const res = await fetch(Planner.url('/field-sheet'));
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Request failed: ${res.status}`);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await res.blob());
    link.download = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition'))?.[1] ?? 'field-sheet.html';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    return `Downloaded ${link.download}.`;
  }

  // Notes and chat apps like to add words around pasted text and to curl quotes.
  function parse(text) {
    const straight = text.replace(/[“”]/g, '"');
    try {
      return JSON.parse(straight.slice(straight.indexOf('{'), straight.lastIndexOf('}') + 1));
    } catch {
      throw new Error('that is not a progress file or code.');
    }
  }

  async function importProgress(text) {
    const { updated, unknown } = await Planner.request('POST', '/field-sheet/import', parse(text));
    await Planner.reload();
    const items = (n) => `${n} item${n === 1 ? '' : 's'}`;
    const missing = unknown ? ` ${items(unknown)} no longer in the plan, ignored.` : '';
    return `Imported: ${items(updated)} from the sheet ticked.${missing}`;
  }

  qs('fs-export').addEventListener('click', () => run(download));
  qs('fs-import').addEventListener('click', () => {
    if (!code.value.trim()) return say('Paste the progress code first.', true);
    run(async () => {
      const message = await importProgress(code.value);
      code.value = '';
      return message;
    });
  });
  file.addEventListener('change', () => {
    const [chosen] = file.files;
    if (!chosen) return;
    // Cleared so that choosing the same file again imports it again.
    run(async () => importProgress(await chosen.text())).then(() => (file.value = ''));
  });
})();
