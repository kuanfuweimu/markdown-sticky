// One non-blocking dialog for confirmations, text entry and destination choices.
export function decide(title, { message, accept = 'Continue', input, options, multiline = false, limit = 80, empty = false, notice = false } = {}) {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'decision';
    dialog.setAttribute('aria-label', title);
    const form = document.createElement('form');
    const add = (type, text) => {
      const item = document.createElement(type);
      if (text != null) item.textContent = text;
      form.append(item);
      return item;
    };
    add('h2', title);
    if (message) add('p', message);
    let field;
    if (options) {
      field = add('select');
      for (const [value, label] of options) field.add(new Option(label, value));
      if (input !== undefined) field.value = input;
    } else if (input !== undefined) {
      field = add(multiline ? 'textarea' : 'input');
      field.value = input;
      field.maxLength = limit;
      field.required = !empty;
    }
    if (field) field.setAttribute('aria-label', title);
    const actions = add('div');
    const cancel = add('button', 'Cancel'), ok = add('button', accept);
    cancel.type = 'button';
    cancel.hidden = notice;
    ok.type = 'submit';
    ok.className = 'primary';
    actions.append(cancel, ok);
    const finish = value => { dialog.close?.(); dialog.remove(); resolve(value); };
    cancel.onclick = () => finish(null);
    dialog.oncancel = e => { e.preventDefault(); finish(null); };
    form.onsubmit = e => {
      e.preventDefault();
      const value = !field ? true : multiline ? field.value : field.value.trim();
      if (empty || value || options) finish(value);
    };
    dialog.append(form);
    document.body.append(dialog);
    if (!dialog.showModal) {
      if (!field) return finish(window.confirm([title, message].filter(Boolean).join('\n')) || null);
      dialog.open = true;
    } else dialog.showModal();
    (field || (notice ? ok : cancel)).focus();
  });
}
export const inform = message => decide(message, { accept: 'OK', notice: true });

export async function deletionError(api, id, err) {
  if (!api.focusOtherEditor || !/other editor/i.test(err.message)) return inform(err.message);
  const open = await decide('Note open in another window', {
    message: 'Close the other editor after saving, then try deleting again.', accept: 'Show window',
  });
  if (open && !await api.focusOtherEditor(id)) await inform('The other editor has closed. You can try again.');
}
