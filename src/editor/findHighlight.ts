import { RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";

export interface FindHighlightRange {
  from: number;
  to: number;
  active: boolean;
}

export const setFindHighlightsEffect = StateEffect.define<FindHighlightRange[]>();

const matchMark = Decoration.mark({ class: "cm-find-match" });
const activeMatchMark = Decoration.mark({ class: "cm-find-match-active" });

export const findHighlightField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decorations, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setFindHighlightsEffect)) {
        const sorted = [...effect.value].sort((a, b) => a.from - b.from || a.to - b.to);
        const builder = new RangeSetBuilder<Decoration>();
        const docLen = tr.state.doc.length;
        for (const r of sorted) {
          const from = Math.max(0, Math.min(r.from, docLen));
          const to = Math.max(from, Math.min(r.to, docLen));
          if (from < to) {
            builder.add(from, to, r.active ? activeMatchMark : matchMark);
          }
        }
        return builder.finish();
      }
    }
    if (tr.docChanged) {
      return decorations.map(tr.changes);
    }
    return decorations;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export function setFindHighlights(view: EditorView, ranges: FindHighlightRange[]): void {
  view.dispatch({
    effects: setFindHighlightsEffect.of(ranges),
  });
}

export function clearFindHighlights(view: EditorView): void {
  view.dispatch({
    effects: setFindHighlightsEffect.of([]),
  });
}
