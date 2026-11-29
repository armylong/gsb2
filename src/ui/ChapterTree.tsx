import { useState } from 'react';
import type {
  CardId,
  ChapterCoverage,
  CourseCoverage,
  DraftState,
  MaterialCard,
  OccurrenceKey,
  SearchResult,
  SectionCoverage,
} from '../core/types';
import { Badge, CardTile, IconButton, TriCheckbox } from './components';
import { ChevronIcon, ExcludeIcon, LinkIcon, RestoreIcon, XIcon } from './icons';

export interface ChapterTreeProps {
  courses: CourseCoverage[];
  search: SearchResult;
  searchMode: 'preview' | 'apply';
  expanded: Record<string, boolean>;
  draft: DraftState;
  cards: Record<CardId, MaterialCard>;
  onToggleChapter: (chapterKey: string) => void;
  onClearChapter: (chapterKey: string) => void;
  onSelectSection: (sectionKey: string) => void;
  onExcludeSection: (sectionKey: string) => void;
  onRestoreSection: (sectionKey: string) => void;
  onClearSection: (sectionKey: string) => void;
  onToggleOccurrence: (key: OccurrenceKey) => void;
  onToggleExpand: (chapterKey: string) => void;
  onOpenCard: (cardId: CardId) => void;
}

export function ChapterTree({ courses, search, ...rest }: ChapterTreeProps) {
  const searching = search.query.length > 0;
  return (
    <div className="tree">
      {courses.map((course) => (
        <CourseBlock
          key={course.course.id}
          course={course}
          search={search}
          searching={searching}
          {...rest}
        />
      ))}
    </div>
  );
}

function CourseBlock({
  course,
  search,
  searching,
  ...rest
}: Omit<ChapterTreeProps, 'courses'> & { course: CourseCoverage; searching: boolean }) {
  const visibleChapters = searching
    ? course.chapters.filter((chapter) => search.visibleChapterKeys.has(chapter.chapterKey))
    : course.chapters;
  if (searching && visibleChapters.length === 0) return null;
  return (
    <div className="course-block" style={{ ['--accent' as string]: course.course.accent }}>
      <div className="course-head">
        <span className="course-grade">{course.course.grade}</span>
        <div className="course-name">
          <h3>{course.course.title}</h3>
          <small>
            {course.total} 张唯一卡片 · 本课发送 {course.selected} 张
          </small>
        </div>
        <span className="course-count" aria-label={`${course.selected}/${course.total}`}>
          {course.selected}/{course.total}
        </span>
      </div>
      {visibleChapters.map((chapter) => (
        <ChapterRow key={chapter.chapterKey} chapter={chapter} search={search} searching={searching} {...rest} />
      ))}
      {searching && (
        <div className="course-hidden-note">
          搜索隐藏了 {course.chapters.length - visibleChapters.length} 个无命中的章节
        </div>
      )}
    </div>
  );
}

function ChapterRow({
  chapter,
  search,
  searching,
  ...rest
}: Omit<ChapterTreeProps, 'courses'> & { chapter: ChapterCoverage; searching: boolean }) {
  const { expanded, onToggleExpand, onToggleChapter, onClearChapter } = rest;
  const open = Boolean(expanded[chapter.chapterKey]);
  const visibleSections = searching
    ? chapter.sections.filter((section) => search.visibleSectionKeys.has(section.sectionKey))
    : chapter.sections;
  return (
    <div className={`chapter state-${chapter.state}${chapter.rule ? ' has-rule' : ''}`}>
      <div className="chapter-row">
        <TriCheckbox
          state={chapter.state}
          size="md"
          label={`勾选 ${chapter.title}`}
          onToggle={() => onToggleChapter(chapter.chapterKey)}
        />
        <button type="button" className="chapter-main" onClick={() => onToggleExpand(chapter.chapterKey)}>
          <span className="chapter-line">
            <span className="chapter-title">{chapter.title}</span>
            {chapter.rule && <Badge tone="accent">整章跟随</Badge>}
          </span>
          <span className="chapter-meta">
            本分支 {chapter.selected}/{chapter.total} 张
            {chapter.sharedCardCount > 0 && (
              <Badge tone="info">
                <LinkIcon /> {chapter.sharedCardCount} 张共享图
              </Badge>
            )}
            {chapter.rule && chapter.sections.some((s) => s.excluded) && (
              <Badge tone="warn">
                排除 {chapter.sections.filter((s) => s.excluded).length} 节
              </Badge>
            )}
          </span>
          <span className="chapter-hint">{chapter.summary}</span>
        </button>
        <div className="chapter-actions">
          {chapter.state !== 'unchecked' && (
            <IconButton label="清空本章的选择" onClick={() => onClearChapter(chapter.chapterKey)}>
              <XIcon />
            </IconButton>
          )}
          <button
            type="button"
            className={`chevron${open ? ' chevron-open' : ''}`}
            aria-expanded={open}
            aria-label={open ? '收起本章' : '展开本章'}
            onClick={() => onToggleExpand(chapter.chapterKey)}
          >
            <ChevronIcon />
          </button>
        </div>
      </div>
      {open && (
        <div className="sections">
          {visibleSections.map((section) => (
            <SectionRow
              key={section.sectionKey}
              section={section}
              search={search}
              searching={searching}
              chapterFollows={Boolean(chapter.rule)}
              {...rest}
            />
          ))}
          {searching && visibleSections.length < chapter.sections.length && (
            <div className="section-hidden-note">
              另有 {chapter.sections.length - visibleSections.length} 个小节没有搜索命中
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SectionRow({
  section,
  search,
  searching,
  searchMode,
  chapterFollows,
  cards,
  onSelectSection,
  onExcludeSection,
  onRestoreSection,
  onClearSection,
  onToggleOccurrence,
  onOpenCard,
}: Omit<ChapterTreeProps, 'courses' | 'expanded' | 'onToggleChapter' | 'onClearChapter' | 'onToggleExpand'> & {
  section: SectionCoverage;
  searching: boolean;
  chapterFollows: boolean;
}) {
  const [chipsOpen, setChipsOpen] = useState(true);
  const hiddenCount = searching
    ? section.occurrences.filter((s) => !search.visibleOccurrenceKeys.has(s.occurrence.key)).length
    : 0;

  return (
    <div className={`section state-${section.state}${section.excluded ? ' is-excluded' : ''}`}>
      <div className="section-row">
        <TriCheckbox
          state={section.excluded ? 'unchecked' : section.state}
          size="sm"
          label={`勾选 ${section.title}`}
          onToggle={() =>
            section.excluded ? onRestoreSection(section.sectionKey) : onSelectSection(section.sectionKey)
          }
        />
        <div className="section-titles">
          <span className="section-title">{section.title}</span>
          <span className="section-meta">
            {section.excluded ? (
              <Badge tone="warn">整节排除 · 含新卡也不发</Badge>
            ) : chapterFollows && section.state === 'checked' ? (
              <Badge tone="accent">随整章 · 新卡跟发</Badge>
            ) : (
              <span>
                本节 {section.selected}/{section.total} 张
              </span>
            )}
            {section.hasSharedCard && (
              <Badge tone="info">
                <LinkIcon /> 含共享图
              </Badge>
            )}
            {searching && hiddenCount > 0 && <Badge tone="muted">搜索隐藏 {hiddenCount} 处</Badge>}
            {searchMode === 'apply' && searching && (section.state !== 'unchecked' || section.excluded) && (
              <Badge tone="good">保留</Badge>
            )}
          </span>
        </div>
        <div className="section-actions">
          {section.excluded ? (
            <IconButton label={`取消整节排除：${section.title}`} tone="accent" onClick={() => onRestoreSection(section.sectionKey)}>
              <RestoreIcon />
            </IconButton>
          ) : (
            <IconButton label={`整节排除：${section.title}`} tone="danger" onClick={() => onExcludeSection(section.sectionKey)}>
              <ExcludeIcon />
            </IconButton>
          )}
          {(section.state !== 'unchecked' || section.excluded) && (
            <IconButton label="清空本节的选择" onClick={() => onClearSection(section.sectionKey)}>
              <XIcon />
            </IconButton>
          )}
          <button
            type="button"
            className={`chip-toggle${chipsOpen ? ' on' : ''}`}
            aria-expanded={chipsOpen}
            onClick={() => setChipsOpen((v) => !v)}
            title={chipsOpen ? '收起卡片' : '展开卡片'}
          >
            <ChevronIcon />
          </button>
        </div>
      </div>
      {chipsOpen && (
        <div className="card-chips">
          {section.occurrences.map((status) => {
            const occurrence = status.occurrence;
            if (searching && !search.visibleOccurrenceKeys.has(occurrence.key)) return null;
            const card = cards[occurrence.cardId];
            const matched = searching && search.matchedOccurrenceKeys.has(occurrence.key);
            return (
              <button
                type="button"
                key={occurrence.key}
                className={`chip${status.included ? ' chip-on' : ' chip-off'}${occurrence.addedInVersion > 1 ? ' chip-new' : ''}${matched ? ' chip-hit' : ''}`}
                onClick={() => onToggleOccurrence(occurrence.key)}
                onDoubleClick={() => onOpenCard(occurrence.cardId)}
                title={`${card?.title ?? occurrence.cardId} · ${status.included ? '在清单上（点击取消此处）' : '不在清单（点击加入此处）'} · 双击查看所有来源`}
              >
                {card && <CardTile card={card} size={20} muted={!status.included} />}
                <span className="chip-name">{card?.title ?? occurrence.cardId}</span>
                {occurrence.addedInVersion > 1 && <span className="chip-new-mark">新</span>}
                {status.included && <span className="chip-dot" aria-hidden />}
              </button>
            );
          })}
          {searching && hiddenCount > 0 && (
            <span className="chip-more">另有 {hiddenCount} 处未显示（搜索隐藏，仍按原选择处理）</span>
          )}
        </div>
      )}
      {!chipsOpen && (
        <div className="chips-collapsed">
          {section.occurrences
            .filter((s) => s.included)
            .slice(0, 6)
            .map((s) => (
              <span key={s.occurrence.key} className="mini-chip">
                {cards[s.occurrence.cardId]?.title}
              </span>
            ))}
          {section.occurrences.filter((s) => s.included).length > 6 && (
            <span className="mini-chip">+{section.occurrences.filter((s) => s.included).length - 6}</span>
          )}
        </div>
      )}
    </div>
  );
}
