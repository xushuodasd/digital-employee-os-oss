import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import './supplier-model-picker.css';

type Props = {
  ids: string[];
  isConfigured: (id: string) => boolean;
  onSelect: (id: string) => void;
  disabled?: boolean;
};

export function SupplierModelPicker({ ids, isConfigured, onSelect, disabled }: Props) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(true);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const search = query.trim().toLowerCase();
  const visible = ids.filter((id) => id.toLowerCase().includes(search));
  const active = open && activeIndex >= 0 && activeIndex < visible.length ? activeIndex : -1;

  useEffect(() => {
    const section = input.current?.closest('.portal-model-onboard');
    if (section && document.activeElement === section.querySelector('h3')) input.current?.focus();
  }, []);
  useEffect(() => {
    if (active >= 0) list.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  function pick(id: string) {
    if (!disabled) onSelect(id);
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (disabled || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      setActiveIndex(-1);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      if (visible.length) {
        const last = visible.length - 1;
        setActiveIndex(
          event.key === 'ArrowDown' ? Math.min(active + 1, last) : active <= 0 ? last : active - 1,
        );
      }
    } else if (event.key === 'Enter' && open && (active >= 0 || visible.length === 1)) {
      event.preventDefault();
      pick(visible[Math.max(active, 0)]!);
    }
  }

  return (
    <div
      className="supplier-model-picker"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
          setActiveIndex(-1);
        }
      }}
    >
      <div className="supplier-model-picker-header">
        <label htmlFor={listId + '-input'} className="supplier-model-picker-label">
          搜索模型
        </label>
        <small aria-live="polite">
          {search ? `匹配 ${visible.length} / ${ids.length} 个` : `已获取 ${ids.length} 个模型`}
        </small>
      </div>
      <div className="supplier-model-picker-control" data-expanded={open}>
        <Search aria-hidden="true" size={16} />
        <input
          id={listId + '-input'}
          ref={input}
          role="combobox"
          type="text"
          autoComplete="off"
          spellCheck={false}
          placeholder="输入模型名称或 ID 筛选"
          disabled={disabled}
          value={query}
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={active >= 0 ? listId + '-' + active : undefined}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onKeyDown={onKeyDown}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
            setActiveIndex(-1);
          }}
        />
        <button
          type="button"
          disabled={disabled}
          tabIndex={-1}
          aria-label={open ? '收起模型列表' : '展开模型列表'}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            input.current?.focus();
            setOpen(!open);
            setActiveIndex(-1);
          }}
        >
          <ChevronDown size={15} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <div className="supplier-model-picker-menu">
          <ul id={listId} ref={list} role="listbox" aria-label="供应商模型列表">
            {visible.map((id, index) => (
              <li
                key={id}
                id={listId + '-' + index}
                role="option"
                aria-selected={index === active}
                aria-disabled={disabled || undefined}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(id)}
              >
                <span>{id}</span>
                {isConfigured(id) && <small>已配置</small>}
                <ChevronRight size={14} aria-hidden="true" />
              </li>
            ))}
          </ul>
          {!visible.length && <p role="status">没有匹配的模型，请尝试其他关键词。</p>}
        </div>
      )}
    </div>
  );
}
