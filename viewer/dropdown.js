// Reusable custom dropdown, reusing the .tab-select-* markup/CSS language
// introduced by the config-panel tab selector. The tab selector itself keeps
// its own code; this component generates the same DOM so every dropdown in the
// tool looks and behaves identically. No third-party library.
(function () {
  // All live instances, so opening one closes the others and outside-click /
  // Escape close everything.
  const instances = new Set();
  let globalBound = false;

  function closeAll(except) {
    for (const inst of instances) {
      if (inst !== except) inst.close();
    }
  }

  function bindGlobal() {
    if (globalBound) return;
    globalBound = true;
    document.addEventListener('click', () => closeAll(null));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeAll(null);
    });
  }

  function resolveLabel(label, lang) {
    if (typeof label === 'function') return label();
    if (label && typeof label === 'object') {
      return label[lang] || label.zh || String(label.value ?? '');
    }
    return String(label ?? '');
  }

  function getLang() {
    return (window.i18n && window.i18n.getLang && window.i18n.getLang()) || 'zh';
  }

  // options: [{ value, label }]  (label: string | {zh,en} | () => string)
  // value: current selected value (may be absent from options -> shown as-is)
  // onChange(v): fired only when the value actually changes to a real option
  // size: 'pill' (default, like the config tab) | 'row' (compact, matches inputs)
  function createDropdown(opts) {
    const o = opts || {};
    let options = (o.options || []).slice();
    let value = o.value != null ? String(o.value) : '';
    const onChange = typeof o.onChange === 'function' ? o.onChange : null;
    const size = o.size === 'row' ? 'row' : 'pill';

    const root = document.createElement('div');
    root.className = 'tab-select' + (size === 'row' ? ' dd--row' : '') +
      (o.className ? ' ' + o.className : '');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'tab-select-trigger';
    const labelEl = document.createElement('span');
    labelEl.className = 'tab-select-label';
    const caretEl = document.createElement('span');
    caretEl.className = 'tab-select-caret';
    trigger.appendChild(labelEl);
    trigger.appendChild(caretEl);

    const menu = document.createElement('div');
    menu.className = 'tab-select-menu hidden';

    root.appendChild(trigger);
    root.appendChild(menu);

    // The effective option list includes a synthetic entry when the current
    // value is not among the choices (mirrors the old native <select> that
    // appended `${value} (?)` / '-'). Rebuilt on setOptions.
    let entries = [];

    function buildEntries() {
      const lang = getLang();
      entries = options.map((opt) => ({
        value: String(opt.value),
        text: resolveLabel(opt.label, lang),
      }));
      const known = entries.some((e) => e.value === value);
      if (!known) {
        entries.unshift({ value, text: value ? `${value} (?)` : '-', synthetic: true });
      }
    }

    function renderMenu() {
      menu.innerHTML = '';
      for (const e of entries) {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.val = e.value;
        b.textContent = e.text;
        if (e.value === value) b.className = 'active';
        menu.appendChild(b);
      }
    }

    function renderLabel() {
      const e = entries.find((x) => x.value === value);
      labelEl.textContent = e ? e.text : (value ? `${value} (?)` : '-');
    }

    function refresh() {
      buildEntries();
      renderMenu();
      renderLabel();
    }

    function open() {
      if (!root.classList.contains('open')) {
        closeAll(inst);
        root.classList.add('open');
        menu.classList.remove('hidden');
      }
    }

    function close() {
      root.classList.remove('open');
      menu.classList.add('hidden');
    }

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      if (root.classList.contains('open')) close();
      else open();
    });

    menu.addEventListener('click', (e) => {
      e.stopPropagation();
      const btn = e.target.closest('button[data-val]');
      if (!btn) return;
      close();
      const v = btn.dataset.val;
      const synthetic = entries.find((x) => x.value === v);
      if (v !== value) {
        value = v;
        refresh();
        if (onChange && !(synthetic && synthetic.synthetic)) onChange(v);
      }
    });

    buildEntries();
    renderMenu();
    renderLabel();
    bindGlobal();

    const inst = {
      el: root,
      get value() { return value; },
      set value(v) {
        const nv = v != null ? String(v) : '';
        if (nv === value) return;
        value = nv;
        refresh();
      },
      setOptions(list) {
        options = (list || []).slice();
        refresh();
      },
      refresh,
      open,
      close,
      destroy() {
        close();
        instances.delete(inst);
      },
    };
    instances.add(inst);
    return inst;
  }

  window.createDropdown = createDropdown;
})();
