/**
 * ui/set_list.js
 * 좌측 Copy VB0 세트 목록 패널 (세트 추가 / 선택 / 삭제)
 */
import { toElement, getShortSectionName, escapeHtml } from '../core/utils.js';
import { validateSet } from '../core/generator.js';

export function createSetListPane({ context, state, onSelectSet, onAddSet, onDeleteSet }) {
  const root = document.createElement('div');
  root.className = 'cvb0-left-pane';

  // 헤더
  const header = document.createElement('div');
  header.className = 'cvb0-pane-header';

  const titleEl = document.createElement('span');
  titleEl.className = 'cvb0-pane-title';
  titleEl.textContent = 'Copy VB0 세트 (0)';

  const btnAdd = context.ui.createButton({
    text: '세트 추가',
    icon: 'plus',
    variant: 'small',
    onClick: () => {
      if (typeof onAddSet === 'function') onAddSet();
    },
  });

  header.append(titleEl, toElement(btnAdd));
  root.append(header);

  // 스크롤 컨테이너
  const scroll = context.ui.createScrollContainer({ direction: 'vertical' });
  const listEl = document.createElement('div');
  listEl.className = 'cvb0-set-list';
  scroll.append(listEl);
  root.append(toElement(scroll));

  function render() {
    const sets = state.sets || [];
    titleEl.textContent = `Copy VB0 세트 (${sets.length})`;
    listEl.innerHTML = '';

    if (sets.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cvb0-empty-state';
      empty.innerHTML = `
        <div style="font-size: 22px;">🧬</div>
        <div style="font-weight: 600;">등록된 세트가 없습니다</div>
        <div style="font-size: 12px;">상단의 <b>[세트 추가]</b> 버튼을 눌러<br/>copy vb0 주입 세트를 만들어 보세요.</div>
      `;
      listEl.append(empty);
      return;
    }

    for (const s of sets) {
      const item = document.createElement('div');
      item.className = 'cvb0-set-item' + (s.id === state.selectedSetId ? ' active' : '');

      const srcShort = getShortSectionName(s.sourceSection) || '(원본 미지정)';
      const tgtShort = getShortSectionName(s.targetSection) || '(대상 미지정)';
      const drawCount = (s.selectedDrawIds || []).length;
      const errors = validateSet(s);

      const topRow = document.createElement('div');
      topRow.className = 'cvb0-set-item-top';

      const nameEl = document.createElement('span');
      nameEl.className = 'cvb0-set-item-name';
      nameEl.textContent = s.name || '이름 없는 세트';
      nameEl.title = s.name || '';

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'cvb0-del-btn';
      delBtn.title = '세트 삭제';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', e => {
        e.stopPropagation();
        if (typeof onDeleteSet === 'function') onDeleteSet(s.id);
      });

      topRow.append(nameEl, delBtn);

      const routeEl = document.createElement('div');
      routeEl.className = 'cvb0-set-item-route';
      routeEl.textContent = `${srcShort} → ${tgtShort}`;
      routeEl.title = `${s.sourceSection || '(미지정)'} → ${s.targetSection || '(미지정)'}`;

      const metaEl = document.createElement('div');
      metaEl.className = 'cvb0-set-item-meta';

      const tags = [];
      if (s.isDetected) {
        tags.push(`<span class="cvb0-tag accent">기존 감지</span>`);
      } else {
        tags.push(`<span class="cvb0-tag">신규</span>`);
      }
      tags.push(`<span class="cvb0-tag">${drawCount}개 메쉬</span>`);
      if (s.copyTextures) {
        tags.push(`<span class="cvb0-tag success">텍스처</span>`);
      }
      if (errors.length > 0) {
        tags.push(`<span class="cvb0-tag warn" title="${escapeHtml(errors.join(' / '))}">설정 필요</span>`);
      }
      metaEl.innerHTML = tags.join('');

      item.append(topRow, routeEl, metaEl);
      item.addEventListener('click', () => {
        if (typeof onSelectSet === 'function') onSelectSet(s.id);
      });

      listEl.append(item);
    }
  }

  return {
    element: root,
    render,
  };
}
