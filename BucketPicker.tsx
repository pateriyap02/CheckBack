import { useState } from "react";
import { Check, Plus, Save, Trash2, X } from "lucide-react";
import type { BucketSettings, StockBucket } from "./backtest-config";
import StockPicker, { type Stock } from "./StockPicker";
import { money } from "./performance";

type Saved = StockBucket & { id: string };

export function BucketPicker({
  stocks,
  library,
  sessionOnly,
  bucket,
  selectedId,
  update,
  save,
  remove,
  busy,
  pending,
  onPending,
}: {
  stocks: Stock[];
  library: Saved[];
  sessionOnly: boolean;
  bucket: BucketSettings;
  selectedId: string;
  update: (bucket: BucketSettings, id?: string) => void;
  save: () => void;
  remove: () => void;
  busy: boolean;
  pending: boolean;
  onPending: (v: boolean) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const { name, symbols, allocation } = bucket;
  const saved = library.find((item) => item.id === selectedId);
  const transfer = !sessionOnly && selectedId.startsWith("browser-");
  const unchanged =
    !transfer &&
    saved &&
    name.trim() === saved.name &&
    symbols.join() === saved.symbols.join();
  function select(id: string) {
    const item = library.find((v) => v.id === id);
    update(
      {
        name: item?.name ?? "",
        symbols: item?.symbols.slice() ?? [],
        allocation,
      },
      id,
    );
    setConfirm(false);
  }
  return (
    <div className="bucketPicker">
      {!!library.length && (
        <>
          <label htmlFor="bucket-saved">Saved buckets</label>
          <div className="row">
            <select
              id="bucket-saved"
              value={selectedId}
              onChange={(e) => select(e.target.value)}
            >
              <option value="">New bucket</option>
              {library.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.symbols.length})
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label="New bucket"
              title="New bucket"
              onClick={() => select("")}
            >
              <Plus />
            </button>
          </div>
        </>
      )}
      <label>
        Bucket name
        <input
          maxLength={60}
          placeholder="My bucket"
          value={name}
          onChange={(e) => update({ ...bucket, name: e.target.value })}
        />
      </label>
      <StockPicker
        key={selectedId}
        stocks={stocks}
        value=""
        members={symbols}
        onPending={onPending}
        onSelect={(symbol) =>
          update({ ...bucket, symbols: [...symbols, symbol] })
        }
      />
      <div className="row pickedCount">
        <b aria-live="polite">
          {symbols.length} {symbols.length === 1 ? "stock" : "stocks"} selected
        </b>
        {symbols.length > 0 && (
          <button
            type="button"
            onClick={() => update({ ...bucket, symbols: [] })}
          >
            Clear all
          </button>
        )}
      </div>
      {symbols.length ? (
        <div className="stockChips" role="group" aria-label="Bucket stocks">
          {symbols.map((symbol) => (
            <button
              type="button"
              key={symbol}
              aria-label={"Remove " + symbol}
              onClick={() =>
                update({
                  ...bucket,
                  symbols: symbols.filter((s) => s !== symbol),
                })
              }
            >
              {symbol}
              <X />
            </button>
          ))}
        </div>
      ) : (
        <p>Choose at least one stock to run this bucket.</p>
      )}
      <div className="row bucketActions">
        <button
          type="button"
          disabled={busy || pending || !symbols.length || !!unchanged}
          onClick={save}
        >
          {unchanged ? <Check /> : <Save />}
          {unchanged
            ? "Bucket saved"
            : transfer
              ? "Save to CheckBack"
              : saved
                ? "Update bucket"
                : "Save bucket"}
        </button>
        {saved && (
          <button
            type="button"
            aria-label="Delete bucket"
            title="Delete bucket"
            onClick={() => setConfirm(!confirm)}
          >
            <Trash2 />
          </button>
        )}
      </div>
      {sessionOnly && (
        <p className="feehelp">
          Buckets and runs save in this browser until CheckBack restarts.
        </p>
      )}
      {transfer && (
        <p className="feehelp">
          This list is saved in this browser. Save it to CheckBack to use it in
          other browsers on this Mac.
        </p>
      )}
      {confirm && saved && (
        <div className="bucketConfirm">
          <p>
            Remove “{saved.name}” from saved buckets? Past results will stay
            available.
          </p>
          <div className="row">
            <button type="button" onClick={() => setConfirm(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="red"
              disabled={busy}
              onClick={() => {
                setConfirm(false);
                remove();
              }}
            >
              Delete
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function Allocation({
  bucket,
  capital,
  update,
}: {
  bucket: BucketSettings;
  capital: number | "";
  update: (bucket: BucketSettings) => void;
}) {
  const split = bucket.allocation === "split";
  const n = bucket.symbols.length;
  const amount = Number(capital);
  const each = split ? Math.floor(amount / n) : amount;
  const total = split ? amount : n * amount;
  return (
    <div className="frameControl allocation">
      Capital allocation
      <div className="switch" role="group" aria-label="Capital allocation">
        {(["per_stock", "split"] as const).map((mode) => (
          <button
            type="button"
            key={mode}
            className={bucket.allocation === mode ? "on" : ""}
            aria-pressed={bucket.allocation === mode}
            onClick={() => update({ ...bucket, allocation: mode })}
          >
            {mode === "split" ? "Split equally" : "Per stock"}
          </button>
        ))}
      </div>
      {n > 0 && amount > 0 && (
        <p>
          {money(each)} × {n} stocks · {money(total)} total
          {split && total % n > 0
            ? " · " + money(total % n) + " unallocated"
            : ""}
          . Each stock trades independently.
        </p>
      )}
    </div>
  );
}
