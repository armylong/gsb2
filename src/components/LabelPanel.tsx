import type {
  FnNumbering,
  LabelDoc,
  LangCode,
  PreviewKind,
  PreviewSettings,
} from '../types';
import { LANGS, LANG_ORDER } from '../types';
import { useOverflow } from '../hooks/useOverflow';
import { renumberFootnotes } from '../domain/markup';
import { TokenText } from './TokenText';

interface Props {
  kind: PreviewKind;
  title: string;
  doc: LabelDoc;
  settings: PreviewSettings;
  revision: number;
  selectedParagraphId: string | null;
  onJumpToParagraph: (lang: LangCode, id: string) => void;
}

const KIND_LABEL: Record<PreviewKind, string> = {
  landscape: '横屏',
  portrait: '竖屏',
  phone: '手机宽度',
};

/** 两种语言可能有相同段落 id，测量键必须带语言 */
export const measureKey = (lang: LangCode, id: string): string =>
  `${lang}:${id}`;

function FootnoteBlock({
  doc,
  lang,
  numbering,
}: {
  doc: LabelDoc;
  lang: LangCode;
  numbering: FnNumbering;
}) {
  const items = doc.docs[lang].paragraphs
    .flatMap((p) => p.footnotes)
    .filter((f) => numbering.byId[f.id] !== undefined)
    .map((f) => ({ f, n: numbering.byId[f.id] }))
    .sort((a, b) => a.n - b.n);
  if (items.length === 0) return null;
  return (
    <footer className="label-fns" dir={LANGS[lang].dir}>
      <ol>
        {items.map(({ f, n }) => (
          <li key={f.id} value={n}>
            {f.text || <em className="fn-empty">（脚注内容为空）</em>}
          </li>
        ))}
      </ol>
    </footer>
  );
}

export function LabelPanel({
  kind,
  title,
  doc,
  settings,
  revision,
  selectedParagraphId,
  onJumpToParagraph,
}: Props) {
  const size = settings.sizes[kind];
  const paragraphKeys = LANG_ORDER.flatMap((l) =>
    doc.docs[l].paragraphs.map((p) => measureKey(l, p.id)),
  );
  const { result, scrollRef, innerRef, registerPara } = useOverflow({
    size,
    paragraphIds: paragraphKeys,
    revision,
  });
  const overflowCount = Object.values(result.paragraphs).filter(Boolean).length;

  const jumpFirst = () => {
    const first = Object.entries(result.paragraphs).find(([, bad]) => bad);
    if (!first) return;
    const [lang, ...rest] = first[0].split(':');
    onJumpToParagraph(lang as LangCode, rest.join(':'));
  };

  return (
    <div className="panel-frame" data-testid={`panel-${kind}`}>
      <div className="panel-head">
        <h3>
          {title}（{KIND_LABEL[kind]}）{size.width}×{size.height}px
        </h3>
        <button
          type="button"
          className={
            result.panelOverflowed ? 'overflow-badge bad' : 'overflow-badge ok'
          }
          data-testid={`overflow-badge-${kind}`}
          aria-pressed={result.panelOverflowed}
          aria-label={
            result.panelOverflowed
              ? `${KIND_LABEL[kind]}内容超出牌面预算 ${Math.round(result.overflowBy)}px，共 ${overflowCount} 段，按回车回到首个溢出段落`
              : `${KIND_LABEL[kind]}内容在预算内`
          }
          disabled={!result.panelOverflowed}
          onClick={jumpFirst}
        >
          {result.panelOverflowed
            ? `⚠ 超出预算 ${Math.round(result.overflowBy)}px · ${overflowCount} 段`
            : '✓ 预算内'}
        </button>
      </div>

      <div
        className="label-screen"
        style={{ width: size.width, height: size.height }}
      >
        <div className="label-scroll" ref={scrollRef}>
          <div
            className="label-inner"
            ref={innerRef}
            style={{
              fontSize: settings.fontSize,
              lineHeight: settings.lineHeight,
            }}
          >
            {LANG_ORDER.map((lang) => {
              const d = doc.docs[lang];
              const numbering = renumberFootnotes(
                d.paragraphs.map((p) => p.text),
              );
              return (
                <div className="label-lang" key={lang} data-key={lang} dir={LANGS[lang].dir}>
                  <div className="label-exhibit">
                    {doc.exhibit.code} · {doc.exhibit.hall}
                  </div>
                  <h4 style={{ fontSize: settings.headingSize }}>{d.title}</h4>
                  {d.paragraphs.map((p) => {
                    const key = measureKey(lang, p.id);
                    const bad = result.paragraphs[key] === true;
                    const selected = p.id === selectedParagraphId;
                    return (
                      <p
                        key={key}
                        ref={registerPara(key) as React.Ref<HTMLParagraphElement>}
                        className={[
                          'label-para',
                          bad ? 'para-overflow' : '',
                          selected ? 'para-selected' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        data-paragraph-id={p.id}
                        data-lang={lang}
                      >
                        <TokenText text={p.text} numbering={numbering} />
                        {bad && (
                          <button
                            type="button"
                            className="para-jump"
                            aria-label={`${LANGS[lang].label} 段落 ${p.id} 溢出，回到编辑文本`}
                            onClick={() => onJumpToParagraph(lang, p.id)}
                          >
                            ⚠ 溢出，回到编辑
                          </button>
                        )}
                      </p>
                    );
                  })}
                  <FootnoteBlock doc={doc} lang={lang} numbering={numbering} />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
