/**
 * ui/set_editor.js
 * 우측 선택된 Copy VB0 세트 상세 편집 패널
 * - 세트 이름, 원본 섹션 / 대상 섹션 선택
 * - 원본 섹션의 drawindexed 다중 선택 체크리스트 (주석 + 조건문 배지 표시, 검색/전체선택 지원)
 * - 텍스처 설정(SlotFix / ps-t*) 복사 체크박스 및 감지된 텍스처 라인 미리보기
 * - 버퍼 리소스(vb0/ib/vb1/vb2/vb3) 자동 추론 및 수동 직접 지정(datalist 지원)
 * - 실시간 주입 코드 미리보기
 */
import { toElement, getShortSectionName, inferPartBaseName, escapeHtml } from '../core/utils.js';
import { inferBuffersForSection } from '../core/parser.js';
import { buildSetPreviewText, validateSet } from '../core/generator.js';

export function createSetEditorPane({ context, state, onSetChanged }) {
  const root = document.createElement('div');
  root.className = 'cvb0-right-pane';

  const scroll = context.ui.createScrollContainer({ direction: 'vertical' });
  const inner = document.createElement('div');
  inner.className = 'cvb0-editor-scroll-inner';
  scroll.append(inner);
  root.append(toElement(scroll));

  let drawSearchQuery = '';
  let buffersPanelOpen = false;

  // 다른 세트에서 이미 선택된 drawId 집합 계산
  function getUsedDrawIdsByOtherSets(currentSetId) {
    const map = new Map(); // drawId -> setName
    for (const s of state.sets || []) {
      if (s.id === currentSetId) continue;
      for (const id of s.selectedDrawIds || []) {
        map.set(id, s.name || '다른 세트');
      }
    }
    return map;
  }

  // Resource 자동완성용 datalist 생성
  function createResourceDatalist(listId, resources) {
    const dl = document.createElement('datalist');
    dl.id = listId;
    for (const r of resources || []) {
      const opt = document.createElement('option');
      opt.value = r;
      dl.append(opt);
    }
    return dl;
  }

  function render() {
    inner.innerHTML = '';
    const doc = state.doc;
    const activeSet = (state.sets || []).find(s => s.id === state.selectedSetId);

    if (!doc || !doc.ibSections || doc.ibSections.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cvb0-empty-state';
      empty.innerHTML = `
        <div style="font-size: 24px;">📄</div>
        <div style="font-weight: 600;">분석할 TextureOverride IB 섹션이 없습니다</div>
        <div style="font-size: 12px;">상단에서 모드 INI 파일을 선택하거나 새로고침해 주세요.</div>
      `;
      inner.append(empty);
      return;
    }

    if (!activeSet) {
      const empty = document.createElement('div');
      empty.className = 'cvb0-empty-state';
      empty.innerHTML = `
        <div style="font-size: 24px;">🧬</div>
        <div style="font-weight: 600;">좌측에서 세트를 선택하거나 새로 추가해 주세요</div>
        <div style="font-size: 12px;">여러 개의 copy vb0 주입 세트를 메모리에서 편집한 뒤<br/>상단의 <b>[적용]</b> 버튼으로 한 번에 코드 비교 후 반영할 수 있습니다.</div>
      `;
      inner.append(empty);
      return;
    }

    const previewPre = document.createElement('pre');
    previewPre.className = 'cvb0-code-preview';

    const updatePreview = () => {
      previewPre.textContent = buildSetPreviewText(doc, activeSet);
    };

    const notifyChange = (rerenderAll = false) => {
      updatePreview();
      if (typeof onSetChanged === 'function') onSetChanged(rerenderAll);
    };

    // ---------------------------------------------------------
    // 1. 기본 정보 (세트 이름, 원본 섹션, 대상 섹션)
    // ---------------------------------------------------------
    const basicBox = document.createElement('div');
    basicBox.className = 'cvb0-section-box';

    const basicHeader = document.createElement('div');
    basicHeader.className = 'cvb0-section-title-row';
    basicHeader.innerHTML = `<span class="cvb0-section-title">1. 세트 기본 설정</span>`;

    const errors = validateSet(activeSet);
    if (errors.length > 0) {
      const warnBadge = context.ui.createBadge({ text: errors[0], variant: 'warning' });
      basicHeader.append(toElement(warnBadge));
    } else {
      const okBadge = context.ui.createBadge({ text: '적용 준비됨', variant: 'success' });
      basicHeader.append(toElement(okBadge));
    }
    basicBox.append(basicHeader);

    const nameInput = context.ui.createInput({
      label: '세트 이름',
      value: activeSet.name || '',
      placeholder: '예: Legs → Torso (Skirt)',
      onInput: val => {
        activeSet.name = val;
        notifyChange(false);
      },
    });
    basicBox.append(toElement(nameInput));

    const sectionOptions = [
      { value: '', label: '-- 섹션 선택 --' },
      ...doc.ibSections.map(sec => ({
        value: sec.name,
        label: `${getShortSectionName(sec.name)} [${sec.name}] (${sec.drawCalls.length}개 draw)`,
      })),
    ];

    const routeGrid = document.createElement('div');
    routeGrid.className = 'cvb0-inline-grid';

    const sourceSelect = context.ui.createSelect({
      label: '원본 섹션 (drawindexed 출처 / copy vb0 대상)',
      options: sectionOptions,
      value: activeSet.sourceSection || '',
      onChange: newSource => {
        activeSet.sourceSection = newSource;
        activeSet.selectedDrawIds = [];
        // 버퍼 자동 추론 갱신
        const inferred = inferBuffersForSection(doc, newSource);
        activeSet.vbResource = inferred.vbResource;
        activeSet.ib = inferred.ib;
        activeSet.vb1 = inferred.vb1;
        activeSet.vb2 = inferred.vb2;
        activeSet.vb3 = inferred.vb3;
        // 세트 이름이 기본 패턴이면 자동 갱신
        if (!activeSet.name || /^새 세트|^.+ → .+$/.test(activeSet.name)) {
          const sName = inferPartBaseName(newSource) || getShortSectionName(newSource);
          const tName = inferPartBaseName(activeSet.targetSection) || getShortSectionName(activeSet.targetSection);
          if (sName && tName) activeSet.name = `${sName} → ${tName}`;
        }
        drawSearchQuery = '';
        notifyChange(true);
      },
    });

    const targetSelect = context.ui.createSelect({
      label: '대상 섹션 (옮겨서 출력할 위치)',
      options: sectionOptions,
      value: activeSet.targetSection || '',
      onChange: newTarget => {
        activeSet.targetSection = newTarget;
        if (!activeSet.name || /^새 세트|^.+ → .+$/.test(activeSet.name)) {
          const sName = inferPartBaseName(activeSet.sourceSection) || getShortSectionName(activeSet.sourceSection);
          const tName = inferPartBaseName(newTarget) || getShortSectionName(newTarget);
          if (sName && tName) activeSet.name = `${sName} → ${tName}`;
        }
        notifyChange(true);
      },
    });

    routeGrid.append(toElement(sourceSelect), toElement(targetSelect));
    basicBox.append(routeGrid);
    inner.append(basicBox);

    // ---------------------------------------------------------
    // 2. 옮길 drawindexed 선택
    // ---------------------------------------------------------
    const drawBox = document.createElement('div');
    drawBox.className = 'cvb0-section-box';

    const srcInfo = doc.ibSectionMap.get(activeSet.sourceSection);
    const allDraws = srcInfo ? srcInfo.drawCalls : [];
    const selectedSet = new Set(activeSet.selectedDrawIds || []);
    const usedByOthers = getUsedDrawIdsByOtherSets(activeSet.id);

    const drawHeader = document.createElement('div');
    drawHeader.className = 'cvb0-section-title-row';

    const drawTitle = document.createElement('span');
    drawTitle.className = 'cvb0-section-title';
    drawTitle.textContent = `2. 옮길 drawindexed 선택 (${selectedSet.size} / ${allDraws.length})`;

    const btnSelectAll = context.ui.createButton({
      text: '전체 선택',
      variant: 'small',
      onClick: () => {
        const nextIds = [];
        for (const dc of allDraws) {
          if (usedByOthers.has(dc.id)) continue;
          if (drawSearchQuery) {
            const q = drawSearchQuery.toLowerCase();
            if (
              !dc.label.toLowerCase().includes(q) &&
              !dc.drawLine.toLowerCase().includes(q) &&
              !(dc.conditionText || '').toLowerCase().includes(q)
            ) {
              continue;
            }
          }
          nextIds.push(dc.id);
        }
        activeSet.selectedDrawIds = Array.from(new Set([...(activeSet.selectedDrawIds || []), ...nextIds]));
        notifyChange(true);
      },
    });

    const btnClearAll = context.ui.createButton({
      text: '선택 해제',
      variant: 'small',
      onClick: () => {
        activeSet.selectedDrawIds = [];
        notifyChange(true);
      },
    });

    const drawActions = context.ui.createRow({
      gap: 6,
      align: 'center',
      children: [btnSelectAll, btnClearAll],
    });
    drawHeader.append(drawTitle, toElement(drawActions));
    drawBox.append(drawHeader);

    if (!srcInfo) {
      const hint = document.createElement('div');
      hint.className = 'cvb0-hint-box';
      hint.textContent = '원본 섹션을 선택하면 해당 섹션의 주석 및 drawindexed 목록이 표시됩니다.';
      drawBox.append(hint);
    } else {
      // 검색창
      const searchInput = context.ui.createInput({
        placeholder: '메쉬 이름(주석), drawindexed 값, 조건문 필터링...',
        value: drawSearchQuery,
        onInput: val => {
          drawSearchQuery = val;
          renderDrawItems();
        },
      });
      drawBox.append(toElement(searchInput));

      const drawListEl = document.createElement('div');
      drawListEl.className = 'cvb0-draw-list';
      drawBox.append(drawListEl);

      function renderDrawItems() {
        drawListEl.innerHTML = '';
        const q = (drawSearchQuery || '').trim().toLowerCase();
        const filtered = allDraws.filter(dc => {
          if (!q) return true;
          return (
            dc.label.toLowerCase().includes(q) ||
            dc.drawLine.toLowerCase().includes(q) ||
            (dc.conditionText || '').toLowerCase().includes(q)
          );
        });

        if (filtered.length === 0) {
          const noItem = document.createElement('div');
          noItem.className = 'cvb0-hint-box';
          noItem.textContent = allDraws.length === 0
            ? '이 섹션에서 탐지된 drawindexed 구문이 없습니다.'
            : '검색 조건과 일치하는 항목이 없습니다.';
          drawListEl.append(noItem);
          return;
        }

        for (const dc of filtered) {
          const isChecked = selectedSet.has(dc.id);
          const otherSetName = usedByOthers.get(dc.id);

          const row = document.createElement('label');
          row.className =
            'cvb0-draw-item' +
            (isChecked ? ' selected' : '') +
            (otherSetName ? ' disabled-other' : '');

          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = isChecked;
          cb.disabled = Boolean(otherSetName);
          cb.addEventListener('change', () => {
            if (cb.checked) {
              selectedSet.add(dc.id);
            } else {
              selectedSet.delete(dc.id);
            }
            activeSet.selectedDrawIds = Array.from(selectedSet);
            row.classList.toggle('selected', cb.checked);
            drawTitle.textContent = `2. 옮길 drawindexed 선택 (${selectedSet.size} / ${allDraws.length})`;
            notifyChange(false);
          });

          const info = document.createElement('div');
          info.className = 'cvb0-draw-info';

          const labelRow = document.createElement('div');
          labelRow.className = 'cvb0-draw-label-row';

          const commentSpan = document.createElement('span');
          commentSpan.className = 'cvb0-draw-comment';
          commentSpan.textContent = dc.label;
          labelRow.append(commentSpan);

          if (dc.conditionText) {
            const condBadge = document.createElement('span');
            condBadge.className = 'cvb0-cond-badge';
            condBadge.textContent = `if ${dc.conditionText}`;
            condBadge.title = `조건문 유지됨: ${dc.conditionText}`;
            labelRow.append(condBadge);
          }

          if (dc.fromExistingSetId === activeSet.id) {
            const existTag = document.createElement('span');
            existTag.className = 'cvb0-tag accent';
            existTag.textContent = '현재 주입됨';
            labelRow.append(existTag);
          }

          if (otherSetName) {
            const usedTag = document.createElement('span');
            usedTag.className = 'cvb0-tag warn';
            usedTag.textContent = `'${otherSetName}'에서 사용 중`;
            labelRow.append(usedTag);
          }

          const codeSpan = document.createElement('span');
          codeSpan.className = 'cvb0-draw-code';
          codeSpan.textContent = dc.drawLine.trim();

          info.append(labelRow, codeSpan);
          row.append(cb, info);
          drawListEl.append(row);
        }
      }

      renderDrawItems();
    }
    inner.append(drawBox);

    // ---------------------------------------------------------
    // 3. 텍스처 설정 복사 옵션 (ZZMI SlotFix / ps-t*)
    // ---------------------------------------------------------
    const texBox = document.createElement('div');
    texBox.className = 'cvb0-section-box';

    const texHeader = document.createElement('div');
    texHeader.className = 'cvb0-section-title-row';
    texHeader.innerHTML = `<span class="cvb0-section-title">3. 텍스처 설정 복사 옵션</span>`;
    texBox.append(texHeader);

    const texCheckbox = context.ui.createCheckbox({
      label: '원본 IB 섹션의 텍스처 / SlotFix 구문도 함께 복사하여 적용',
      checked: Boolean(activeSet.copyTextures),
      onChange: checked => {
        activeSet.copyTextures = Boolean(checked);
        notifyChange(true);
      },
    });
    texBox.append(toElement(texCheckbox));

    const detectedTexLines =
      srcInfo?.textureLines?.length > 0
        ? srcInfo.textureLines
        : activeSet.originalBlock?.textureLines || [];

    if (activeSet.copyTextures) {
      if (detectedTexLines.length > 0) {
        const texPreview = document.createElement('pre');
        texPreview.className = 'cvb0-code-preview';
        texPreview.textContent = detectedTexLines.join('\n');
        texBox.append(texPreview);
      } else {
        const noTex = document.createElement('div');
        noTex.className = 'cvb0-hint-box';
        noTex.textContent = '원본 섹션에서 감지된 텍스처(SlotFix / ps-t*) 구문이 없습니다.';
        texBox.append(noTex);
      }
    }
    inner.append(texBox);

    // ---------------------------------------------------------
    // 4. 버퍼 리소스 설정 (자동 추론 + 수동 직접 지정)
    // ---------------------------------------------------------
    const datalistId = `cvb0-res-list-${activeSet.id}`;
    inner.append(createResourceDatalist(datalistId, doc.allResources));

    const attachDatalist = widget => {
      const el = toElement(widget);
      const inp = el?.querySelector?.('input');
      if (inp) inp.setAttribute('list', datalistId);
      return el;
    };

    const vbResInput = context.ui.createInput({
      label: 'copy vb0 리소스명 (vb0)',
      value: activeSet.vbResource || '',
      placeholder: '예: ResourceAriaLegsVB',
      onInput: val => {
        const prev = activeSet.vbResource;
        activeSet.vbResource = val;
        // vb3가 기존 vb0와 같았다면 같이 동기화
        if (!activeSet.vb3 || activeSet.vb3 === prev) {
          activeSet.vb3 = val;
          vb3Input.setValue?.(val);
        }
        notifyChange(false);
      },
    });

    const ibInput = context.ui.createInput({
      label: '인덱스 버퍼 (ib)',
      value: activeSet.ib || '',
      placeholder: '예: ResourceAriaLegsAIB',
      onInput: val => {
        activeSet.ib = val;
        notifyChange(false);
      },
    });

    const vb1Input = context.ui.createInput({
      label: 'Texcoord 버퍼 (vb1)',
      value: activeSet.vb1 || '',
      placeholder: '예: ResourceAriaLegsTexcoord',
      onInput: val => {
        activeSet.vb1 = val;
        notifyChange(false);
      },
    });

    const vb2Input = context.ui.createInput({
      label: 'Blend 버퍼 (vb2)',
      value: activeSet.vb2 || '',
      placeholder: '예: ResourceAriaLegsBlend',
      onInput: val => {
        activeSet.vb2 = val;
        notifyChange(false);
      },
    });

    const vb3Input = context.ui.createInput({
      label: 'vb3 버퍼 (기본: vb0와 동일, 비우면 생략)',
      value: activeSet.vb3 ?? '',
      placeholder: '예: ResourceAriaLegsVB',
      onInput: val => {
        activeSet.vb3 = val;
        notifyChange(false);
      },
    });

    const btnAutoInfer = context.ui.createButton({
      text: '원본 섹션 기준 자동 추론 다시 실행',
      icon: 'refresh',
      variant: 'secondary',
      onClick: () => {
        if (!activeSet.sourceSection) {
          context.ui.showToast('먼저 원본 섹션을 선택해 주세요.', 'warn');
          return;
        }
        const inferred = inferBuffersForSection(doc, activeSet.sourceSection);
        activeSet.vbResource = inferred.vbResource;
        activeSet.ib = inferred.ib;
        activeSet.vb1 = inferred.vb1;
        activeSet.vb2 = inferred.vb2;
        activeSet.vb3 = inferred.vb3;
        notifyChange(true);
        context.ui.showToast('버퍼 리소스를 자동 추론했습니다.', 'info');
      },
    });

    const bufGrid = document.createElement('div');
    bufGrid.className = 'cvb0-inline-grid';
    bufGrid.append(
      attachDatalist(vbResInput),
      attachDatalist(ibInput),
      attachDatalist(vb1Input),
      attachDatalist(vb2Input),
      attachDatalist(vb3Input)
    );

    const bufHint = document.createElement('div');
    bufHint.className = 'cvb0-hint-box';
    bufHint.textContent = '이름 패턴으로 자동 추론되지 않는 경우 위 입력창에서 INI의 리소스명을 직접 선택하거나 입력할 수 있습니다.';

    const bufMissing = !activeSet.ib || !activeSet.vb1 || !activeSet.vb2;
    const bufCollapsible = context.ui.createCollapsible({
      title: '4. 버퍼 리소스 설정 (자동 추론 / 수동 지정)',
      subtitle: `${activeSet.vbResource || 'vb0 미지정'} · ${activeSet.ib || 'ib 미지정'}`,
      defaultOpen: buffersPanelOpen || bufMissing,
      badge: bufMissing
        ? { text: '일부 미추론', variant: 'warning' }
        : { text: '자동 완료', variant: 'info' },
      content: [bufGrid, bufHint, toElement(btnAutoInfer)],
      onToggle: isOpen => {
        buffersPanelOpen = isOpen;
      },
    });
    inner.append(toElement(bufCollapsible));

    // ---------------------------------------------------------
    // 5. 실시간 주입 코드 미리보기
    // ---------------------------------------------------------
    const previewBox = document.createElement('div');
    previewBox.className = 'cvb0-section-box';
    previewBox.innerHTML = `<span class="cvb0-section-title">5. 주입 코드 미리보기</span>`;
    updatePreview();
    previewBox.append(previewPre);
    inner.append(previewBox);
  }

  return {
    element: root,
    render,
  };
}
