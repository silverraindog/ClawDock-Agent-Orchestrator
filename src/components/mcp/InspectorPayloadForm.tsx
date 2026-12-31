import React, { useMemo } from 'react';
import { AlertTriangle } from 'lucide-react';
import { extractSchemaFieldDescriptors } from '../../utils/mcpSchemaHelpers';

interface InspectorPayloadFormProps {
  inputSchema: Record<string, any> | null | undefined;
  parsedArgs: Record<string, unknown> | null;
  onChangeArgs: (nextArgs: Record<string, unknown>) => void;
  onSwitchToJson: () => void;
}

export const InspectorPayloadForm: React.FC<InspectorPayloadFormProps> = ({
  inputSchema,
  parsedArgs,
  onChangeArgs,
  onSwitchToJson,
}) => {
  const fields = useMemo(() => extractSchemaFieldDescriptors(inputSchema), [inputSchema]);

  if (!parsedArgs) {
    return (
      <div className="rounded-xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-950/25 px-3.5 py-3 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3">
        <span className="flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
          Fix JSON syntax before switching to the form editor.
        </span>
        <button
          type="button"
          onClick={onSwitchToJson}
          className="font-semibold underline whitespace-nowrap cursor-pointer"
        >
          Open JSON
        </button>
      </div>
    );
  }

  if (fields.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 text-xs text-slate-600 dark:text-slate-400 flex items-center justify-between gap-3">
        <span>This schema defines no explicit properties. Use the JSON editor to pass custom arguments.</span>
        <button
          type="button"
          onClick={onSwitchToJson}
          className="font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap cursor-pointer"
        >
          Edit JSON
        </button>
      </div>
    );
  }

  const updateField = (name: string, nextValue: unknown, removeIfEmpty = false) => {
    const next: Record<string, unknown> = { ...parsedArgs };
    if (removeIfEmpty && (nextValue === '' || nextValue === undefined)) {
      delete next[name];
    } else {
      next[name] = nextValue;
    }
    onChangeArgs(next);
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      {fields.map((field) => {
        const current = parsedArgs[field.name];
        const fieldId = `inspector-form-field-${field.name}`;

        return (
          <div
            key={field.name}
            className={`space-y-1 ${field.control === 'json' ? 'md:col-span-2' : ''}`}
          >
            <label
              htmlFor={fieldId}
              className="flex items-center justify-between gap-2 text-xs font-medium text-slate-800 dark:text-slate-200"
            >
              <span className="font-mono">
                {field.name}
                {field.required && <span className="text-rose-600 dark:text-rose-400 ml-0.5">*</span>}
              </span>
              <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                {field.control}
              </span>
            </label>

            {field.control === 'boolean' ? (
              <div className="flex items-center gap-2 pt-1">
                <button
                  id={fieldId}
                  type="button"
                  role="switch"
                  aria-checked={Boolean(current)}
                  onClick={() => updateField(field.name, !Boolean(current))}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-mono transition-colors cursor-pointer ${
                    Boolean(current)
                      ? 'bg-emerald-600 border-emerald-600 text-white'
                      : 'bg-slate-50 dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {Boolean(current) ? 'true' : 'false'}
                </button>
                {field.name in parsedArgs && (
                  <button
                    type="button"
                    onClick={() => updateField(field.name, undefined, true)}
                    className="text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                  >
                    Unset
                  </button>
                )}
              </div>
            ) : field.control === 'enum' ? (
              <select
                id={fieldId}
                value={current !== undefined ? JSON.stringify(current) : ''}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) {
                    updateField(field.name, undefined, true);
                    return;
                  }
                  try {
                    updateField(field.name, JSON.parse(val));
                  } catch {
                    updateField(field.name, val);
                  }
                }}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="">(unset)</option>
                {(field.enumValues || []).map((opt, idx) => (
                  <option key={idx} value={JSON.stringify(opt)}>
                    {typeof opt === 'string' ? opt : JSON.stringify(opt)}
                  </option>
                ))}
              </select>
            ) : field.control === 'integer' || field.control === 'number' ? (
              <input
                id={fieldId}
                type="number"
                step={field.control === 'integer' ? '1' : 'any'}
                min={field.minimum}
                max={field.maximum}
                value={typeof current === 'number' ? String(current) : ''}
                placeholder={field.placeholder || ''}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === '') {
                    updateField(field.name, undefined, true);
                    return;
                  }
                  const num = Number(raw);
                  if (Number.isFinite(num)) {
                    updateField(field.name, field.control === 'integer' ? Math.trunc(num) : num);
                  }
                }}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 tabular-nums"
              />
            ) : field.control === 'json' ? (
              <textarea
                id={fieldId}
                rows={3}
                spellCheck={false}
                defaultValue={current !== undefined ? JSON.stringify(current, null, 2) : ''}
                key={`${field.name}:${current === undefined ? 'unset' : typeof current}`}
                placeholder={field.placeholder || '{}'}
                onBlur={(e) => {
                  const trimmed = e.target.value.trim();
                  if (!trimmed) {
                    updateField(field.name, undefined, true);
                    return;
                  }
                  try {
                    updateField(field.name, JSON.parse(trimmed));
                  } catch {
                    // keep previous valid value until user fixes JSON syntax
                  }
                }}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 text-emerald-300 border border-slate-700 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            ) : (
              <input
                id={fieldId}
                type="text"
                value={typeof current === 'string' ? current : current !== undefined ? String(current) : ''}
                placeholder={field.placeholder || ''}
                onChange={(e) => updateField(field.name, e.target.value, !field.required)}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            )}

            {field.description && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">{field.description}</p>
            )}
          </div>
        );
      })}
    </div>
  );
};
