/**
 * BlockEngine — the deterministic, single-pass block state machine.
 *
 * It consumes one *complete physical line* at a time and mutates the document
 * tree in place. The exact same instance logic drives both one-shot parsing
 * and streamed parsing (the StreamParser only adds the chunk/line buffering),
 * so arbitrary chunking cannot change the resulting tree.
 *
 * Performance contract: every line is processed exactly once; a push costs
 * O(chunk length + number of complete lines) plus O(1) tail bookkeeping.
 * No previous line or block is ever rescanned, hence no quadratic behaviour
 * as the document grows.
 */
import {
  expandLeadingTabs,
  isBlankLine,
  matchFence,
  matchesClosingFence,
  parseAtxHeading,
  parseLinePath,
  parseSetextUnderline,
  parseTableDelimiter,
  parseThematicBreak,
  splitTableCells,
  looksLikeTableRow,
  type ListMarkerInfo,
  type FenceInfo,
  type PathToken,
} from './lines';
import type {
  Align,
  Block,
  BlockQuoteBlock,
  CodeBlock,
  DocumentBlock,
  HeadingBlock,
  ListBlock,
  ListItemBlock,
  ParagraphBlock,
  TableBlock,
  ThematicBreakBlock,
} from './types';

type Frame =
  | { kind: 'doc' }
  | { kind: 'quote'; block: BlockQuoteBlock; col: number }
  | { kind: 'item'; item: ListItemBlock; list: ListBlock; listCol: number; contentCol: number };

interface ParaState {
  block: ParagraphBlock;
  frame: Frame;
}

interface CodeState {
  block: CodeBlock;
  open: { char: '`' | '~'; runLength: number };
  /** Characters to strip from each code line: consumed container prefix. */
  stripLen: number;
  /** Leading spaces of the fence itself to de-indent from content lines. */
  extraIndent: number;
}

interface TableState {
  block: TableBlock;
}

function sameListKind(list: ListBlock, lm: ListMarkerInfo): boolean {
  return (
    list.ordered === lm.ordered &&
    list.bullet === lm.bullet &&
    list.orderedDelim === lm.delim &&
    list.markerCol === lm.markerCol
  );
}

export class BlockEngine {
  readonly doc: DocumentBlock = {
    id: 'doc',
    type: 'document',
    revision: 0,
    blocks: [],
  };

  private seq = 0;
  private stack: Frame[] = [{ kind: 'doc' }];
  private para: ParaState | null = null;
  private code: CodeState | null = null;
  private table: TableState | null = null;
  /** List awaiting a post-blank continuation before it becomes loose. */
  private pendingLoose: ListBlock | null = null;

  /** Parent links for root roll-up (WeakMap keeps JSON snapshots clean). */
  private parents = new WeakMap<object, object>();
  private dirtyOrder: Block[] = [];
  private dirtySet = new Set<Block>();

  private id(prefix: string): string {
    this.seq += 1;
    return `${prefix}${this.seq}`;
  }

  // ------------------------------------------------------------------ events

  /** Return and clear the coalesced top-level roots changed since last call. */
  takeDirty(): Block[] {
    const out = this.dirtyOrder;
    this.dirtyOrder = [];
    this.dirtySet.clear();
    return out;
  }

  private rootOf(node: Block): Block {
    let cur: Block = node;
    for (;;) {
      const parent = this.parents.get(cur) as Block | DocumentBlock | undefined;
      if (!parent || parent.type === 'document') return cur;
      cur = parent as Block;
    }
  }

  private touch(node: Block): void {
    const root = this.rootOf(node);
    if (!this.dirtySet.has(root)) {
      this.dirtySet.add(root);
      this.dirtyOrder.push(root);
    }
    root.revision += 1;
  }

  // ------------------------------------------------------------- tree helpers

  private top(): Frame {
    return this.stack[this.stack.length - 1] as Frame;
  }

  private childrenOf(frame: Frame): Block[] {
    if (frame.kind === 'doc') return this.doc.blocks;
    if (frame.kind === 'quote') return frame.block.children;
    return frame.item.children;
  }

  private attach(child: Block, parent: Block | DocumentBlock): void {
    this.parents.set(child, parent);
  }

  private insertBlock(block: Block, parent?: Block | DocumentBlock): void {
    const p = parent ?? (this.top().kind === 'doc' ? this.doc : this.containerBlock());
    const children =
      p.type === 'document' ? p.blocks : (p as BlockQuoteBlock | ListItemBlock).children;
    children.push(block);
    this.attach(block, p);
    this.touch(block);
  }

  /** The container block backing the current top frame (quote or list item). */
  private containerBlock(): Block {
    const f = this.top();
    if (f.kind === 'quote') return f.block;
    if (f.kind === 'item') return f.item;
    return this.doc;
  }

  private createQuote(col: number): BlockQuoteBlock {
    const q: BlockQuoteBlock = {
      id: this.id('q'),
      type: 'blockquote',
      revision: 0,
      depth: 1,
      children: [],
    };
    this.insertBlock(q);
    return q;
  }

  private createList(children: Block[], lm: ListMarkerInfo): ListBlock {
    const list: ListBlock = {
      id: this.id('l'),
      type: 'list',
      revision: 0,
      ordered: lm.ordered,
      start: lm.start,
      bullet: lm.bullet,
      orderedDelim: lm.delim,
      markerCol: lm.markerCol,
      tight: true,
      items: [],
    };
    children.push(list);
    this.attach(list, this.currentParentObject());
    this.touch(list);
    return list;
  }

  private currentParentObject(): Block | DocumentBlock {
    const f = this.top();
    if (f.kind === 'doc') return this.doc;
    if (f.kind === 'quote') return f.block;
    return f.item;
  }

  private addItem(list: ListBlock, lm: ListMarkerInfo): ListItemBlock {
    const item: ListItemBlock = {
      id: this.id('i'),
      type: 'listItem',
      revision: 0,
      marker: lm.marker,
      ordered: lm.ordered,
      markerCol: lm.markerCol,
      contentCol: lm.contentCol,
      children: [],
    };
    list.items.push(item);
    this.attach(item, list);
    this.touch(list);
    return item;
  }

  // ------------------------------------------------------------- stack reconcile

  /**
   * Resolve a `>` prefix token against the live stack. `quoteCache` holds
   * quote frames popped while reconciling an outer token of THIS line; a later
   * inner token at the same column reuses the frame instead of creating a
   * duplicate nested quote (this is what makes repeated `> > >` chains stable).
   */
  private resolveQuote(
    col: number,
    quoteCache: Array<Extract<Frame, { kind: 'quote' }>>,
  ): void {
    const cached = quoteCache.find((f) => f.col === col);
    if (cached) {
      this.stack.push(cached);
      return;
    }
    for (;;) {
      const top = this.top();
      if (top.kind === 'doc') {
        const q = this.createQuote(col);
        this.stack.push({ kind: 'quote', block: q, col });
        return;
      }
      if (top.kind === 'quote') {
        if (top.col === col) return; // same quote container continues
        if (col > top.col) {
          const q: BlockQuoteBlock = {
            id: this.id('q'),
            type: 'blockquote',
            revision: 0,
            depth: top.block.depth + 1,
            children: [],
          };
          top.block.children.push(q);
          this.attach(q, top.block);
          this.touch(top.block);
          this.stack.push({ kind: 'quote', block: q, col });
          return;
        }
        // Marker is left of this quote: dedent and remember the frame for the
        // inner tokens that follow in the same prefix chain.
        quoteCache.push(top);
        this.stack.pop();
        continue;
      }
      // Item frame.
      if (col >= top.contentCol) {
        const q: BlockQuoteBlock = {
          id: this.id('q'),
          type: 'blockquote',
          revision: 0,
          depth: 1,
          children: [],
        };
        top.item.children.push(q);
        this.attach(q, top.item);
        this.touch(top.list);
        this.stack.push({ kind: 'quote', block: q, col });
        return;
      }
      this.stack.pop();
    }
  }

  /** Resolve a list marker token; every marker line starts a fresh item. */
  private resolveList(lm: ListMarkerInfo): void {
    for (;;) {
      const top = this.top();
      if (top.kind === 'item') {
        if (lm.markerCol === top.listCol && sameListKind(top.list, lm)) {
          // Sibling item of the list this frame belongs to.
          const item = this.addItem(top.list, lm);
          this.stack[this.stack.length - 1] = {
            kind: 'item',
            item,
            list: top.list,
            listCol: lm.markerCol,
            contentCol: lm.contentCol,
          };
          return;
        }
        if (lm.markerCol > top.listCol) {
          // Nested list inside the current item.
          const list = this.createList(top.item.children, lm);
          const item = this.addItem(list, lm);
          this.stack.push({
            kind: 'item',
            item,
            list,
            listCol: lm.markerCol,
            contentCol: lm.contentCol,
          });
          return;
        }
        // Marker dedents to an outer level.
        this.stack.pop();
        continue;
      }
      if (top.kind === 'quote') {
        // A marker at or left of the quote marker column belongs outside it.
        if (lm.markerCol <= top.col) {
          this.stack.pop();
          continue;
        }
        // Reuse the trailing list of this quote when the marker matches it.
        const last = top.block.children[top.block.children.length - 1];
        if (last && last.type === 'list' && sameListKind(last, lm)) {
          const item = this.addItem(last, lm);
          this.stack.push({
            kind: 'item',
            item,
            list: last,
            listCol: lm.markerCol,
            contentCol: lm.contentCol,
          });
          return;
        }
        const list = this.createList(top.block.children, lm);
        const item = this.addItem(list, lm);
        this.stack.push({
          kind: 'item',
          item,
          list,
          listCol: lm.markerCol,
          contentCol: lm.contentCol,
        });
        return;
      }
      // doc frame. Reuse a trailing matching list when possible.
      const last = this.doc.blocks[this.doc.blocks.length - 1];
      if (last && last.type === 'list' && sameListKind(last, lm)) {
        const item = this.addItem(last, lm);
        this.stack.push({
          kind: 'item',
          item,
          list: last,
          listCol: lm.markerCol,
          contentCol: lm.contentCol,
        });
        return;
      }
      const list = this.createList(this.doc.blocks, lm);
      const item = this.addItem(list, lm);
      this.stack.push({
        kind: 'item',
        item,
        list,
        listCol: lm.markerCol,
        contentCol: lm.contentCol,
      });
      return;
    }
  }

  private alignPath(tokens: PathToken[]): void {
    const quoteCache: Array<Extract<Frame, { kind: 'quote' }>> = [];
    for (const t of tokens) {
      if (t.kind === 'quote') this.resolveQuote(t.col, quoteCache);
      else this.resolveList(t.list);
    }
  }

  // ------------------------------------------------------------- paragraph

  private closeParagraph(): void {
    this.para = null;
  }

  /**
   * Strip the list-item alignment indentation from a prefix-less text line
   * (e.g. `  after` under a `- ` item whose content column is 2). Marker lines
   * already have their prefix consumed by parseLinePath and carry no spaces.
   */
  private normalizeParagraphContent(content: string): string {
    const f = this.top();
    if (f.kind !== 'item') return content;
    let lead = 0;
    while (lead < content.length && content[lead] === ' ') lead += 1;
    return content.slice(Math.min(f.contentCol, lead));
  }

  private appendTextLine(rawContent: string): void {
    const content = this.normalizeParagraphContent(rawContent);
    if (this.para && this.para.frame === this.top()) {
      const p = this.para.block;
      p.lines.push(content);
      p.revision += 1;
      this.touch(p);
      return;
    }
    this.para = null;
    const p: ParagraphBlock = {
      id: this.id('p'),
      type: 'paragraph',
      revision: 0,
      lines: [content],
      tail: '',
    };
    this.insertBlock(p);
    this.para = { block: p, frame: this.top() };
  }

  // ------------------------------------------------------------- block starts

  private openCode(fence: FenceInfo, contentPos: number): void {
    const block: CodeBlock = {
      id: this.id('c'),
      type: 'code',
      revision: 0,
      fenceChar: fence.char,
      fenceLength: fence.runLength,
      indent: fence.indent,
      lang: fence.info.split(/[ \t]+/, 1)[0] ?? '',
      codeLines: [],
      tail: '',
      unclosed: true,
    };
    this.insertBlock(block);
    this.code = {
      block,
      open: { char: fence.char, runLength: fence.runLength },
      stripLen: contentPos,
      extraIndent: fence.indent,
    };
  }

  private addHeading(level: number, text: string): void {
    const h: HeadingBlock = {
      id: this.id('h'),
      type: 'heading',
      revision: 0,
      level: level as HeadingBlock['level'],
      text,
    };
    this.insertBlock(h);
  }

  private addHr(char: '-' | '*' | '_'): void {
    const hr: ThematicBreakBlock = {
      id: this.id('hr'),
      type: 'thematicBreak',
      revision: 0,
      char,
    };
    this.insertBlock(hr);
  }

  private convertParagraphToTable(aligns: Align[]): void {
    if (!this.para) return;
    const para = this.para.block;
    const children = this.childrenOf(this.para.frame);
    const lines = para.lines;

    // If the paragraph wrapped earlier lines, keep them as a sibling paragraph.
    let headerLine: string;
    if (lines.length > 1) {
      headerLine = lines[lines.length - 1] as string;
      const before: ParagraphBlock = {
        id: this.id('p'),
        type: 'paragraph',
        revision: 0,
        lines: lines.slice(0, -1),
        tail: '',
      };
      const idx = children.indexOf(para);
      if (idx >= 0) children.splice(idx, 0, before);
      this.attach(before, this.parents.get(para) as Block | DocumentBlock);
      this.touch(before);
    } else {
      headerLine = lines[0] ?? '';
    }

    const headerCells = splitTableCells(headerLine);
    const table: TableBlock = {
      id: para.id, // stable id: the header paragraph becomes the table in place
      type: 'table',
      revision: para.revision + 1,
      align: aligns,
      header: headerCells.map((raw) => ({ raw })),
      rows: [],
      colCount: aligns.length,
    };
    const idx = children.indexOf(para);
    if (idx >= 0) children[idx] = table;
    else children.push(table);
    this.attach(table, this.parents.get(para) as Block | DocumentBlock);
    this.parents.delete(para);
    this.touch(table);

    this.para = null;
    this.table = { block: table };
  }

  private feedTableRow(content: string): void {
    if (!this.table) return;
    const cells = splitTableCells(content);
    this.table.block.rows.push(cells.map((raw) => ({ raw })));
    this.table.block.revision += 1;
    this.touch(this.table.block);
  }

  private closeTable(): void {
    this.table = null;
  }

  private handleBlank(): void {
    // Defer the loose-list decision: a blank only loosens a list when the next
    // line actually continues inside it. A trailing blank before a dedented
    // sibling block must not flip the preceding list to loose.
    const top = this.top();
    this.pendingLoose = top.kind === 'item' ? top.list : null;
    this.para = null;
  }

  private commitPendingLoose(): void {
    const list = this.pendingLoose;
    this.pendingLoose = null;
    if (!list) return;
    const top = this.top();
    if (top.kind === 'item' && top.list === list && list.tight) {
      list.tight = false;
      this.touch(list);
    }
  }

  /**
   * Pop container frames whose content column is beyond `indent`, so a
   * prefix-less line at outer indentation lands in the outer container
   * (e.g. a column-0 fence after a nested blockquote closes the quotes).
   */
  private trimToIndent(indent: number): void {
    while (this.stack.length > 1) {
      const f = this.top();
      if (f.kind === 'item') {
        if (indent < f.contentCol) this.stack.pop();
        else break;
      } else if (f.kind === 'quote') {
        if (indent <= f.col) this.stack.pop();
        else break;
      } else {
        break;
      }
    }
  }

  /** Cheap structural-shape test used to distinguish paragraph continuation. */
  private looksLikeBlockStart(content: string): boolean {
    if (matchFence(content)) return true;
    if (parseAtxHeading(content)) return true;
    if (parseThematicBreak(content)) return true;
    if (parseSetextUnderline(content)) return true;
    if (parseTableDelimiter(content)) return true;
    return false;
  }

  // ----------------------------------------------------------------- code

  private feedCodeLine(raw: string): void {
    const state = this.code;
    if (!state) return;
    const expanded = expandLeadingTabs(raw);
    // Remove the enclosing container prefix (quote markers / list alignment)
    // captured from the opener line, then the fence's own indentation.
    let body = expanded.length >= state.stripLen ? expanded.slice(state.stripLen) : expanded;
    const lead = this.countLeading(body);
    body = body.slice(Math.min(state.extraIndent, lead));

    if (matchesClosingFence(body, state.open)) {
      state.block.unclosed = false;
      state.block.revision += 1;
      this.touch(state.block);
      this.code = null;
      return;
    }
    state.block.codeLines.push(body);
    state.block.revision += 1;
    this.touch(state.block);
  }

  private countLeading(line: string): number {
    let i = 0;
    while (i < line.length && line.charCodeAt(i) === 0x20) i += 1;
    return i;
  }

  // ------------------------------------------------------------- public feed

  /**
   * Feed one complete physical line (without its line ending). The block that
   * owned the live tail before this line is processed always has its transient
   * `tail` cleared afterwards, so a partial line that turns into a different
   * structure can never leave stale preview text on an earlier block.
   */
  feedLine(rawLine: string): void {
    const owner = this.code ? this.code.block : this.para ? this.para.block : null;
    try {
      this.processLine(rawLine);
    } finally {
      if (owner) owner.tail = '';
    }
  }

  private processLine(rawLine: string): void {
    // Fenced code consumes every line literally until a matching close.
    if (this.code) {
      this.feedCodeLine(rawLine);
      return;
    }

    // Table body consumes pipe rows; anything else ends the table and is
    // re-dispatched through the normal block pipeline.
    if (this.table) {
      if (isBlankLine(rawLine)) {
        this.closeTable();
        this.handleBlank();
        return;
      }
      const tablePath = parseLinePath(rawLine);
      const hasListPrefix = tablePath.tokens.some((t) => t.kind === 'list');
      if (!hasListPrefix && looksLikeTableRow(tablePath.content)) {
        this.alignPath(tablePath.tokens);
        this.feedTableRow(tablePath.content);
        return;
      }
      this.closeTable();
    }

    if (isBlankLine(rawLine)) {
      this.handleBlank();
      return;
    }

    const path = parseLinePath(rawLine);
    // Reconcile container prefixes. We deliberately do NOT close the active
    // paragraph here: a prefixed delimiter row of a table inside a quote
    // (`> |---|`) is a continuation of the header paragraph. appendTextLine
    // and the structural branches decide via frame identity / explicit close.
    if (path.tokens.length > 0) {
      this.alignPath(path.tokens);
    } else {
      const continuesParagraph =
        this.para !== null && this.para.frame === this.top() && !this.looksLikeBlockStart(path.content);
      if (!continuesParagraph) this.trimToIndent(path.indent);
    }

    this.commitPendingLoose();

    const content = path.content;
    if (content.length === 0) {
      // Marker-only line (`-`, `>` with nothing after it).
      this.para = null;
      return;
    }

    // Fence opener (outside a code block every fence-shaped line opens one,
    // including a bare delimiter run that may never be closed).
    const fence = matchFence(content);
    if (fence) {
      this.closeParagraph();
      this.openCode(fence, path.contentPos);
      return;
    }

    const heading = parseAtxHeading(content);
    if (heading) {
      this.closeParagraph();
      this.addHeading(heading.level, heading.text);
      return;
    }

    // Delimiter row immediately following the active header paragraph -> table.
    const delim = parseTableDelimiter(content);
    if (delim && this.para && this.para.frame === this.top()) {
      this.convertParagraphToTable(delim);
      return;
    }

    const setext = parseSetextUnderline(content);
    if (setext && this.para && this.para.frame === this.top()) {
      this.convertParagraphToHeading(setext);
      return;
    }

    const hr = parseThematicBreak(content);
    if (hr) {
      this.closeParagraph();
      this.addHr(hr.char);
      return;
    }

    this.appendTextLine(content);
  }

  private convertParagraphToHeading(level: 1 | 2): void {
    if (!this.para) return;
    const para = this.para.block;
    const heading: HeadingBlock = {
      id: para.id,
      type: 'heading',
      revision: para.revision + 1,
      level,
      text: para.lines.join('\n'),
    };
    const children = this.childrenOf(this.para.frame);
    const idx = children.indexOf(para);
    if (idx >= 0) children[idx] = heading;
    else children.push(heading);
    this.attach(heading, this.parents.get(para) as Block | DocumentBlock);
    this.parents.delete(para);
    this.touch(heading);
    this.para = null;
  }

  /**
   * Update the live unterminated line of the currently open text/code block.
   * A partial line that already looks like a brand-new block (e.g. the user
   * is typing a heading marker after a paragraph) is not attached to the
   * previous paragraph; the StreamParser `tail` event drives that preview.
   */
  setTail(text: string): void {
    if (this.code) {
      this.code.block.tail = text;
      return;
    }
    if (this.para) {
      this.para.block.tail =
        text.length === 0 || this.looksLikeBlockStart(text) ? '' : text;
    }
  }

  /** End of input: close open states into legal blocks (unclosed fences stay code). */
  finish(): void {
    if (this.code) {
      this.code.block.unclosed = true;
      this.code.block.revision += 1;
      this.touch(this.code.block);
      this.code = null;
    }
    this.table = null;
    this.para = null;
    this.pendingLoose = null;
    this.stack = [{ kind: 'doc' }];
  }
}
