import React, { useEffect, useId, useRef, useState } from 'react';
import Editor, { type Monaco, type OnMount } from '@monaco-editor/react';
import { loadNativeSchema, picoClawSchema, schemaProperties, tomlCompletionContext, validateZeroClaw, type Schema } from '../utils/nativeSchema';

type Agent = 'picoclaw' | 'openclaw' | 'zeroclaw';
const jsonSchemas = new Map<string, { uri: string; fileMatch: string[]; schema: Schema }>();

function updateJsonSchemas(monaco: Monaco) {
  monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
    validate: true,
    allowComments: false,
    schemas: [...jsonSchemas.values()],
  });
}

export const NativeSchemaEditor: React.FC<{
  agent: Agent;
  section?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}> = ({ agent, section, value, onChange, disabled = false }) => {
  const [schema, setSchema] = useState<Schema | null>(null);
  const [errors, setErrors] = useState<string[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [plainText, setPlainText] = useState(false);
  const [monaco, setMonaco] = useState<Monaco | null>(null);
  const schemaRef = useRef<Schema | null>(null);
  const completion = useRef<{ dispose: () => void } | null>(null);
  const id = encodeURIComponent(useId());
  const uri = `inmemory://clawdock/${agent}-${id}.json`;
  const editorLabel = agent === 'picoclaw' ? 'Native configuration section JSON' : `${agent === 'openclaw' ? 'OpenClaw' : 'ZeroClaw'} configuration to repair`;
  schemaRef.current = schema;

  useEffect(() => {
    let active = true;
    setSchema(null);
    setErrors(null);
    setLoadError('');
    loadNativeSchema(agent).then(raw => {
      if (!active) return;
      if (agent === 'picoclaw') {
        const properties = picoClawSchema(raw).properties;
        const selected = properties && typeof properties === 'object' && !Array.isArray(properties)
          ? (properties as Record<string, unknown>)[section || ''] : undefined;
        setSchema(selected && typeof selected === 'object' && !Array.isArray(selected) ? selected as Schema : {});
      } else setSchema(raw);
    }).catch(error => {
      if (active) setLoadError(error instanceof Error ? error.message : 'Schema could not be loaded.');
    });
    return () => { active = false; };
  }, [agent, section]);

  useEffect(() => {
    if (!monaco || !schema || agent === 'zeroclaw' || plainText) return;
    jsonSchemas.set(uri, { uri: `https://clawdock.invalid/schemas/${agent}-${id}.json`, fileMatch: [uri], schema });
    updateJsonSchemas(monaco);
    return () => {
      jsonSchemas.delete(uri);
      updateJsonSchemas(monaco);
    };
  }, [agent, id, monaco, plainText, schema, uri]);

  useEffect(() => () => { completion.current?.dispose(); }, []);

  const onMount: OnMount = (editor, instance) => {
    setMonaco(instance);
    completion.current?.dispose();
    if (agent !== 'zeroclaw') return;
    completion.current = instance.languages.registerCompletionItemProvider('ini', {
      provideCompletionItems(model, position) {
        const currentSchema = schemaRef.current;
        if (model !== editor.getModel() || !currentSchema) return { suggestions: [] };
        const lineText = model.getLineContent(position.lineNumber);
        const previous = model.getValueInRange({ startLineNumber: 1, startColumn: 1, endLineNumber: position.lineNumber, endColumn: 1 });
        const context = tomlCompletionContext(previous, lineText, position.column);
        if (!context) return { suggestions: [] };
        const { path, bracket, startColumn } = context;
        const prefix = bracket && path.length ? `${path.join('.')}.` : '';
        const properties = schemaProperties(currentSchema, path);
        const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn, endColumn: position.column };
        return { suggestions: Object.entries(properties).filter(([name, field]) =>
          /^[A-Za-z0-9_-]+$/.test(name) && (!bracket || field.type === 'object' || !!field.properties),
        ).map(([name, field]) => {
          const type = Array.isArray(field.type) ? field.type.find(item => item !== 'null') : field.type;
          let initial = '""';
          if (type === 'boolean') initial = 'false';
          else if (type === 'integer' || type === 'number') initial = '0';
          else if (type === 'array') initial = '[]';
          else if (type === 'object' || field.properties) initial = '{}';
          return {
            label: bracket ? `${prefix}${name}` : name,
            kind: instance.languages.CompletionItemKind.Property,
            insertText: bracket ? `[${prefix}${name}]` : `${name} = ${initial}`,
            range,
            detail: typeof field.description === 'string' ? field.description : String(type || 'setting'),
          };
        }) };
      },
    });
  };

  return <div className="space-y-2">
    <p className="text-xs text-slate-600 dark:text-slate-400">
      {agent === 'picoclaw'
        ? 'Suggestions come from the supplied example and selected upstream fields; they are not a complete PicoClaw schema.'
        : 'Schema checks are advisory; the installed agent validates the preview.'}
    </p>
    {loadError && <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{loadError}</p>}
    <button type="button" className="text-xs text-slate-700 dark:text-slate-300 underline" onClick={() => {
      completion.current?.dispose();
      completion.current = null;
      setPlainText(!plainText);
    }}>{plainText ? 'Use schema editor' : 'Use plain text editor'}</button>
    {plainText
      ? <textarea aria-label={editorLabel} className="w-full min-h-96 rounded-lg bg-slate-50 dark:bg-slate-950 p-3 font-mono text-sm text-slate-900 dark:text-white" value={value} disabled={disabled} onChange={event => { setErrors(null); onChange(event.target.value); }} />
      : <Editor
        path={uri}
        height="400px"
        language={agent === 'zeroclaw' ? 'ini' : 'json'}
        value={value}
        onChange={next => { setErrors(null); onChange(next ?? ''); }}
        onMount={onMount}
        theme="vs-dark"
        options={{ readOnly: disabled, minimap: { enabled: false }, automaticLayout: true, ariaLabel: editorLabel }}
      />}
    {agent === 'zeroclaw' && <button type="button" disabled={!schema || disabled} className="px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-700 text-xs text-slate-900 dark:text-white disabled:opacity-50" onClick={() => {
      if (!schema) return;
      try { setErrors(validateZeroClaw(value, schema)); }
      catch (error) { setErrors([error instanceof Error ? error.message : 'Schema validation failed.']); }
    }}>Check schema</button>}
    {errors && <div role="status" className="whitespace-pre-wrap text-xs text-slate-700 dark:text-slate-300">
      {errors.length ? errors.join('\n') : 'No schema errors found.'}
    </div>}
  </div>;
};
