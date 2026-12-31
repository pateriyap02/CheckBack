import { useMemo, useState } from "react";
import { pineFields, applyFields, type PineField } from "./pine-fields";
export default function ScriptSettings({
  source,
  onChange,
  pythonFields,
}: {
  source: string;
  onChange: (s: string) => void;
  pythonFields?: PineField[];
}) {
  const [base] = useState(source);
  const fields = useMemo(
    () => pythonFields ?? pineFields(base),
    [base, pythonFields],
  );
  const language = pythonFields ? "Python" : "Pine Script";
  const [values, setValues] = useState<Record<number, string>>({});
  return (
    <div className="pineSettings">
      {fields.length === 0 ? (
        <p>
          No editable parameters detected. Open {language} to edit the source
          directly.
        </p>
      ) : (
        <>
          <p>
            Changes update the {language} source. Backtest settings stay
            separate.
          </p>
          {["Inputs", "Indicators", "Conditions", "Orders"].map((group) => {
            const list = fields.filter((f) => f.group === group);
            if (!list.length) return null;
            return (
              <fieldset key={group}>
                <legend>{group}</legend>
                <div className="pair">
                  {list.map((f) => {
                    const update = (v: string) => {
                      const next = { ...values, [f.start]: v };
                      setValues(next);
                      onChange(applyFields(base, fields, next));
                    };
                    const value = values[f.start] ?? f.text;
                    return (
                      <label key={f.start}>
                        {f.label}
                        {f.options ? (
                          <select
                            value={value}
                            onChange={(e) => update(e.target.value)}
                          >
                            {Object.entries(f.options).map(([key, label]) => (
                              <option value={key} key={key}>
                                {label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="number"
                            step={f.step ?? "any"}
                            min={f.min}
                            max={f.max}
                            required
                            value={value}
                            onChange={(e) => update(e.target.value)}
                          />
                        )}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            );
          })}
          <button
            type="button"
            disabled={source === base}
            onClick={() => {
              setValues({});
              onChange(base);
            }}
          >
            Reset these edits
          </button>
        </>
      )}
    </div>
  );
}
