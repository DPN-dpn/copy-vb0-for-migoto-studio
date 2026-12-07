/**
 * core/parser.js
 * 3DMigoto / ZZMI INI 파서
 * - TextureOverride IB 섹션 및 drawindexed(주석 + if/elif/else/endif 조건 트리) 파싱
 * - 버퍼 리소스(ib, vb1 Texcoord, vb2 Blend, vb0/vb3) 자동 추론
 * - 텍스처 / ZZMI SlotFix 구문 추출
 * - 기존 copy vb0 주입 블록 자동 감지 및 세트 복원
 */
import { inferPartBaseName, generateId } from './utils.js';

const RE_SECTION = /^\s*\[([^\]]+)\]\s*(?:;.*)?$/;
const RE_COPY_VB0 = /^\s*([A-Za-z0-9_\\.-]+)\s*=\s*copy\s+vb0\s*(?:;.*)?$/i;
const RE_PROP = /^\s*([^=;\s][^=]*?)\s*=\s*(.*?)\s*$/;
const RE_DRAWINDEXED = /^\s*drawindexed\s*=\s*(.+?)\s*(?:;.*)?$/i;
const RE_IF = /^\s*if\s+(.+?)\s*(?:;.*)?$/i;
const RE_ELIF = /^\s*(?:elif|else\s+if)\s+(.+?)\s*(?:;.*)?$/i;
const RE_ELSE = /^\s*else\s*(?:;.*)?$/i;
const RE_ENDIF = /^\s*endif\s*(?:;.*)?$/i;
const RE_COPY_MARKER_START = /^\s*;\s*(?:---\s*Copy\s*VB0(?:\s*:\s*(.+?))?\s*---|\[CopyVB0\]\s*(.+?))\s*$/i;
const RE_COPY_MARKER_END = /^\s*;\s*---\s*End\s*Copy\s*VB0\s*---\s*$/i;

/**
 * 텍스처 / SlotFix 관련 라인인지 판별
 */
export function isTextureBindingLine(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(';')) return false;
  if (/^Resource\\(?:ZZMI|WWMI|GIMI|SRMI|HIMI|ORFix|RabbitFX)\\[^=]+=/i.test(trimmed)) return true;
  if (/^ps-t\d+\s*=/i.test(trimmed)) return true;
  if (/^run\s*=\s*CommandList\\(?:ZZMI|WWMI|GIMI|SRMI|ORFix)\\SetTextures\b/i.test(trimmed)) return true;
  if (/^run\s*=\s*CommandListSkinTexture\b/i.test(trimmed)) return true;
  if (/^run\s*=\s*CommandList\\RabbitFX\\Run\b/i.test(trimmed)) return true;
  if (/^\$\\RabbitFX\\[^=]+=/i.test(trimmed)) return true;
  return false;
}

/**
 * 버퍼 리바인딩 라인(ib/vb0/vb1/vb2/vb3)인지 판별
 */
function parseBufferRebindLine(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(';')) return null;
  const m = trimmed.match(/^(ib|vb0|vb1|vb2|vb3)\s*=\s*([^\s;]+)/i);
  if (!m) return null;
  return { key: m[1].toLowerCase(), value: m[2].trim() };
}

/**
 * 섹션의 라인들을 AST(조건문 트리 + drawindexed 아이템 + 일반 라인)로 파싱
 */
export function parseSectionBodyAst(lines, sectionName, idPrefix = '') {
  const root = [];
  const drawCalls = [];
  const drawCountMap = new Map();

  // 스택 항목: { node: IfNode, currentBranch: Branch }
  const stack = [];
  let pendingComments = [];

  const getCurrentTarget = () => {
    if (stack.length > 0) return stack[stack.length - 1].currentBranch.children;
    return root;
  };

  const flushPendingComments = () => {
    if (pendingComments.length === 0) return;
    const target = getCurrentTarget();
    for (const c of pendingComments) {
      target.push({ type: 'line', raw: c });
    }
    pendingComments = [];
  };

  const buildConditionSummary = () => {
    if (stack.length === 0) return '';
    const parts = [];
    for (const frame of stack) {
      const br = frame.currentBranch;
      if (br.keyword === 'if') {
        parts.push(br.expr);
      } else if (br.keyword === 'elif') {
        parts.push(br.expr);
      } else {
        const prevExprs = frame.node.branches
          .slice(0, -1)
          .map(b => b.expr)
          .filter(Boolean);
        parts.push(prevExprs.length > 0 ? `else (${prevExprs.join(' / ')})` : 'else');
      }
    }
    return parts.join(' && ');
  };

  const buildConditionStackSnapshot = () => {
    return stack.map(frame => ({
      keyword: frame.currentBranch.keyword,
      expr: frame.currentBranch.expr,
      prevExprs: frame.node.branches
        .slice(0, frame.node.branches.indexOf(frame.currentBranch))
        .map(b => b.expr)
        .filter(Boolean),
    }));
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    // 주석 라인: 바로 뒤에 drawindexed가 올 수 있으므로 임시 버퍼링
    if (trimmed.startsWith(';')) {
      pendingComments.push(raw);
      continue;
    }

    // 빈 줄: 기존 pendingComments를 비우고 빈 줄 push
    if (!trimmed) {
      flushPendingComments();
      getCurrentTarget().push({ type: 'line', raw });
      continue;
    }

    // if 시작
    const ifMatch = raw.match(RE_IF);
    if (ifMatch) {
      flushPendingComments();
      const branch = {
        keyword: 'if',
        rawHeader: raw,
        expr: ifMatch[1].trim(),
        children: [],
      };
      const ifNode = {
        type: 'if',
        branches: [branch],
        endifLine: 'endif',
      };
      getCurrentTarget().push(ifNode);
      stack.push({ node: ifNode, currentBranch: branch });
      continue;
    }

    // elif / else if
    const elifMatch = raw.match(RE_ELIF);
    if (elifMatch && stack.length > 0) {
      flushPendingComments();
      const top = stack[stack.length - 1];
      const branch = {
        keyword: 'elif',
        rawHeader: raw,
        expr: elifMatch[1].trim(),
        children: [],
      };
      top.node.branches.push(branch);
      top.currentBranch = branch;
      continue;
    }

    // else
    if (RE_ELSE.test(raw) && stack.length > 0) {
      flushPendingComments();
      const top = stack[stack.length - 1];
      const branch = {
        keyword: 'else',
        rawHeader: raw,
        expr: '',
        children: [],
      };
      top.node.branches.push(branch);
      top.currentBranch = branch;
      continue;
    }

    // endif
    if (RE_ENDIF.test(raw) && stack.length > 0) {
      flushPendingComments();
      const top = stack.pop();
      top.node.endifLine = raw;
      continue;
    }

    // drawindexed
    const drawMatch = raw.match(RE_DRAWINDEXED);
    if (drawMatch) {
      const params = drawMatch[1].replace(/\s+/g, ' ').trim();
      const countKey = params.toLowerCase();
      const occ = drawCountMap.get(countKey) || 0;
      drawCountMap.set(countKey, occ + 1);

      // 바로 위 주석 중 의미 있는 마지막 주석을 라벨로 사용 (단, 주석처리된 drawindexed는 제외)
      const attachedComments = [];
      let label = '';
      if (pendingComments.length > 0) {
        // 마지막 주석이 의미있는 메쉬 이름 주석인지 확인
        const lastComment = pendingComments[pendingComments.length - 1];
        const cleaned = lastComment.replace(/^\s*;+\s*/, '').trim();
        if (cleaned && !/^drawindexed\s*=/i.test(cleaned) && !/^[-=]{3,}/.test(cleaned)) {
          // 앞선 주석들은 일반 라인으로 흘려보내고 마지막 주석만 이 drawindexed에 부착
          for (let c = 0; c < pendingComments.length - 1; c++) {
            getCurrentTarget().push({ type: 'line', raw: pendingComments[c] });
          }
          attachedComments.push(lastComment);
          label = cleaned;
          pendingComments = [];
        } else {
          flushPendingComments();
        }
      }

      const id = `${idPrefix}${sectionName}::${params}::${occ}`;
      const drawItem = {
        type: 'draw',
        id,
        sourceSection: sectionName,
        label: label || `drawindexed = ${params}`,
        commentLines: attachedComments,
        drawLine: raw,
        params,
        conditionText: buildConditionSummary(),
        conditionStack: buildConditionStackSnapshot(),
        lineIndex: i,
      };
      getCurrentTarget().push(drawItem);
      drawCalls.push(drawItem);
      continue;
    }

    // 기타 일반 라인
    flushPendingComments();
    getCurrentTarget().push({ type: 'line', raw });
  }

  flushPendingComments();

  return { ast: root, drawCalls };
}

/**
 * 섹션 내 기존 copy vb0 주입 블록들 탐지
 * 반환: { nativeLines, injectedBlocks }
 */
function splitInjectedCopyBlocks(section, copyVb0Map, primaryIbBySection) {
  const lines = section.lines;
  const injectedBlocks = [];

  // 섹션의 첫 번째 ib 라인 인덱스 파악 (이건 자기 자신의 주 IB)
  let primaryIbLineIdx = -1;
  let primaryIbValue = '';
  for (let i = 0; i < lines.length; i++) {
    const buf = parseBufferRebindLine(lines[i]);
    if (buf && buf.key === 'ib') {
      primaryIbLineIdx = i;
      primaryIbValue = buf.value;
      break;
    }
  }

  // 블록 시작 지점들을 탐색
  const blockStarts = [];
  for (let i = 0; i < lines.length; i++) {
    if (i <= primaryIbLineIdx) continue;

    // 1) 명시적 CopyVB0 마커 주석으로 시작하는 경우
    const markerMatch = lines[i].match(RE_COPY_MARKER_START);
    if (markerMatch) {
      blockStarts.push({ startIdx: i, markerName: (markerMatch[1] || markerMatch[2] || '').trim() });
      continue;
    }

    // 2) 마커 없이 ib = ... 또는 vb0 = <copiedVB> 로 시작하는 수동 작성 블록 (예: Aria.ini)
    const buf = parseBufferRebindLine(lines[i]);
    if (!buf) continue;

    // 이미 바로 직전 마커나 같은 리바인드 클러스터에 속해 있다면 건너뜀
    const prevStart = blockStarts[blockStarts.length - 1];
    if (prevStart && i - prevStart.startIdx <= 6 && !prevStart.hasDrawYet) {
      // 클러스터 내부 라인일 수 있음 - 아래에서 확인
    }

    if (buf.key === 'ib') {
      // 뒤이어 6줄 이내에 vb0 = <copiedVB> 가 나오는지 확인
      let foundCopiedVb0 = false;
      for (let j = i + 1; j < Math.min(lines.length, i + 7); j++) {
        const nextBuf = parseBufferRebindLine(lines[j]);
        if (nextBuf && nextBuf.key === 'vb0') {
          if (copyVb0Map.has(nextBuf.value.toLowerCase()) || (primaryIbValue && buf.value.toLowerCase() !== primaryIbValue.toLowerCase())) {
            foundCopiedVb0 = true;
          }
          break;
        }
      }
      if (foundCopiedVb0) {
        // 바로 위에 마커 주석이 이미 잡혔다면 중복 추가 방지
        if (prevStart && prevStart.startIdx === i - 1 && prevStart.markerName !== undefined) {
          continue;
        }
        blockStarts.push({ startIdx: i, markerName: null });
      }
    } else if (buf.key === 'vb0' && copyVb0Map.has(buf.value.toLowerCase())) {
      // ib 없이 바로 vb0 = ResourceXxxVB 로 시작하는 경우
      const prevBuf = i > 0 ? parseBufferRebindLine(lines[i - 1]) : null;
      if (prevBuf && prevBuf.key === 'ib') continue; // 이미 ib에서 잡힘
      if (prevStart && prevStart.startIdx === i - 1 && prevStart.markerName !== undefined) continue;
      blockStarts.push({ startIdx: i, markerName: null });
    }
  }

  if (blockStarts.length === 0) {
    return { nativeLines: lines, injectedBlocks: [] };
  }

  // 각 블록의 종료 지점 계산
  const ranges = [];
  for (let b = 0; b < blockStarts.length; b++) {
    const startIdx = blockStarts[b].startIdx;
    const nextStart = b + 1 < blockStarts.length ? blockStarts[b + 1].startIdx : lines.length;
    let endIdx = nextStart;

    // 명시적 종료 마커가 있으면 거기까지
    for (let j = startIdx + 1; j < nextStart; j++) {
      if (RE_COPY_MARKER_END.test(lines[j])) {
        endIdx = j + 1;
        break;
      }
    }

    // 끝의 빈 줄은 native로 남기기 위해 trim (단, 마커 종료가 아닌 경우)
    while (endIdx > startIdx + 1 && !lines[endIdx - 1].trim() && !RE_COPY_MARKER_END.test(lines[endIdx - 1])) {
      endIdx--;
    }

    ranges.push({
      startIdx,
      endIdx,
      markerName: blockStarts[b].markerName,
    });
  }

  // 블록 파싱
  for (let b = 0; b < ranges.length; b++) {
    const range = ranges[b];
    const blockLines = lines.slice(range.startIdx, range.endIdx);

    let ib = '';
    let vb0 = '';
    let vb1 = '';
    let vb2 = '';
    let vb3 = '';
    const blockTextureLines = [];
    const drawBodyLines = [];
    let inHeader = true;

    for (let k = 0; k < blockLines.length; k++) {
      const l = blockLines[k];
      if (RE_COPY_MARKER_START.test(l) || RE_COPY_MARKER_END.test(l)) continue;

      if (inHeader) {
        const buf = parseBufferRebindLine(l);
        if (buf) {
          if (buf.key === 'ib') ib = buf.value;
          else if (buf.key === 'vb0') vb0 = buf.value;
          else if (buf.key === 'vb1') vb1 = buf.value;
          else if (buf.key === 'vb2') vb2 = buf.value;
          else if (buf.key === 'vb3') vb3 = buf.value;
          continue;
        }
        if (isTextureBindingLine(l)) {
          blockTextureLines.push(l.trim());
          continue;
        }
        if (!l.trim()) continue;
        inHeader = false;
      }

      drawBodyLines.push(l);
    }

    // sourceSection 추론: 1) copyVb0Map에서 vb0 리소스명으로 찾기, 2) ib 값으로 섹션 찾기
    let sourceSection = '';
    if (vb0 && copyVb0Map.has(vb0.toLowerCase())) {
      sourceSection = copyVb0Map.get(vb0.toLowerCase()).sourceSection;
    } else if (ib && primaryIbBySection.has(ib.toLowerCase())) {
      sourceSection = primaryIbBySection.get(ib.toLowerCase());
    }

    const parsedBody = parseSectionBodyAst(drawBodyLines, sourceSection || section.name, `existing_${b}_`);

    injectedBlocks.push({
      id: generateId('detected'),
      startIdx: range.startIdx,
      endIdx: range.endIdx,
      name: range.markerName || '',
      sourceSection,
      targetSection: section.name,
      vbResource: vb0,
      ib,
      vb1,
      vb2,
      vb3,
      copyTextures: blockTextureLines.length > 0,
      textureLines: blockTextureLines,
      drawCalls: parsedBody.drawCalls,
      ast: parsedBody.ast,
      rawBodyLines: drawBodyLines,
    });
  }

  // nativeLines 구성 (injectedBlocks 범위 제외)
  const nativeLines = [];
  for (let i = 0; i < lines.length; i++) {
    const inside = ranges.some(r => i >= r.startIdx && i < r.endIdx);
    if (!inside) nativeLines.push(lines[i]);
  }

  return { nativeLines, injectedBlocks };
}

/**
 * 전체 INI 텍스트를 구조화하여 파싱
 */
export function parseIniForCopyVb0(text) {
  const rawLines = (text || '').split(/\r?\n/);
  const preambleLines = [];
  const sections = [];
  let current = null;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const secMatch = line.match(RE_SECTION);
    if (secMatch) {
      if (current) current.endLine = i - 1;
      current = {
        name: secMatch[1].trim(),
        headerLine: line,
        lines: [],
        startLine: i,
        endLine: rawLines.length - 1,
        props: {},
      };
      sections.push(current);
    } else if (current) {
      current.lines.push(line);
      const propMatch = line.match(RE_PROP);
      if (propMatch) {
        const k = propMatch[1].trim().toLowerCase();
        if (!(k in current.props)) {
          current.props[k] = propMatch[2].trim();
        }
      }
    } else {
      preambleLines.push(line);
    }
  }

  // 리소스 목록, Texcoord/Blend 매핑, copy vb0 선언 수집
  const allResources = [];
  const resourceSet = new Set();
  const vb1BySection = new Map();
  const vb2BySection = new Map();
  const copyVb0Map = new Map(); // lower(vbRes) -> { vbResource, sourceSection, lineIndex }
  const primaryIbBySection = new Map(); // lower(ibRes) -> sectionName

  for (const sec of sections) {
    if (/^Resource/i.test(sec.name)) {
      if (!resourceSet.has(sec.name.toLowerCase())) {
        resourceSet.add(sec.name.toLowerCase());
        allResources.push(sec.name);
      }
    }

    if (/^TextureOverride/i.test(sec.name)) {
      // vb1 / vb2 수집
      if (sec.props.vb1) vb1BySection.set(sec.name, sec.props.vb1.split(';')[0].trim());
      if (sec.props.vb2) vb2BySection.set(sec.name, sec.props.vb2.split(';')[0].trim());

      // 첫 ib 수집
      if (sec.props.ib) {
        const ibVal = sec.props.ib.split(';')[0].trim();
        if (ibVal && !primaryIbBySection.has(ibVal.toLowerCase())) {
          primaryIbBySection.set(ibVal.toLowerCase(), sec.name);
        }
      }

      // copy vb0 선언 수집
      for (let i = 0; i < sec.lines.length; i++) {
        const m = sec.lines[i].match(RE_COPY_VB0);
        if (m) {
          const vbRes = m[1].trim();
          copyVb0Map.set(vbRes.toLowerCase(), {
            vbResource: vbRes,
            sourceSection: sec.name,
            lineIndex: i,
          });
        }
      }
    }
  }

  // TextureOverride IB 섹션 분석 및 기존 copy vb0 블록 추출
  const ibSections = [];
  const ibSectionMap = new Map();
  const detectedSets = [];

  for (const sec of sections) {
    if (!/^TextureOverride/i.test(sec.name)) continue;

    const hasIb = Boolean(sec.props.ib);
    const hasDraw = sec.lines.some(l => RE_DRAWINDEXED.test(l));
    if (!hasIb && !hasDraw) continue;

    const { nativeLines, injectedBlocks } = splitInjectedCopyBlocks(sec, copyVb0Map, primaryIbBySection);

    // 원본 섹션의 텍스처 바인딩 라인 추출 (첫 drawindexed 이전)
    const textureLines = [];
    for (const l of nativeLines) {
      if (RE_DRAWINDEXED.test(l)) break;
      if (isTextureBindingLine(l)) {
        textureLines.push(l.trim());
      }
    }

    const parsedNative = parseSectionBodyAst(nativeLines, sec.name);

    const ibSecInfo = {
      name: sec.name,
      section: sec,
      primaryIb: (sec.props.ib || '').split(';')[0].trim(),
      hash: (sec.props.hash || '').split(';')[0].trim(),
      textureLines,
      nativeLines,
      nativeAst: parsedNative.ast,
      drawCalls: [...parsedNative.drawCalls],
      injectedBlocks,
      existingCopyVb0: null,
    };

    // 이 섹션에 이미 선언된 copy vb0 확인
    for (const entry of copyVb0Map.values()) {
      if (entry.sourceSection === sec.name) {
        ibSecInfo.existingCopyVb0 = entry.vbResource;
        break;
      }
    }

    ibSections.push(ibSecInfo);
    ibSectionMap.set(sec.name, ibSecInfo);
  }

  // 탐지된 기존 copy vb0 블록을 세트로 변환하고, 이동되어 있던 drawCalls를 원본 섹션 목록에도 연결
  let setIndex = 1;
  for (const ibSec of ibSections) {
    for (const blk of ibSec.injectedBlocks) {
      const srcSec = ibSectionMap.get(blk.sourceSection);
      const selectedDrawIds = [];

      for (const dc of blk.drawCalls) {
        dc.fromExistingSetId = blk.id;
        selectedDrawIds.push(dc.id);
        if (srcSec) {
          srcSec.drawCalls.push(dc);
        }
      }

      const defaultName =
        blk.name ||
        (blk.sourceSection && blk.targetSection
          ? `${inferPartBaseName(blk.sourceSection) || blk.sourceSection} → ${inferPartBaseName(blk.targetSection) || blk.targetSection}`
          : `기존 세트 #${setIndex}`);

      detectedSets.push({
        id: blk.id,
        name: defaultName,
        isDetected: true,
        sourceSection: blk.sourceSection,
        targetSection: blk.targetSection,
        selectedDrawIds,
        copyTextures: blk.copyTextures,
        vbResource: blk.vbResource,
        ib: blk.ib,
        vb1: blk.vb1,
        vb2: blk.vb2,
        vb3: blk.vb3,
        originalBlock: blk,
      });
      setIndex++;
    }
  }

  return {
    rawText: text || '',
    preambleLines,
    sections,
    allResources,
    vb1BySection,
    vb2BySection,
    copyVb0Map,
    ibSections,
    ibSectionMap,
    detectedSets,
  };
}

/**
 * 특정 원본 IB 섹션에 대한 ib, vb0(copy vb0 리소스명), vb1(Texcoord), vb2(Blend), vb3 자동 추론
 */
export function inferBuffersForSection(doc, sourceSectionName) {
  const result = {
    vbResource: '',
    ib: '',
    vb1: '',
    vb2: '',
    vb3: '',
  };
  if (!doc || !sourceSectionName) return result;

  const srcInfo = doc.ibSectionMap.get(sourceSectionName);
  const baseName = inferPartBaseName(sourceSectionName);
  const baseLower = baseName.toLowerCase();

  // 1. IB
  if (srcInfo?.primaryIb) {
    result.ib = srcInfo.primaryIb;
  }

  // 2. VB Resource (기존 copy vb0 선언이 있으면 우선 재사용)
  if (srcInfo?.existingCopyVb0) {
    result.vbResource = srcInfo.existingCopyVb0;
  } else if (baseName) {
    result.vbResource = `Resource${baseName}VB`;
  }

  // 3. vb3 기본값은 vb0와 동일
  result.vb3 = result.vbResource;

  // 4. vb1 (Texcoord) 추론
  for (const [secName, val] of doc.vb1BySection.entries()) {
    const clean = secName.replace(/^TextureOverride/i, '').toLowerCase();
    if (clean === `${baseLower}texcoord` || (baseLower && clean.includes(baseLower) && clean.includes('texcoord'))) {
      result.vb1 = val;
      break;
    }
  }
  if (!result.vb1 && baseLower) {
    const resMatch = doc.allResources.find(r => {
      const rl = r.toLowerCase();
      return rl.includes(baseLower) && rl.includes('texcoord');
    });
    if (resMatch) result.vb1 = resMatch;
  }

  // 5. vb2 (Blend) 추론
  for (const [secName, val] of doc.vb2BySection.entries()) {
    const clean = secName.replace(/^TextureOverride/i, '').toLowerCase();
    if (clean === `${baseLower}blend` || (baseLower && clean.includes(baseLower) && clean.includes('blend'))) {
      result.vb2 = val;
      break;
    }
  }
  if (!result.vb2 && baseLower) {
    const resMatch = doc.allResources.find(r => {
      const rl = r.toLowerCase();
      return rl.includes(baseLower) && rl.includes('blend');
    });
    if (resMatch) result.vb2 = resMatch;
  }

  return result;
}
