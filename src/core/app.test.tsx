import { describe, expect, it, beforeEach } from 'vitest';
import { cleanup, render, screen, within, fireEvent } from '@testing-library/react';
import { App } from '../ui/App';

function MemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

function renderApp() {
  const storage = MemoryStorage();
  const view = render(<App storage={storage} />);
  return { ...view, storage };
}

/** Each chapter checkbox is the first role=checkbox inside its row. */
function chapterCheckbox(titleText: string) {
  const title = screen.getAllByText(titleText, { selector: '.chapter-title' })[0];
  const row = title.closest('.chapter')!;
  const box = row.querySelector('[role="checkbox"]') as HTMLElement;
  return { title, row, box };
}

function expandChapter(row: HTMLElement) {
  const chevron = row.querySelector('.chevron') as HTMLButtonElement;
  if (chevron.getAttribute('aria-expanded') !== 'true') fireEvent.click(chevron);
}

function sectionRow(sectionTitle: string) {
  const titles = screen.getAllByText(sectionTitle, { selector: '.section-title' });
  const row = titles[0].closest('.section')!;
  return { row, box: row.querySelector('[role="checkbox"]') as HTMLElement };
}

beforeEach(() => cleanup());

describe('App · search modes', () => {
  it('preview mode hides batch buttons, apply mode offers them and keeps hidden selections', () => {
    renderApp();
    fireEvent.click(chapterCheckbox('第一章 · 水从哪里来').box);
    fireEvent.change(document.querySelector('.search-box input')!, { target: { value: '云' } });
    // preview: no batch controls, list unaffected
    expect(screen.queryByRole('button', { name: '勾选这些' })).toBeNull();
    expect((document.querySelector('.material-panel .big-number') as HTMLElement).textContent).toBe('9');
    fireEvent.click(screen.getByRole('button', { name: '只对搜索结果批量操作' }));
    expect(screen.getByRole('button', { name: '勾选这些' })).toBeTruthy();
    expect(document.querySelector('.search-hidden')!.textContent).toContain('看不到但仍会发');
  });
});

describe('App · remove a shared image from the list', () => {
  it('removes the card from every source and restores it after undo', () => {
    renderApp();
    fireEvent.click(chapterCheckbox('第一章 · 水从哪里来').box);
    fireEvent.click(screen.getByRole('button', { name: '从清单移除 水循环全景图' }));
    expect((document.querySelector('.material-panel .big-number') as HTMLElement).textContent).toBe('8');
    fireEvent.click(screen.getByRole('button', { name: /撤回/ }));
    expect((document.querySelector('.material-panel .big-number') as HTMLElement).textContent).toBe('9');
  });
});

describe('App · chapter selection and shared cards', () => {
  it('checking a chapter lists each shared image once and clicking opens all sources', async () => {
    renderApp();
    const { box } = chapterCheckbox('第一章 · 水从哪里来');
    fireEvent.click(box);

    const panel = document.querySelector('.material-panel')!;
    // 8 unique cards in weather/w-1 under v2
    expect(within(panel as HTMLElement).getByText('8')).toBeTruthy();
    expect(screen.queryAllByText('水循环全景图').filter((el) => el.closest('.material-row')).length).toBe(1);

    fireEvent.click(screen.getByText('水循环全景图', { selector: '.material-title' }));
    const drawer = document.querySelector('.drawer')!;
    expect(within(drawer as HTMLElement).getByText('全部引用位置')).toBeTruthy();
    expect(drawer.querySelectorAll('.source').length).toBe(3);
  });
});

describe('App · exclude a section, explicit pick elsewhere', () => {
  it('excluded section shows in the drawer, other course pick keeps the image', () => {
    renderApp();
    // expand weather ch1 and earth ch3 already open
    const { row } = chapterCheckbox('第一章 · 水从哪里来');
    expandChapter(row as HTMLElement);
    fireEvent.click(within(row as HTMLElement).getByRole('checkbox', { name: /勾选 第一章/ }));
    const section = sectionRow('1.3 降水的测量');
    fireEvent.click(within(section.row as HTMLElement).getByRole('button', { name: /整节排除/ }));

    // pick earth 3.1 whole section
    fireEvent.click(sectionRow('3.1 全球水循环').box);

    // 山地迎风坡降雨: weather excluded, earth kept
    fireEvent.click(screen.getByText('山地迎风坡降雨', { selector: '.material-title' }));
    const drawer = document.querySelector('.drawer')!;
    expect(drawer.querySelector('.drawer-banner')!.textContent).toContain('会发出去');
    expect(drawer.querySelectorAll('.source').length).toBe(2);
    expect(within(drawer as HTMLElement).getAllByText(/所在小节整节排除/).length).toBeGreaterThan(0);
  });
});

describe('App · undo from batch change', () => {
  it('undo restores tree tri-state and material list', () => {
    renderApp();
    const { box, row } = chapterCheckbox('第一章 · 水从哪里来');
    fireEvent.click(box);
    expect(box.getAttribute('aria-checked')).toBe('true');
    expandChapter(row as HTMLElement);
    fireEvent.click(within(sectionRow('1.3 降水的测量').row as HTMLElement).getByRole('button', { name: /整节排除/ }));
    // chapter now partially covered
    const chapter = document.querySelector('.chapter.has-rule')!;
    expect(chapter.querySelector('[role="checkbox"]')!.getAttribute('aria-checked')).toBe('mixed');
    fireEvent.click(screen.getByRole('button', { name: /撤回/ }));
    expect(document.querySelector('.chapter.state-checked')).toBeTruthy();
    const panel = document.querySelector('.material-panel')!;
    expect(within(panel as HTMLElement).getByText('8')).toBeTruthy();
  });
});

describe('App · save and reopen', () => {
  it('keeps shared + appended card selections after reopen', () => {
    const { storage } = renderApp();
    fireEvent.click(chapterCheckbox('第一章 · 水从哪里来').box);
    fireEvent.click(screen.getByRole('button', { name: /保存草稿/ }));
    // wipe in-memory state by selecting another draft, then reopen
    fireEvent.click(screen.getByRole('tab', { name: /B/ }));
    expect((document.querySelector('.material-panel .big-number') as HTMLElement).textContent).toBe('0');
    fireEvent.click(screen.getAllByRole('button', { name: /重新打开/ })[0]);
    expect((document.querySelector('.material-panel .big-number') as HTMLElement).textContent).toBe('9');
    // appended cards appear in the version-2 list
    expect(
      screen.queryAllByText('冰川融水实拍').filter((el) => el.closest('.material-row')).length,
    ).toBe(1);
    expect(storage.getItem('material-picker/saved-bundle/v1')).toContain('"textbookVersion":2');
  });
});
