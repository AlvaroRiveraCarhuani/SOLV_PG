import {
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  ViewChild,
  computed,
  effect,
  input,
  model,
  output
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { EditorView, basicSetup } from 'codemirror';
import { Compartment, EditorState, Range, StateEffect, StateField, Text } from '@codemirror/state';
import { Decoration, DecorationSet, keymap } from '@codemirror/view';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { python } from '@codemirror/lang-python';
import { cpp } from '@codemirror/lang-cpp';
import { java } from '@codemirror/lang-java';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { StreamLanguage, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { pgSQL } from '@codemirror/legacy-modes/mode/sql';

export const solvHighlightStyle = HighlightStyle.define([
  { tag: t.keyword, color: 'var(--tenant-primary)', fontWeight: '600' },
  { tag: [t.name, t.deleted, t.character, t.propertyName, t.macroName], color: 'var(--text-primary)' },
  { tag: [t.function(t.variableName), t.labelName], color: 'var(--tenant-primary)' },
  { tag: [t.color, t.constant(t.name), t.standard(t.name)], color: 'var(--tenant-primary)' },
  { tag: [t.definition(t.name), t.separator], color: 'var(--text-primary)' },
  { tag: [t.typeName, t.className, t.number, t.changed, t.annotation, t.modifier, t.self, t.namespace], color: 'var(--tenant-primary)' },
  { tag: [t.operator, t.operatorKeyword, t.url, t.escape, t.regexp, t.link, t.special(t.string)], color: 'var(--tenant-primary)' },
  { tag: [t.meta, t.comment], color: 'var(--text-muted)', fontStyle: 'italic' },
  { tag: t.strong, fontWeight: 'bold' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.link, color: 'var(--tenant-primary)', textDecoration: 'underline' },
  { tag: t.heading, fontWeight: 'bold', color: 'var(--text-primary)' },
  { tag: [t.atom, t.bool, t.special(t.variableName)], color: 'var(--tenant-primary)' },
  { tag: [t.processingInstruction, t.string, t.inserted], color: 'var(--color-success-dark, var(--color-success))' },
  { tag: t.invalid, color: 'var(--color-error)' }
]);

/**
 * Tramo de líneas 1-based que el visor de similitud resalta. El editor no sabe
 * de plagio: solo pinta las líneas que le piden.
 */
export interface CodeLineRange {
  start: number;
  end: number;
}

const setHighlightRanges = StateEffect.define<CodeLineRange[]>();

function buildHighlightDecorations(doc: Text, ranges: CodeLineRange[]): DecorationSet {
  const total = doc.lines;
  const marks: Range<Decoration>[] = [];
  for (const range of ranges) {
    if (!range) continue;
    const start = Math.max(1, Math.min(range.start, total));
    const end = Math.max(start, Math.min(range.end, total));
    for (let line = start; line <= end; line++) {
      marks.push(Decoration.line({ class: 'cm-plagiarism-match' }).range(doc.line(line).from));
    }
  }
  return Decoration.set(marks, true);
}

const highlightRangesField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setHighlightRanges)) {
        next = buildHighlightDecorations(tr.state.doc, effect.value);
      }
    }
    return next;
  },
  provide: field => EditorView.decorations.from(field)
});

export const solvEditorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: 'var(--code-editor-font-size, var(--text-sm))',
    fontFamily: 'var(--font-mono)',
    backgroundColor: 'transparent',
    color: 'var(--text-primary)'
  },
  '.cm-content': {
    fontFamily: 'var(--font-mono)',
    padding: 'var(--space-2) 0',
    caretColor: 'var(--tenant-primary)'
  },
  '.cm-line': {
    padding: '0 var(--space-3)',
    lineHeight: 'var(--leading-relaxed, 1.6)'
  },
  '.cm-gutters': {
    backgroundColor: 'var(--bg-surface-subtle)',
    color: 'var(--text-muted)',
    borderRight: '1px solid var(--border-subtle)'
  },
  // Sin la columna de plegado: el margen queda con una sola columna de números.
  '.cm-foldGutter': {
    display: 'none'
  },
  '.cm-lineNumbers .cm-gutterElement': {
    fontFamily: 'var(--font-mono)',
    fontSize: 'var(--text-xs)',
    minWidth: '32px',
    textAlign: 'right',
    padding: '0 var(--space-2)'
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--bg-surface-active)'
  },
  '.cm-line.cm-plagiarism-match': {
    backgroundColor: 'var(--status-pending-bg)',
    boxShadow: 'inset 3px 0 0 var(--status-pending-color)'
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'var(--bg-surface-active)',
    color: 'var(--tenant-primary)',
    fontWeight: '600'
  },
  '&.cm-focused': {
    outline: 'none'
  },
  // La selección la dibuja la capa de CodeMirror y trae un color claro propio.
  // Se repite la ruta del estilo base para ganarle en especificidad y se usa
  // el token `--selection-bg`, que sigue al modo activo (tono de VS Code).
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: 'var(--selection-bg)'
  },
  '& > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: 'var(--selection-bg)'
  },
  '.cm-content ::selection': {
    backgroundColor: 'var(--selection-bg)'
  },
  // El autocompletado de CodeMirror trae fondo claro por defecto. Estos
  // estilos lo atan a los tokens del tema activo, así sigue al modo oscuro.
  '.cm-tooltip': {
    backgroundColor: 'var(--bg-surface)',
    border: '1px solid var(--border-subtle)',
    borderRadius: 'var(--radius-md)',
    color: 'var(--text-primary)',
    boxShadow: 'var(--shadow-md, 0 4px 6px -1px rgb(0 0 0 / 0.05))'
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': {
    fontFamily: 'var(--font-mono)',
    maxHeight: '18rem'
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {
    color: 'var(--text-primary)',
    padding: '2px var(--space-2)'
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--tenant-primary-subtle)',
    color: 'var(--text-primary)'
  },
  '.cm-completionIcon': {
    color: 'var(--text-muted)'
  },
  '.cm-completionLabel': {
    color: 'var(--text-primary)'
  },
  '.cm-completionDetail': {
    color: 'var(--text-muted)',
    fontStyle: 'italic'
  },
  '.cm-tooltip.cm-completionInfo': {
    backgroundColor: 'var(--bg-surface)',
    border: '1px solid var(--border-subtle)',
    color: 'var(--text-primary)'
  }
});

@Component({
  selector: 'code-editor',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div
      class="code-editor-root"
      [class.is-readonly]="readonly()"
      [class.is-flat]="!bordered()"
      [style.--code-editor-font-size]="computedFontSize()"
    >
      <div
        #editorContainer
        class="editor-surface font-mono"
        [style.min-height]="minHeight()"
        [style.max-height]="maxHeight()"
      ></div>
    </div>
  `,
  styleUrl: './code-editor.component.scss'
})
export class CodeEditorComponent implements OnInit, OnDestroy {
  readonly value = model<string>('');
  readonly language = input<string>('python');
  readonly readonly = input<boolean>(false);
  /**
   * Un visor dentro de un panel que ya tiene borde no dibuja el suyo: dos
   * marcos alrededor del mismo código se ven como un error de maquetado.
   */
  readonly bordered = input<boolean>(true);
  readonly minHeight = input<string>('240px');
  readonly maxHeight = input<string>('600px');
  readonly fontSize = input<number | string | null>(null);
  readonly lineClick = output<number>();
  /** Bloque seleccionado con arrastre o Shift+clic. Líneas 1-based del documento. */
  readonly lineRangeSelected = output<{ start: number; end: number }>();
  /** Líneas a resaltar, 1-based e inclusivas. */
  readonly highlightRanges = input<CodeLineRange[]>([]);
  /**
   * Posición vertical compartida entre dos visores, como fracción 0..1. Un
   * valor null desacopla el panel; el editor avisa cada scroll del usuario.
   */
  readonly scrollRatio = model<number | null>(null);

  readonly computedFontSize = computed(() => {
    const sz = this.fontSize();
    if (!sz) return null;
    return typeof sz === 'number' ? `${sz}px` : sz;
  });

  @ViewChild('editorContainer', { static: true })
  private readonly editorContainerRef!: ElementRef<HTMLDivElement>;

  private editorView?: EditorView;
  private readonly langCompartment = new Compartment();
  private readonly readOnlyCompartment = new Compartment();
  private isInternalUpdate = false;
  private suppressNextClick = false;
  private applyingExternalScroll = false;
  private scrollListener?: () => void;

  constructor() {
    // Sincronizar cambios externos de valor hacia CodeMirror
    effect(() => {
      const externalVal = this.value();
      if (!this.editorView || this.isInternalUpdate) {
        this.isInternalUpdate = false;
        return;
      }
      const currentDoc = this.editorView.state.doc.toString();
      if (externalVal !== currentDoc) {
        this.editorView.dispatch({
          changes: { from: 0, to: currentDoc.length, insert: externalVal }
        });
      }
    });

    // Sincronizar dinámicamente cambio de lenguaje
    effect(() => {
      const lang = this.language();
      if (!this.editorView) return;
      this.editorView.dispatch({
        effects: this.langCompartment.reconfigure(this.getLanguageExtension(lang))
      });
    });

    // Sincronizar modo lectura
    effect(() => {
      const isReadOnly = this.readonly();
      if (!this.editorView) return;
      this.editorView.dispatch({
        effects: this.readOnlyCompartment.reconfigure(EditorState.readOnly.of(isReadOnly))
      });
    });

    // Resaltar las líneas que el visor de similitud marca como compartidas.
    effect(() => {
      const ranges = this.highlightRanges();
      this.editorView?.dispatch({ effects: setHighlightRanges.of(ranges) });
    });

    // Seguir la posición del panel compañero cuando el scroll está sincronizado.
    effect(() => {
      const ratio = this.scrollRatio();
      if (!this.editorView || ratio === null) return;
      this.applyScrollRatio(ratio);
    });
  }

  ngOnInit(): void {
    this.initEditor();
  }

  ngOnDestroy(): void {
    if (this.editorView && this.scrollListener) {
      this.editorView.scrollDOM.removeEventListener('scroll', this.scrollListener);
    }
    if (this.editorView) {
      this.editorView.destroy();
      this.editorView = undefined;
    }
  }

  private initEditor(): void {
    const parent = this.editorContainerRef.nativeElement;
    const initialText = this.value() || '';

    const startState = EditorState.create({
      doc: initialText,
      extensions: [
        basicSetup,
        solvEditorTheme,
        syntaxHighlighting(solvHighlightStyle),
        keymap.of([indentWithTab, ...defaultKeymap]),
        this.langCompartment.of(this.getLanguageExtension(this.language())),
        this.readOnlyCompartment.of(EditorState.readOnly.of(this.readonly())),
        highlightRangesField,
        EditorView.domEventHandlers({
          mouseup: (event, view) => {
            const target = event.target as HTMLElement | null;
            if (target?.closest('.cm-gutterElement')) return;

            const selection = view.state.selection.main;
            if (selection.empty) return;

            const start = view.state.doc.lineAt(selection.from).number;
            let end = view.state.doc.lineAt(selection.to).number;
            // Seleccionar hasta la columna 0 de la línea siguiente no incluye
            // esa línea en el bloque comentado.
            if (view.state.doc.lineAt(selection.to).from === selection.to) {
              end -= 1;
            }
            if (end <= start) return;

            this.suppressNextClick = true;
            this.lineRangeSelected.emit({ start, end });
          },
          click: (event, view) => {
            if (this.suppressNextClick) {
              this.suppressNextClick = false;
              return;
            }
            const target = event.target as HTMLElement | null;
            const gutterEl = target?.closest('.cm-gutterElement');
            if (gutterEl && gutterEl.textContent) {
              const lineNum = parseInt(gutterEl.textContent.trim(), 10);
              if (!isNaN(lineNum)) {
                this.lineClick.emit(lineNum);
                return;
              }
            }
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (typeof pos === 'number') {
              const line = view.state.doc.lineAt(pos);
              this.lineClick.emit(line.number);
            }
          }
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const newDoc = update.state.doc.toString();
            if (newDoc !== this.value()) {
              this.isInternalUpdate = true;
              this.value.set(newDoc);
            }
          }
        })
      ]
    });

    this.editorView = new EditorView({
      state: startState,
      parent
    });

    if (this.highlightRanges().length > 0) {
      this.editorView.dispatch({ effects: setHighlightRanges.of(this.highlightRanges()) });
    }

    this.scrollListener = () => {
      if (this.applyingExternalScroll) return;
      const scroller = this.editorView?.scrollDOM;
      if (!scroller) return;
      const max = scroller.scrollHeight - scroller.clientHeight;
      const ratio = max > 0 ? scroller.scrollTop / max : 0;
      if (Math.abs((this.scrollRatio() ?? 0) - ratio) > 0.001) {
        this.scrollRatio.set(ratio);
      }
    };
    this.editorView.scrollDOM.addEventListener('scroll', this.scrollListener, { passive: true });
  }

  private applyScrollRatio(ratio: number): void {
    const scroller = this.editorView?.scrollDOM;
    if (!scroller) return;
    const max = scroller.scrollHeight - scroller.clientHeight;
    this.applyingExternalScroll = true;
    scroller.scrollTop = Math.max(0, Math.min(1, ratio)) * Math.max(0, max);
    // El evento de scroll llega después; se libera el guard en el siguiente turno.
    setTimeout(() => {
      this.applyingExternalScroll = false;
    });
  }

  private getLanguageExtension(lang: string) {
    return codeMirrorLanguageExtension(lang);
  }
}

/**
 * Extensión de lenguaje compartida por el editor y el visor de diferencias.
 * Mantener el mapeo en un solo lugar evita que ambos resalten distinto.
 */
export function codeMirrorLanguageExtension(lang: string) {
  const normalized = (lang || '').toLowerCase().trim();
  switch (normalized) {
    case 'python':
    case 'py':
      return python();
    case 'cpp':
    case 'c':
    case 'c++':
      return cpp();
    case 'java':
      return java();
    case 'javascript':
    case 'typescript':
    case 'js':
    case 'ts':
      return javascript({ typescript: normalized.includes('ts') });
    case 'json':
      return json();
    case 'dockerfile':
      return StreamLanguage.define(dockerFile);
    case 'shell':
    case 'sh':
    case 'bash':
      return StreamLanguage.define(shell);
    case 'sql':
    case 'pgsql':
    case 'postgres':
    case 'postgresql':
    case 'mysql':
      return StreamLanguage.define(pgSQL);
    default:
      return [];
  }
}
