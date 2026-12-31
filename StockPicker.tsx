import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";

export type Stock = { symbol: string; name: string; series: string };
const fold = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, "");

export default function StockPicker({
  stocks,
  value,
  onSelect,
  onPending,
  members,
}: {
  stocks: Stock[];
  value: string;
  onSelect: (value: string) => void;
  onPending: (pending: boolean) => void;
  members?: string[];
}) {
  const [query, setQuery] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const selected = stocks.find((s) => s.symbol === value);
  const index = useMemo(
    () =>
      stocks.map((stock) => ({
        stock,
        ticker: fold(stock.symbol),
        company: fold(stock.name),
      })),
    [stocks],
  );
  const text = query?.trim().toUpperCase() ?? "";
  const matches = useMemo(() => {
    if (!text) return stocks;
    const key = fold(text);
    if (!key) return [];
    const terms = text.split(/\s+/).map(fold).filter(Boolean);
    const ranked: Stock[][] = Array.from({ length: 6 }, () => []);
    for (const { stock, ticker, company } of index) {
      const rank =
        stock.symbol === text || ticker === key
          ? 0
          : ticker.startsWith(key)
            ? 1
            : company.startsWith(key)
              ? 2
              : ticker.includes(key)
                ? 3
                : company.includes(key)
                  ? 4
                  : terms.every(
                        (t) => company.includes(t) || ticker.includes(t),
                      )
                    ? 5
                    : -1;
      if (rank >= 0) ranked[rank].push(stock);
    }
    return ranked.flat();
  }, [index, stocks, text]);
  const first = matches[0];
  const unambiguous =
    first &&
    (matches.length === 1 ||
      fold(first.symbol) === fold(text) ||
      fold(first.name) === fold(text));
  const invalid = !!text && !open && !unambiguous;

  // Preview buttons run outside native form submission. An unresolved search
  // must never preview a previous symbol, even after the menu loses focus.
  useEffect(() => {
    onPending(!!text && !unambiguous);
    return () => onPending(false);
  }, [text, unambiguous, onPending]);

  useEffect(() => {
    input.current?.setCustomValidity(
      invalid ? "Choose a matching stock from the list." : "",
    );
  }, [invalid]);
  useEffect(() => {
    const menu = list.current;
    if (!menu) return;
    const row = menu.children[active] as HTMLElement | undefined;
    if (!row) return;
    if (active === 0) menu.scrollTop = 0;
    else if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
    else if (
      row.offsetTop + row.offsetHeight >
      menu.scrollTop + menu.clientHeight
    )
      menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight;
  }, [active, open, matches]);

  function show() {
    if (!open) {
      setQuery(query ?? "");
      setActive(0);
      setOpen(true);
    }
  }
  function close(stock?: Stock) {
    if (stock && stock.symbol !== value && !members?.includes(stock.symbol))
      onSelect(stock.symbol);
    setQuery(null);
    setActive(0);
    setOpen(false);
  }
  function blur() {
    if (!open) return;
    if (!text) close();
    else if (unambiguous) close(first);
    else setOpen(false);
  }
  return (
    <div className="stockPicker">
      <label htmlFor="stock-search">
        {members ? "Add stocks" : "NSE stock"}{" "}
        <span>· Nifty Total Market ({stocks.length})</span>
      </label>
      <div className="stockField">
        <Search aria-hidden="true" />
        <input
          id="stock-search"
          ref={input}
          type="text"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          aria-autocomplete="list"
          aria-controls="stock-list"
          aria-expanded={open}
          aria-invalid={invalid}
          aria-activedescendant={
            open && matches[active] ? "stock-" + active : undefined
          }
          aria-describedby="stock-caption"
          placeholder="Search symbol or company"
          value={query ?? value}
          onFocus={show}
          onClick={show}
          onBlur={blur}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
            setOpen(true);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.preventDefault();
              close();
              input.current?.select();
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (!open) show();
              else
                setActive((i) =>
                  Math.max(
                    0,
                    Math.min(
                      matches.length - 1,
                      i + (e.key === "ArrowDown" ? 1 : -1),
                    ),
                  ),
                );
            } else if (open && e.key === "Enter") {
              e.preventDefault();
              if (matches[active]) close(matches[active]);
            } else if (open && e.key === "Tab" && text && matches[active]) {
              close(matches[active]);
            }
          }}
        />
        <ChevronDown aria-hidden="true" />
        {open && (
          <div className="stockMenu" onMouseDown={(e) => e.preventDefault()}>
            <div role="status">
              {matches.length === 0
                ? "No stocks found. Try another name or symbol."
                : matches.length +
                  " " +
                  (matches.length === 1 ? "match" : "matches")}
            </div>
            <ul
              id="stock-list"
              ref={list}
              role="listbox"
              aria-label="NSE stocks"
            >
              {matches.map((stock, i) => (
                <li
                  role="option"
                  key={stock.symbol}
                  id={"stock-" + i}
                  className={active === i ? "highlight" : ""}
                  aria-selected={
                    members?.includes(stock.symbol) ?? stock.symbol === value
                  }
                  onClick={() => close(stock)}
                >
                  <div>
                    <b>{stock.symbol}</b>
                    {stock.series !== "EQ" && <em>{stock.series}</em>}
                    <span>{stock.name}</span>
                  </div>
                  {(members?.includes(stock.symbol) ??
                    stock.symbol === value) && <Check aria-hidden="true" />}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <p id="stock-caption" className={invalid ? "red" : ""}>
        {invalid
          ? members
            ? "Select a match or press Esc to cancel."
            : "Select a match or press Esc to keep " + value + "."
          : selected?.name}
      </p>
    </div>
  );
}
