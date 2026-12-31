/**
 * Copyright 2026 Daniela Petruzalek
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

export interface ComboboxOption {
  value: string;
  label: string;
}

export interface ComboboxOptions {
  id: string;
  options: ComboboxOption[];
  value: string;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  onChange?: (value: string) => void;
}

export interface ComboboxHandle {
  readonly element: HTMLElement;
  readonly valueInput: HTMLInputElement;
  readonly textInput: HTMLInputElement;
  getValue: () => string;
  setValue: (value: string) => void;
  setOptions: (options: ComboboxOption[], nextValue?: string) => void;
}

/**
 * Typeable filter combobox with a bounded scrollable menu (`max-height: 180px`).
 * Used for unbounded or >5-option lists per cat-verse-design §2.11.
 */
export function createFilterCombobox(opts: ComboboxOptions): ComboboxHandle {
  let currentOptions = [...opts.options];
  let currentValue = opts.value;
  let open = false;
  let activeIndex = -1;

  const root = document.createElement('div');
  root.className = 'gw-combobox';

  const valueInput = document.createElement('input');
  valueInput.type = 'hidden';
  valueInput.id = opts.id;
  valueInput.value = currentValue;

  const textInput = document.createElement('input');
  textInput.type = 'text';
  textInput.className = 'gw-combobox-input';
  textInput.setAttribute('role', 'combobox');
  textInput.setAttribute('aria-autocomplete', 'list');
  textInput.setAttribute('aria-expanded', 'false');
  textInput.autocomplete = 'off';
  if (opts.placeholder) textInput.placeholder = opts.placeholder;
  if (opts.ariaLabel) textInput.setAttribute('aria-label', opts.ariaLabel);
  if (opts.disabled) textInput.disabled = true;

  const menu = document.createElement('div');
  menu.className = 'gw-combobox-menu';
  menu.setAttribute('role', 'listbox');
  menu.hidden = true;

  root.appendChild(valueInput);
  root.appendChild(textInput);
  root.appendChild(menu);

  const labelFor = (val: string): string => {
    const found = currentOptions.find((o) => o.value === val);
    return found ? found.label : val;
  };

  textInput.value = labelFor(currentValue);

  const getFiltered = (query: string): ComboboxOption[] => {
    const q = query.trim().toLowerCase();
    if (!q) return currentOptions;
    return currentOptions.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q));
  };

  const closeMenu = (restoreLabel = true): void => {
    open = false;
    activeIndex = -1;
    menu.hidden = true;
    textInput.setAttribute('aria-expanded', 'false');
    if (restoreLabel) {
      textInput.value = labelFor(currentValue);
    }
  };

  const selectOption = (opt: ComboboxOption): void => {
    const changed = currentValue !== opt.value;
    currentValue = opt.value;
    valueInput.value = opt.value;
    textInput.value = opt.label;
    closeMenu(false);
    if (changed) {
      valueInput.dispatchEvent(new Event('change', { bubbles: true }));
      opts.onChange?.(opt.value);
    }
  };

  const renderMenu = (query: string): void => {
    const items = getFiltered(query);
    menu.innerHTML = '';
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'gw-combobox-empty';
      empty.textContent = 'No matching options';
      menu.appendChild(empty);
      return;
    }
    if (activeIndex >= items.length) activeIndex = items.length - 1;
    items.forEach((opt, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gw-combobox-option';
      btn.setAttribute('role', 'option');
      const selected = opt.value === currentValue;
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
      if (selected) btn.classList.add('selected');
      if (idx === activeIndex) btn.classList.add('highlighted');
      btn.textContent = opt.label;
      btn.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        selectOption(opt);
      });
      menu.appendChild(btn);
    });
  };

  const openMenu = (showAll = false): void => {
    if (textInput.disabled) return;
    open = true;
    menu.hidden = false;
    textInput.setAttribute('aria-expanded', 'true');
    activeIndex = -1;
    renderMenu(showAll ? '' : textInput.value);
  };

  textInput.addEventListener('focus', () => {
    textInput.select();
    openMenu(true);
  });

  textInput.addEventListener('click', () => {
    if (!open) openMenu(true);
  });

  textInput.addEventListener('input', () => {
    if (!open) open = true;
    menu.hidden = false;
    textInput.setAttribute('aria-expanded', 'true');
    activeIndex = 0;
    renderMenu(textInput.value);
  });

  textInput.addEventListener('keydown', (ev) => {
    const items = getFiltered(textInput.value === labelFor(currentValue) && activeIndex < 0 ? '' : textInput.value);
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      if (!open) {
        openMenu(true);
        activeIndex = 0;
      } else {
        activeIndex = Math.min(items.length - 1, activeIndex + 1);
      }
      renderMenu(textInput.value === labelFor(currentValue) && activeIndex === 0 ? '' : textInput.value);
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (open) {
        activeIndex = Math.max(0, activeIndex - 1);
        renderMenu(textInput.value);
      }
    } else if (ev.key === 'Enter' && open) {
      ev.preventDefault();
      const target = items[activeIndex >= 0 ? activeIndex : 0];
      if (target) selectOption(target);
      else closeMenu(true);
    } else if (ev.key === 'Escape' && open) {
      ev.preventDefault();
      ev.stopPropagation();
      closeMenu(true);
    }
  });

  textInput.addEventListener('blur', () => {
    closeMenu(true);
  });

  return {
    element: root,
    valueInput,
    textInput,
    getValue: () => currentValue,
    setValue: (val: string) => {
      currentValue = val;
      valueInput.value = val;
      textInput.value = labelFor(val);
    },
    setOptions: (nextOptions: ComboboxOption[], nextValue?: string) => {
      currentOptions = [...nextOptions];
      if (nextValue !== undefined) {
        currentValue = nextValue;
        valueInput.value = nextValue;
      }
      textInput.value = labelFor(currentValue);
      if (open) renderMenu('');
    },
  };
}
