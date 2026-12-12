/**
 * ui/manager.js
 * Copy VB0 주입기 메인 탭 컨트롤러
 * - INI 파일 스캔/로드, 기존 copy vb0 자동 감지
 * - 메모리 내 세트 편집 상태 관리
 * - 적용 시 context.editor.proposeChanges 인라인 Diff 검토 후 반영
 * - 워크스페이스 생명주기(폴더 변경, 파일 저장, 메모리 초기화) 동기화
 */
import '../style.css';
import { toElement, scanIniFiles, generateId, inferPartBaseName, getShortSectionName } from '../core/utils.js';
import { parseIniForCopyVb0, inferBuffersForSection } from '../core/parser.js';
import { generateModifiedIni, validateSet } from '../core/generator.js';
import { createToolbar } from '../components/toolbar.js';
import { createSetListPane } from './set_list.js';
import { createSetEditorPane } from './set_editor.js';

export async function renderCopyVb0ManagerTab(container, context) {
  let iniFiles = await scanIniFiles(context);
  let currentIniPath = iniFiles.length > 0 ? iniFiles[0].path : null;
  let isApplying = false;

  function normalizePath(p) {
    return (p || '').replace(/\\/g, '/').toLowerCase();
  }

  async function loadIniContent() {
    // 현재 활성 에디터 탭이 선택된 INI 파일과 같으면 메모리(미저장 편집 포함) 텍스트를 우선 사용
    const activeFile = context.workspace?.getCurrentFile?.();
    if (
      currentIniPath &&
      activeFile?.path &&
      normalizePath(activeFile.path) === normalizePath(currentIniPath) &&
      typeof context.editor?.getText === 'function'
    ) {
      const editorText = context.editor.getText();
      if (typeof editorText === 'string' && editorText.length > 0) {
        return editorText;
      }
    }

    if (currentIniPath && typeof context.workspace?.readTextFile === 'function') {
      try {
        return await context.workspace.readTextFile(currentIniPath);
      } catch (err) {
        context.logger?.warn('readTextFile 실패, 에디터 텍스트로 대체:', err);
      }
    }
    return typeof context.editor?.getText === 'function' ? context.editor.getText() : '';
  }

  const hasInitialFolder = Boolean(context.workspace?.getCurrentFolder?.());
  const initialText = hasInitialFolder || currentIniPath ? await loadIniContent() : '';
  const initialDoc = parseIniForCopyVb0(initialText);

  const state = {
    currentIniPath,
    doc: initialDoc,
    sets: initialDoc.detectedSets.map(s => ({ ...s, selectedDrawIds: [...s.selectedDrawIds] })),
    selectedSetId: initialDoc.detectedSets.length > 0 ? initialDoc.detectedSets[0].id : null,
  };

  function createNewSet() {
    const doc = state.doc;
    const ibSections = doc?.ibSections || [];
    const defaultSource = ibSections.length > 0 ? ibSections[0].name : '';
    const defaultTarget = ibSections.length > 1 ? ibSections[1].name : '';
    const inferred = inferBuffersForSection(doc, defaultSource);

    const srcLabel = inferPartBaseName(defaultSource) || getShortSectionName(defaultSource);
    const tgtLabel = inferPartBaseName(defaultTarget) || getShortSectionName(defaultTarget);
    const defaultName =
      srcLabel && tgtLabel
        ? `${srcLabel} → ${tgtLabel}`
        : `새 세트 #${state.sets.length + 1}`;

    const newSet = {
      id: generateId('set'),
      name: defaultName,
      isDetected: false,
      sourceSection: defaultSource,
      targetSection: defaultTarget,
      selectedDrawIds: [],
      copyTextures: false,
      vbResource: inferred.vbResource,
      ib: inferred.ib,
      vb1: inferred.vb1,
      vb2: inferred.vb2,
      vb3: inferred.vb3,
      originalBlock: null,
    };

    state.sets.push(newSet);
    state.selectedSetId = newSet.id;
    renderAll();
  }

  function deleteSet(setId) {
    const idx = state.sets.findIndex(s => s.id === setId);
    if (idx === -1) return;
    state.sets.splice(idx, 1);
    if (state.selectedSetId === setId) {
      state.selectedSetId = state.sets[idx]?.id || state.sets[idx - 1]?.id || null;
    }
    renderAll();
  }

  function reloadDocumentFromText(raw, silent = false) {
    const doc = parseIniForCopyVb0(raw);
    state.doc = doc;
    state.sets = doc.detectedSets.map(s => ({ ...s, selectedDrawIds: [...s.selectedDrawIds] }));
    state.selectedSetId = state.sets.length > 0 ? state.sets[0].id : null;
    renderAll();
    if (!silent && doc.detectedSets.length > 0) {
      context.logger?.info(`기존 copy vb0 세트 ${doc.detectedSets.length}개 자동 감지됨.`);
    }
  }

  async function reloadDocument(silent = false) {
    const raw = await loadIniContent();
    reloadDocumentFromText(raw, silent);
  }

  async function applyChanges() {
    if (!state.doc) {
      context.ui.showToast('편집할 INI 문서가 로드되지 않았습니다.', 'warn');
      return;
    }

    // 불완전한 세트 체크
    const invalidSets = state.sets.filter(s => validateSet(s).length > 0);
    if (invalidSets.length > 0) {
      const names = invalidSets.map(s => `'${s.name || '이름 없음'}' (${validateSet(s)[0]})`).join('\n');
      const proceed = await context.ui.confirm({
        title: '설정이 완료되지 않은 세트가 있습니다',
        message: `다음 세트는 설정이 불완전하여 이번 적용에서 제외됩니다:\n\n${names}\n\n나머지 유효한 세트만 적용하시겠습니까?`,
        confirmText: '유효한 세트만 적용',
        cancelText: '취소',
      });
      if (!proceed) return;
    }

    const newContent = generateModifiedIni(state.doc, state.sets);
    if (newContent === state.doc.rawText) {
      context.ui.showToast('변경된 내용이 없습니다.', 'info');
      return;
    }

    isApplying = true;
    try {
      context.logger?.info('[Copy VB0 주입기] 인라인 코드 비교(proposeChanges) 요청');

      if (currentIniPath && typeof context.workspace?.openFile === 'function') {
        try {
          await context.workspace.openFile(currentIniPath);
          await new Promise(r => setTimeout(r, 80));
        } catch (err) {
          context.logger?.warn('openFile 실패:', err);
        }
      }

      if (typeof context.editor?.proposeChanges === 'function') {
        const result = await context.editor.proposeChanges(newContent, {
          title: 'Copy VB0 주입 변경 사항',
          description: '선택한 Copy VB0 세트 변경 사항을 검토하고 적용 여부를 선택하세요.',
        });

        if (result && result.accepted) {
          // 디스크에 바로 저장하지 않고 에디터 메모리 버퍼 변경까지만 유지
          const finalContent =
            (typeof context.editor?.getText === 'function' ? context.editor.getText() : '') || newContent;
          reloadDocumentFromText(finalContent, true);
          context.logger?.info('[Copy VB0 주입기] 변경 사항이 에디터 메모리에 반영되었습니다. (미저장)');
          context.ui.showToast('변경 사항이 에디터에 반영되었습니다. 저장하려면 Ctrl+S를 누르세요.', 'info');
        } else {
          context.logger?.info('[Copy VB0 주입기] 사용자가 변경을 취소했습니다.');
          context.ui.showToast('변경이 취소되고 원래 코드로 복구되었습니다.', 'warn');
        }
      } else {
        if (typeof context.editor?.setText === 'function') {
          context.editor.setText(newContent);
        }
        reloadDocumentFromText(newContent, true);
        context.ui.showToast('변경 사항이 에디터에 반영되었습니다. 저장하려면 Ctrl+S를 누르세요.', 'info');
      }
    } catch (err) {
      context.logger?.error('Copy VB0 적용 중 오류:', err);
      context.ui.showToast(`적용 중 오류가 발생했습니다: ${err?.message || err}`, 'error');
    } finally {
      isApplying = false;
    }
  }

  // 레이아웃 구성
  container.innerHTML = '';
  const root = document.createElement('div');
  root.className = 'cvb0-root';

  const toolbarWrap = document.createElement('div');
  toolbarWrap.className = 'cvb0-toolbar-wrap';

  const toolbar = createToolbar({
    context,
    iniFiles,
    currentIniPath: state.currentIniPath,
    onSelectFile: async newPath => {
      state.currentIniPath = newPath;
      currentIniPath = newPath;
      await reloadDocument();
      context.ui.showToast('INI 파일을 불러왔습니다.', 'info');
    },
    onRefresh: async () => {
      iniFiles = await scanIniFiles(context);
      toolbar.updateFileList(iniFiles, state.currentIniPath);
      await reloadDocument();
      context.ui.showToast('문서 목록 및 내용을 새로고침했습니다.', 'info');
    },
    onApply: applyChanges,
  });
  toolbarWrap.append(toolbar.element);
  root.append(toolbarWrap);

  const split = context.ui.createSplitView({
    direction: 'horizontal',
    initialSize: 270,
    minFirstSize: 200,
    minSecondSize: 340,
    resizable: true,
    storageKey: 'copy_vb0_injector_split_width',
  });

  const setListPane = createSetListPane({
    context,
    state,
    onSelectSet: setId => {
      state.selectedSetId = setId;
      renderAll();
    },
    onAddSet: createNewSet,
    onDeleteSet: deleteSet,
  });

  const setEditorPane = createSetEditorPane({
    context,
    state,
    onSetChanged: rerenderAll => {
      if (rerenderAll) {
        renderAll();
      } else {
        setListPane.render();
      }
    },
  });

  split.firstPane.append(setListPane.element);
  split.secondPane.append(setEditorPane.element);

  const splitEl = toElement(split);
  if (splitEl) {
    splitEl.classList.add('cvb0-main-split');
    root.append(splitEl);
  }

  container.append(root);

  function renderAll() {
    setListPane.render();
    setEditorPane.render();
  }

  renderAll();

  // 워크스페이스 이벤트 연동
  const unlisteners = [];

  if (typeof context.workspace?.onDidChangeActiveFolder === 'function') {
    unlisteners.push(
      context.workspace.onDidChangeActiveFolder(async folder => {
        iniFiles = folder ? await scanIniFiles(context) : [];
        currentIniPath = iniFiles.length > 0 ? iniFiles[0].path : null;
        state.currentIniPath = currentIniPath;
        toolbar.updateFileList(iniFiles, currentIniPath);
        await reloadDocument(true);
      })
    );
  }

  if (typeof context.workspace?.onDidSaveFile === 'function') {
    unlisteners.push(
      context.workspace.onDidSaveFile(async ({ path }) => {
        if (isApplying) return;
        if (
          currentIniPath &&
          path &&
          path.replace(/\\/g, '/').toLowerCase() === currentIniPath.replace(/\\/g, '/').toLowerCase()
        ) {
          await reloadDocument(true);
        }
      })
    );
  }

  if (typeof context.workspace?.onDidClearMemory === 'function') {
    unlisteners.push(
      context.workspace.onDidClearMemory(() => {
        iniFiles = [];
        currentIniPath = null;
        state.currentIniPath = null;
        state.doc = parseIniForCopyVb0('');
        state.sets = [];
        state.selectedSetId = null;
        toolbar.updateFileList([], null);
        renderAll();
      })
    );
  }

  return () => {
    for (const un of unlisteners) {
      try {
        if (typeof un === 'function') un();
      } catch (_) {}
    }
  };
}

export function openCopyVb0ManagerTab(context) {
  return context.ui.openTab({
    id: 'copy-vb0-injector-tab',
    title: 'Copy VB0 주입기',
    icon: '🧬',
    render(container) {
      let cleanup = null;
      renderCopyVb0ManagerTab(container, context).then(fn => {
        cleanup = fn;
      });
      return () => {
        if (typeof cleanup === 'function') cleanup();
      };
    },
  });
}
