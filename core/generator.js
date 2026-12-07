/**
 * core/generator.js
 * Copy VB0 세트 목록을 기반으로 수정된 INI 텍스트를 생성하는 순수 변환 모듈
 * - 원본 섹션에서 선택된 drawindexed 제거 (빈 if/endif 블록 정리 포함)
 * - 대상 섹션에 ib/vb0/vb1/vb2/vb3 + 선택적 텍스처(SlotFix) + drawindexed(조건문 유지) 주입
 * - [Resource...VB] 선언 및 Resource...VB = copy vb0 자동 추가/정리
 * - 기존 탐지된 세트의 수정·삭제 시 원본 섹션으로 drawindexed 복원
 */
import { detectLineEnding } from './utils.js';

const RE_COPY_VB0_LINE = /^\s*([A-Za-z0-9_\\.-]+)\s*=\s*copy\s+vb0\s*(?:;.*)?$/i;

/**
 * 간단한 동일 변수 동등 비교($var == N)인지 판별
 */
function parseSimpleEquality(expr) {
  const m = (expr || '').trim().match(/^(\$[A-Za-z0-9_\\]+)\s*==\s*([+-]?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  return { varName: m[1].toLowerCase(), value: m[2] };
}

/**
 * 선행 분기들이 모두 같은 변수에 대한 서로 다른 == 비교인지 판별
 * (이 경우 elif $x == 1 을 그대로 if $x == 1 로 승격해도 의미가 100% 동일함)
 */
function areMutuallyExclusiveEqualities(prevExprs, currExpr) {
  const curr = parseSimpleEquality(currExpr);
  if (!curr) return false;
  for (const pe of prevExprs) {
    const p = parseSimpleEquality(pe);
    if (!p || p.varName !== curr.varName || p.value === curr.value) {
      return false;
    }
  }
  return true;
}

/**
 * 분기 조건식을 안전하게 부정
 */
function negateExpr(expr) {
  const trimmed = (expr || '').trim();
  if (!trimmed) return '';
  return `!(${trimmed})`;
}

/**
 * AST에서 선택된 draw ID들만 추출하여 조건문(if/elif/else/endif) 구조를 보존한 라인 배열 생성
 */
export function emitSelectedDrawsFromAst(ast, selectedIdSet) {
  const out = [];

  function walk(nodes) {
    const lines = [];
    for (const node of nodes) {
      if (node.type === 'draw') {
        if (selectedIdSet.has(node.id)) {
          for (const c of node.commentLines) lines.push(c);
          lines.push(node.drawLine);
        }
      } else if (node.type === 'if') {
        const surviving = [];
        for (let idx = 0; idx < node.branches.length; idx++) {
          const br = node.branches[idx];
          const childLines = walk(br.children);
          if (childLines.length > 0) {
            surviving.push({ idx, branch: br, childLines });
          }
        }
        if (surviving.length === 0) continue;

        for (let s = 0; s < surviving.length; s++) {
          const item = surviving[s];
          const br = item.branch;
          const prevExprs = node.branches
            .slice(0, item.idx)
            .map(b => b.expr)
            .filter(Boolean);

          if (s === 0) {
            // 첫 번째 살아남은 분기는 반드시 if 로 시작해야 함
            if (br.keyword === 'if') {
              lines.push(br.rawHeader);
            } else if (br.keyword === 'elif') {
              if (areMutuallyExclusiveEqualities(prevExprs, br.expr)) {
                lines.push(`if ${br.expr}`);
              } else {
                const negs = prevExprs.map(negateExpr);
                lines.push(`if ${[...negs, `(${br.expr})`].join(' && ')}`);
              }
            } else {
              // else만 살아남은 경우
              const negs = prevExprs.map(negateExpr);
              if (negs.length > 0) {
                lines.push(`if ${negs.join(' && ')}`);
              } else {
                // 방어적 폴백
                lines.push(...item.childLines);
                continue;
              }
            }
          } else {
            // 두 번째 이후 분기
            if (br.keyword === 'elif') {
              lines.push(`elif ${br.expr}`);
            } else if (br.keyword === 'else') {
              // 바로 앞 분기가 빠진 경우 else 조건이 넓어질 수 있으므로 확인
              const prevSurvivingIdx = surviving[s - 1].idx;
              const skippedBetween = item.idx - prevSurvivingIdx > 1 || surviving[0].idx > 0;
              if (skippedBetween && prevExprs.length > 0) {
                lines.push(`elif ${prevExprs.map(negateExpr).join(' && ')}`);
              } else {
                lines.push('else');
              }
            } else {
              lines.push(br.rawHeader);
            }
          }
          lines.push(...item.childLines);
        }
        lines.push(node.endifLine || 'endif');
      }
    }
    return lines;
  }

  out.push(...walk(ast));
  return out;
}

/**
 * 원본 섹션의 AST에서 제거 대상 draw ID들을 빼고 라인 배열로 직렬화
 * (비어버린 if/endif 블록은 안전하게 정리)
 */
function emitSourceAstWithoutRemoved(ast, removedIdSet) {
  function walk(nodes) {
    const lines = [];
    for (const node of nodes) {
      if (node.type === 'line') {
        lines.push(node.raw);
      } else if (node.type === 'draw') {
        if (!removedIdSet.has(node.id)) {
          for (const c of node.commentLines) lines.push(c);
          lines.push(node.drawLine);
        }
      } else if (node.type === 'if') {
        const processed = node.branches.map(br => {
          const childLines = walk(br.children);
          const meaningful = childLines.some(l => {
            const t = l.trim();
            return t && !t.startsWith(';');
          });
          return { branch: br, childLines, meaningful };
        });

        // 모든 분기에 실질적 코드가 없으면 전체 if 블록 제거
        const anyMeaningful = processed.some(p => p.meaningful);
        if (!anyMeaningful) continue;

        // 마지막 else가 비었으면 제거
        while (
          processed.length > 1 &&
          processed[processed.length - 1].branch.keyword === 'else' &&
          !processed[processed.length - 1].meaningful
        ) {
          processed.pop();
        }

        // 뒤에 else가 없는 경우 비어버린 elif / if 분기도 정리 가능
        const hasElse = processed.some(p => p.branch.keyword === 'else');
        let finalBranches = processed;
        if (!hasElse) {
          finalBranches = processed.filter(p => p.meaningful);
        }

        for (let i = 0; i < finalBranches.length; i++) {
          const item = finalBranches[i];
          if (i === 0 && item.branch.keyword === 'elif') {
            const origIdx = node.branches.indexOf(item.branch);
            const prevExprs = node.branches
              .slice(0, origIdx)
              .map(b => b.expr)
              .filter(Boolean);
            if (areMutuallyExclusiveEqualities(prevExprs, item.branch.expr)) {
              lines.push(`if ${item.branch.expr}`);
            } else {
              lines.push(`if ${[...prevExprs.map(negateExpr), `(${item.branch.expr})`].join(' && ')}`);
            }
          } else {
            lines.push(item.branch.rawHeader);
          }
          lines.push(...item.childLines);
        }
        lines.push(node.endifLine || 'endif');
      }
    }
    return lines;
  }

  return walk(ast);
}

/**
 * 단일 세트에 대해 대상 섹션에 주입될 INI 블록 라인 배열 생성
 */
export function buildInjectedBlockLines(doc, set) {
  const lines = [];
  if (!set) return lines;

  const selectedSet = new Set(set.selectedDrawIds || []);
  const srcInfo = doc?.ibSectionMap?.get(set.sourceSection);

  // 헤더 주석
  if (set.name && set.name.trim()) {
    lines.push(`; --- Copy VB0: ${set.name.trim()} ---`);
  }

  // 버퍼 바인딩 (vb0과 vb3은 동일한 copy vb0 리소스 사용)
  const vbRes = (set.vbResource || '').trim();
  if (set.ib && set.ib.trim()) lines.push(`ib = ${set.ib.trim()}`);
  if (vbRes) lines.push(`vb0 = ${vbRes}`);
  if (set.vb1 && set.vb1.trim()) lines.push(`vb1 = ${set.vb1.trim()}`);
  if (set.vb2 && set.vb2.trim()) lines.push(`vb2 = ${set.vb2.trim()}`);
  if (vbRes) lines.push(`vb3 = ${vbRes}`);

  // 텍스처 / SlotFix 복사 옵션
  if (set.copyTextures) {
    const texLines =
      srcInfo?.textureLines?.length > 0
        ? srcInfo.textureLines
        : set.originalBlock?.textureLines || [];
    for (const tl of texLines) {
      lines.push(tl);
    }
  }

  // drawindexed 라인 추출 (원본 nativeAst + 기존 탐지된 블록 AST 모두에서 조건문 유지 추출)
  const emittedDraws = [];
  if (srcInfo) {
    emittedDraws.push(...emitSelectedDrawsFromAst(srcInfo.nativeAst, selectedSet));
  }
  // 기존 탐지된 블록에서 유래한 drawCalls
  for (const ibSec of doc?.ibSections || []) {
    for (const blk of ibSec.injectedBlocks || []) {
      if (blk.sourceSection === set.sourceSection || blk.id === set.id) {
        emittedDraws.push(...emitSelectedDrawsFromAst(blk.ast, selectedSet));
      }
    }
  }

  lines.push(...emittedDraws);
  return lines;
}

/**
 * UI 실시간 미리보기용 텍스트 생성
 */
export function buildSetPreviewText(doc, set) {
  if (!set || !set.sourceSection || !set.targetSection) {
    return '; 원본 섹션과 대상 섹션을 선택하면 주입될 코드 미리보기가 표시됩니다.';
  }
  const blockLines = buildInjectedBlockLines(doc, set);
  const parts = [];
  if (set.vbResource) {
    parts.push(`; [원본: ${set.sourceSection} 상단/내부]`);
    parts.push(`[${set.vbResource.trim()}]`);
    parts.push(`; (${set.sourceSection} 내부에 추가)`);
    parts.push(`${set.vbResource.trim()} = copy vb0`);
    parts.push('');
  }
  parts.push(`; [대상: ${set.targetSection} 하단에 주입]`);
  parts.push(...blockLines);
  return parts.join('\n');
}

/**
 * 세트가 유효한지 검사
 */
export function validateSet(set) {
  const errors = [];
  if (!set.sourceSection) errors.push('원본 섹션을 선택하세요.');
  if (!set.targetSection) errors.push('대상 섹션을 선택하세요.');
  if (set.sourceSection && set.targetSection && set.sourceSection === set.targetSection) {
    errors.push('원본 섹션과 대상 섹션은 달라야 합니다.');
  }
  if (!set.vbResource || !set.vbResource.trim()) {
    errors.push('copy vb0 리소스명(vb0)을 입력하세요.');
  }
  if (!set.selectedDrawIds || set.selectedDrawIds.length === 0) {
    errors.push('옮길 drawindexed 항목을 1개 이상 선택하세요.');
  }
  return errors;
}

/**
 * 전체 INI 텍스트 생성 (메모리상의 sets 배열 반영)
 */
export function generateModifiedIni(doc, sets) {
  if (!doc) return '';
  const eol = detectLineEnding(doc.rawText);

  const activeSets = (sets || []).filter(s => validateSet(s).length === 0);

  // 1. 모든 활성 세트에서 선택된 draw ID 수집
  const allSelectedDrawIds = new Set();
  const removedBySource = new Map(); // sourceSection -> Set<drawId>
  const injectedByTarget = new Map(); // targetSection -> Array<set>
  const neededCopyVb0BySource = new Map(); // sourceSection -> Set<vbResource>
  const neededVbResources = new Set(); // lower(vbResource) -> originalCase

  for (const s of activeSets) {
    const vbRes = s.vbResource.trim();
    neededVbResources.add(vbRes.toLowerCase());

    if (!neededCopyVb0BySource.has(s.sourceSection)) {
      neededCopyVb0BySource.set(s.sourceSection, new Set());
    }
    neededCopyVb0BySource.get(s.sourceSection).add(vbRes);

    if (!removedBySource.has(s.sourceSection)) {
      removedBySource.set(s.sourceSection, new Set());
    }
    for (const id of s.selectedDrawIds) {
      allSelectedDrawIds.add(id);
      removedBySource.get(s.sourceSection).add(id);
    }

    if (!injectedByTarget.has(s.targetSection)) {
      injectedByTarget.set(s.targetSection, []);
    }
    injectedByTarget.get(s.targetSection).push(s);
  }

  // 2. 기존 탐지된 블록에 있던 drawCalls 중 어떤 활성 세트에도 선택되지 않은 것들은 원본 섹션으로 복원
  const restoredLinesBySource = new Map(); // sourceSection -> string[]
  for (const ibSec of doc.ibSections) {
    for (const blk of ibSec.injectedBlocks) {
      if (!blk.sourceSection) continue;
      const unselectedIds = new Set();
      for (const dc of blk.drawCalls) {
        if (!allSelectedDrawIds.has(dc.id)) {
          unselectedIds.add(dc.id);
        }
      }
      if (unselectedIds.size > 0) {
        const restored = emitSelectedDrawsFromAst(blk.ast, unselectedIds);
        if (restored.length > 0) {
          if (!restoredLinesBySource.has(blk.sourceSection)) {
            restoredLinesBySource.set(blk.sourceSection, []);
          }
          restoredLinesBySource.get(blk.sourceSection).push(...restored);
        }
      }
    }
  }

  // 3. 더 이상 사용되지 않는 기존 copy vb0 전용 빈 [Resource...VB] 섹션 파악
  const oldCopyVb0Names = new Set(doc.copyVb0Map.keys()); // lower-case
  const unusedEmptyVbSections = new Set();
  for (const sec of doc.sections) {
    const lowerName = sec.name.toLowerCase();
    if (oldCopyVb0Names.has(lowerName) && !neededVbResources.has(lowerName)) {
      const hasBody = sec.lines.some(l => {
        const t = l.trim();
        return t && !t.startsWith(';');
      });
      if (!hasBody) {
        unusedEmptyVbSections.add(lowerName);
      }
    }
  }

  // 이미 INI에 남아있을 [Resource...] 섹션 집합
  const existingSectionNames = new Set();
  for (const sec of doc.sections) {
    const lower = sec.name.toLowerCase();
    if (!unusedEmptyVbSections.has(lower)) {
      existingSectionNames.add(lower);
    }
  }

  // 4. 섹션별 재조립
  const outputLines = [...doc.preambleLines];

  for (const sec of doc.sections) {
    const lowerName = sec.name.toLowerCase();

    // 더 이상 쓰이지 않는 빈 copy vb0 리소스 섹션 제거
    if (unusedEmptyVbSections.has(lowerName)) {
      continue;
    }

    // 이 섹션이 원본 섹션이고 필요한 [Resource...VB] 섹션이 아직 없다면 바로 위에 선언 추가
    const neededVbSet = neededCopyVb0BySource.get(sec.name);
    if (neededVbSet) {
      for (const vbRes of neededVbSet) {
        if (!existingSectionNames.has(vbRes.toLowerCase())) {
          outputLines.push(`[${vbRes}]`);
          existingSectionNames.add(vbRes.toLowerCase());
        }
      }
    }

    const ibSecInfo = doc.ibSectionMap.get(sec.name);

    // IB 섹션이 아니면 원본 그대로 유지
    if (!ibSecInfo) {
      outputLines.push(sec.headerLine);
      outputLines.push(...sec.lines);
      continue;
    }

    // IB 섹션: nativeAst에서 제거 대상 draw를 빼고 직렬화
    const removedSet = removedBySource.get(sec.name) || new Set();
    let newLines = emitSourceAstWithoutRemoved(ibSecInfo.nativeAst, removedSet);

    // 이 섹션에서 더 이상 쓰이지 않는 기존 copy vb0 라인 제거
    const neededVbLowerSet = new Set(
      neededVbSet ? Array.from(neededVbSet).map(v => v.toLowerCase()) : []
    );
    newLines = newLines.filter(line => {
      const m = line.match(RE_COPY_VB0_LINE);
      if (!m) return true;
      const resLower = m[1].trim().toLowerCase();
      return neededVbLowerSet.has(resLower);
    });

    // 필요한 copy vb0 라인이 없으면 match_first_index 또는 hash 바로 아래에 삽입
    if (neededVbSet) {
      for (const vbRes of neededVbSet) {
        const alreadyHas = newLines.some(line => {
          const m = line.match(RE_COPY_VB0_LINE);
          return m && m[1].trim().toLowerCase() === vbRes.toLowerCase();
        });
        if (!alreadyHas) {
          let insertIdx = 0;
          const mfiIdx = newLines.findIndex(l => /^\s*match_first_index\s*=/i.test(l));
          const hashIdx = newLines.findIndex(l => /^\s*hash\s*=/i.test(l));
          if (mfiIdx !== -1) insertIdx = mfiIdx + 1;
          else if (hashIdx !== -1) insertIdx = hashIdx + 1;
          newLines.splice(insertIdx, 0, `${vbRes} = copy vb0`);
        }
      }
    }

    // 끝의 빈 줄 정리용 (주입/복원 블록 깔끔하게 배치)
    const trimTrailingBlanks = arr => {
      const trailing = [];
      while (arr.length > 0 && !arr[arr.length - 1].trim()) {
        trailing.unshift(arr.pop());
      }
      return trailing;
    };

    const trailingBlanks = trimTrailingBlanks(newLines);

    // 복원할 drawCalls가 있으면 섹션 하단에 복원
    const restored = restoredLinesBySource.get(sec.name);
    if (restored && restored.length > 0) {
      newLines.push('');
      newLines.push(...restored);
    }

    // 이 섹션이 대상(Target) 섹션인 경우 활성 세트들의 copy vb0 블록 주입
    const targetSets = injectedByTarget.get(sec.name);
    if (targetSets && targetSets.length > 0) {
      for (const set of targetSets) {
        const blockLines = buildInjectedBlockLines(doc, set);
        if (blockLines.length > 0) {
          newLines.push('');
          newLines.push(...blockLines);
        }
      }
    }

    // 원래 있던 섹션 끝 빈 줄 복구 (최소 1줄 구분)
    if (trailingBlanks.length > 0) {
      newLines.push(...trailingBlanks);
    } else {
      newLines.push('');
    }

    outputLines.push(sec.headerLine);
    outputLines.push(...newLines);
  }

  return outputLines.join(eol);
}
