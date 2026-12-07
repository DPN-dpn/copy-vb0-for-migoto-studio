/**
 * core/utils.js
 * 공통 유틸리티 및 INI 파일 스캔 헬퍼
 */

export function toElement(widgetOrEl) {
  if (!widgetOrEl) return null;
  if (widgetOrEl instanceof HTMLElement) return widgetOrEl;
  if (typeof widgetOrEl.getElement === 'function') return widgetOrEl.getElement();
  if (widgetOrEl.element instanceof HTMLElement) return widgetOrEl.element;
  if (widgetOrEl.container instanceof HTMLElement) return widgetOrEl.container;
  if (widgetOrEl.row instanceof HTMLElement) return widgetOrEl.row;
  return null;
}

export function generateId(prefix = 'set') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 워크스페이스 내 INI 파일 목록 스캔 (toggle-editor 호환 패턴)
 */
export async function scanIniFiles(context) {
  const results = [];
  const seen = new Set();

  const addFile = (path, name) => {
    if (!path) return;
    const norm = path.replace(/\\/g, '/').toLowerCase();
    if (seen.has(norm)) return;
    seen.add(norm);
    results.push({
      path,
      name: name || path.replace(/\\/g, '/').split('/').pop() || path,
    });
  };

  // 현재 활성 파일 우선 추가
  const currentFile = context.workspace?.getCurrentFile?.();
  if (currentFile?.path && /\.ini$/i.test(currentFile.path)) {
    addFile(currentFile.path, currentFile.name);
  }

  const folder = context.workspace?.getCurrentFolder?.();
  if (folder && typeof context.workspace?.findFiles === 'function') {
    try {
      const found = await context.workspace.findFiles('**/*.ini');
      if (Array.isArray(found)) {
        const sorted = [...found].sort((a, b) => a.localeCompare(b));
        for (const filePath of sorted) {
          const base = filePath.replace(/\\/g, '/').split('/').pop() || '';
          if (/^disabled/i.test(base)) continue;
          const rel = folder
            ? filePath.replace(/\\/g, '/').replace(folder.replace(/\\/g, '/') + '/', '')
            : base;
          addFile(filePath, rel);
        }
      }
    } catch (err) {
      context.logger?.warn('findFiles(*.ini) 실패:', err);
    }
  }

  return results;
}

/**
 * 섹션명에서 TextureOverride 접두사를 제거한 짧은 표시명 반환
 */
export function getShortSectionName(sectionName) {
  if (!sectionName) return '';
  return sectionName.replace(/^TextureOverride/i, '') || sectionName;
}

/**
 * 섹션명으로부터 파츠 기본 이름(예: TextureOverrideAriaLegsA -> AriaLegs) 추론
 */
export function inferPartBaseName(sectionName) {
  if (!sectionName) return '';
  let name = sectionName.replace(/^TextureOverride/i, '');
  name = name.replace(/IB$/i, '');
  // 끝에 단독 대문자 파츠 구분자(A, B, C, D)가 붙은 경우 제거 (예: AriaLegsA -> AriaLegs)
  if (name.length > 2 && /[a-z0-9][A-D]$/.test(name)) {
    name = name.slice(0, -1);
  }
  return name;
}

/**
 * HTML 특수문자 이스케이프
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 문자열 배열의 줄바꿈 스타일 감지 (\r\n vs \n)
 */
export function detectLineEnding(text) {
  if (typeof text === 'string' && text.includes('\r\n')) return '\r\n';
  return '\n';
}
