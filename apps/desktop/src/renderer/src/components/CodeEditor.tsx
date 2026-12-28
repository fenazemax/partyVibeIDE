import { useEffect, useRef } from 'react';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import {
  HighlightStyle,
  bracketMatching,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { tags } from '@lezer/highlight';
import { loadCodeMirrorLanguage } from '../utils/cmLanguages';

export interface CodeEditorProps {
  path: string;
  value: string;
  readOnly?: boolean;
  onChange?: (nextValue: string) => void;
  onSave?: () => void;
}

const partyVibeHighlightStyle = HighlightStyle.define([
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword, tags.operatorKeyword, tags.definitionKeyword], color: 'var(--syn-keyword)' },
  { tag: [tags.bool, tags.null, tags.self, tags.atom], color: 'var(--syn-keyword)' },
  { tag: [tags.standard(tags.variableName), tags.standard(tags.typeName)], color: 'var(--syn-built-in)' },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.macroName], color: 'var(--syn-type)' },
  { tag: [tags.string, tags.docString, tags.character, tags.inserted], color: 'var(--syn-string)' },
  { tag: [tags.number, tags.integer, tags.float, tags.constant(tags.variableName), tags.link], color: 'var(--syn-number)' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.function(tags.variableName)), tags.heading], color: 'var(--syn-function)' },
  { tag: [tags.variableName, tags.local(tags.variableName)], color: 'var(--syn-variable)' },
  { tag: [tags.attributeName, tags.propertyName], color: 'var(--syn-attr)' },
  { tag: [tags.tagName, tags.deleted], color: 'var(--syn-tag)' },
  { tag: [tags.meta, tags.processingInstruction, tags.operator, tags.special(tags.brace)], color: 'var(--syn-meta)' },
  { tag: [tags.regexp, tags.escape], color: 'var(--syn-regexp)' },
  { tag: [tags.punctuation, tags.bracket, tags.separator], color: 'var(--syn-punctuation)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
]);

const partyVibeEditorTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'var(--bg-canvas)',
    color: 'var(--text-primary)',
    fontFamily: 'var(--font-mono)',
    fontSize: '13px',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'var(--font-mono)',
    lineHeight: '1.55',
  },
  '.cm-content': {
    padding: '10px 0',
    caretColor: 'var(--accent)',
  },
  '.cm-line': {
    padding: '0 14px 0 10px',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--bg-canvas)',
    color: 'var(--text-muted)',
    borderRight: '1px solid var(--border-hairline)',
    userSelect: 'none',
    minWidth: '40px',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    padding: '0 10px 0 8px',
    fontSize: '11.5px',
    fontVariantNumeric: 'tabular-nums',
  },
  '.cm-activeLine': {
    backgroundColor: 'color-mix(in srgb, var(--bg-hover) 55%, transparent)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'color-mix(in srgb, var(--bg-hover) 65%, transparent)',
    color: 'var(--text-secondary)',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--accent)',
    borderLeftWidth: '1.5px',
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--selection-bg)',
  },
  '.cm-selectionMatch': {
    backgroundColor: 'var(--accent-soft)',
    borderRadius: '2px',
  },
  '.cm-matchingBracket, .cm-nonmatchingBracket': {
    backgroundColor: 'var(--accent-soft)',
    outline: '1px solid var(--border-strong)',
    borderRadius: '2px',
  },
  '.cm-panels': {
    backgroundColor: 'var(--bg-rail)',
    color: 'var(--text-primary)',
    borderColor: 'var(--border-hairline)',
  },
  '.cm-panels.cm-panels-top': {
    borderBottom: '1px solid var(--border-hairline)',
  },
  '.cm-panels.cm-panels-bottom': {
    borderTop: '1px solid var(--border-hairline)',
  },
  '.cm-search': {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
    padding: '6px 10px',
    fontFamily: 'var(--font-sans)',
    fontSize: '12px',
  },
  '.cm-search input, .cm-search button': {
    borderRadius: '5px',
    border: '1px solid var(--border-strong)',
    backgroundColor: 'var(--bg-canvas)',
    color: 'var(--text-primary)',
    padding: '2px 7px',
    fontSize: '12px',
  },
  '.cm-search input:focus': {
    outline: 'none',
    borderColor: 'var(--accent)',
  },
  '.cm-search button': {
    backgroundColor: 'var(--bg-elevated)',
    cursor: 'pointer',
  },
  '.cm-search button:hover': {
    backgroundColor: 'var(--bg-hover)',
  },
  '.cm-search label': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    color: 'var(--text-secondary)',
  },
});

export function CodeEditor({
  path,
  value,
  readOnly = false,
  onChange,
  onSave,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const languageCompartmentRef = useRef(new Compartment());
  const readOnlyCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const lastValueRef = useRef(value);
  const lastPathRef = useRef(path);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  const buildExtensions = (initialReadOnly: boolean, initialLang: Extension): Extension[] => [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightActiveLine(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    rectangularSelection(),
    crosshairCursor(),
    highlightSelectionMatches(),
    syntaxHighlighting(partyVibeHighlightStyle),
    partyVibeEditorTheme,
    languageCompartmentRef.current.of(initialLang),
    readOnlyCompartmentRef.current.of([
      EditorState.readOnly.of(initialReadOnly),
      EditorView.editable.of(!initialReadOnly),
    ]),
    keymap.of([
      {
        key: 'Mod-s',
        run: () => {
          onSaveRef.current?.();
          return true;
        },
      },
      indentWithTab,
      ...searchKeymap,
      ...defaultKeymap,
      ...historyKeymap,
    ]),
    EditorView.updateListener.of((update) => {
      if (!update.docChanged) return;
      const next = update.state.doc.toString();
      lastValueRef.current = next;
      onChangeRef.current?.(next);
    }),
  ];

  // Mount EditorView once
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const state = EditorState.create({
      doc: lastValueRef.current,
      extensions: buildExtensions(readOnly, []),
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update readOnly flag dynamically without recreating EditorView
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompartmentRef.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly]);

  // Reset EditorState when switching to a different file so undo history doesn't leak across files
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;

    if (lastPathRef.current !== path) {
      lastPathRef.current = path;
      lastValueRef.current = value;
      view.setState(
        EditorState.create({
          doc: value,
          extensions: buildExtensions(readOnly, []),
        }),
      );
      return;
    }

    // Same file, external content update (e.g. reload/revert)
    const current = view.state.doc.toString();
    if (value !== current && value !== lastValueRef.current) {
      lastValueRef.current = value;
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, value]);

  // Lazily load and apply the syntax grammar for the current file path
  useEffect(() => {
    let cancelled = false;
    void loadCodeMirrorLanguage(path)
      .then((langExt) => {
        if (cancelled) return;
        const view = viewRef.current;
        if (!view) return;
        view.dispatch({
          effects: languageCompartmentRef.current.reconfigure(langExt ?? []),
        });
      })
      .catch(() => {
        // Fallback to plain text if grammar fails to load.
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  return (
    <div
      ref={hostRef}
      data-testid="code-editor"
      className="min-h-0 flex-1 overflow-hidden bg-[var(--bg-canvas)]"
    />
  );
}

export default CodeEditor;
