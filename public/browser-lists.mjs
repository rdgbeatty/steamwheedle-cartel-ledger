const listsKey = 'steamwheedle.browser.itemLists';
const legacyKey = 'steamwheedle.browser.itemList';

function readLists() {
  const data = localStorage.getItem(listsKey);
  if (data === null) {
    const original = localStorage.getItem(legacyKey);
    return original ? new Map([['My list', original]]) : new Map();
  }
  const lists = new Map(JSON.parse(data));
  for (const [name, items] of lists) {
    if (typeof name !== 'string' || !name.trim() || typeof items !== 'string') throw Error('Invalid saved list');
  }
  return lists;
}

export function setupBrowserLists(onSearch) {
  const control = id => document.getElementById('browser-list-' + id);
  const items = document.getElementById('browser-list');
  const picker = control('select'), name = control('name'), status = control('status');
  const drafts = new Map();
  let lists = new Map(), selected = '', draftName = '', action = '';

  function showActions() {
    const changed = items.value !== lists.get(selected);
    const naming = !selected || Boolean(action);
    control('actions').hidden = naming;
    control('form').hidden = !naming;
    control('cancel').hidden = !selected;
    control('save').textContent = action === 'rename' ? 'Rename' : 'Save list locally';
    control('save').disabled = control('update').disabled = !items.value.trim();
    control('update').hidden = control('restore').hidden = !changed;
    control('rename').hidden = control('forget').hidden = changed;
    items.readOnly = action === 'rename';
    status.textContent = '';
  }

  function selectList(key) {
    selected = key;
    action = '';
    const labels = [...lists.keys()];
    if (!key) labels.unshift('');
    picker.replaceChildren(...labels.map(label => {
      const option = document.createElement('option');
      option.value = label;
      option.textContent = label || 'Choose a saved list…';
      option.disabled = !label;
      return option;
    }));
    picker.value = key;
    control('picker').hidden = !lists.size;
    control('new').hidden = !key;
    control('new').textContent = drafts.has('') || draftName ? 'Resume draft' : 'New list';
    name.value = key || draftName;
    items.value = drafts.get(key) ?? lists.get(key) ?? '';
    showActions();
  }

  function saveList(key) {
    const replacing = action === 'copy' ? '' : selected;
    try {
      // Keep unrelated lists saved in other tabs and reject conflicting edits.
      const latest = readLists();
      if (replacing && latest.get(replacing) !== lists.get(replacing)) {
        status.textContent = 'This list changed in another tab. Reload or save under a new name.';
        return;
      }
      latest.delete(replacing);
      if (key && [...latest.keys()].some(label => label.toLowerCase() === key.toLowerCase())) {
        status.textContent = 'That name is already in use. Choose a different list name.';
        name.focus();
        return;
      }
      if (key) latest.set(key, items.value);
      // Retire the original single list only after its replacement is stored.
      if (latest.size) localStorage.setItem(listsKey, JSON.stringify([...latest]));
      localStorage.removeItem(legacyKey);
      if (!latest.size) localStorage.removeItem(listsKey);
      lists = latest;
    } catch {
      status.textContent = key ? 'Couldn’t save in this browser.' : 'Couldn’t remove the saved list.';
      return;
    }
    drafts.delete(selected);
    if (!selected) draftName = '';
    if (!key && !drafts.has('') && !draftName) drafts.set('', items.value);
    selectList(key);
    status.textContent = key ? 'Saved in this browser.' : 'Saved list deleted.';
    (key ? picker : items).focus();
    if (!key) onSearch();
  }

  function switchList(key) {
    if (!selected) draftName = name.value;
    if (items.value !== (lists.get(selected) ?? '')) drafts.set(selected, items.value);
    else drafts.delete(selected);
    selectList(key);
    onSearch();
  }

  picker.addEventListener('change', () => switchList(picker.value));
  control('new').addEventListener('click', () => { switchList(''); items.focus(); });
  items.addEventListener('input', () => { showActions(); onSearch(); });
  control('restore').addEventListener('click', () => {
    drafts.delete(selected);
    selectList(selected);
    items.focus();
    onSearch();
  });
  for (const mode of ['rename', 'copy']) control(mode).addEventListener('click', () => {
    action = mode;
    name.value = mode === 'rename' ? selected : '';
    showActions();
    name.focus();
  });
  control('cancel').addEventListener('click', () => { action = ''; showActions(); items.focus(); });
  control('form').addEventListener('submit', event => {
    event.preventDefault();
    if (!name.value.trim()) {
      status.textContent = 'Enter a list name.';
      name.focus();
      return;
    }
    saveList(name.value.trim());
  });
  control('update').addEventListener('click', () => saveList(selected));
  control('forget').addEventListener('click', () => {
    if (confirm(`Delete “${selected}” from this browser?`)) saveList('');
  });

  try { lists = readLists(); } catch { /* Searching still works without storage. */ }
  selectList([...lists.keys()].at(-1) ?? '');
}
