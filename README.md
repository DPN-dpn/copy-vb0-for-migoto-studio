# copy-vb0-for-migoto-studio

Migoto Studio용 **Copy VB0 주입기** 플러그인입니다.

3DMigoto / XXMI(ZZMI 등) 모드 INI 파일에서 특정 파츠의 `drawindexed` 메쉬를 `copy vb0` 방식으로 다른 파츠 섹션으로 옮겨 출력하는 작업을 GUI로 손쉽게 관리할 수 있습니다.

## 주요 기능

- **기존 `copy vb0` 자동 감지**: 이미 `copy vb0`가 적용된 INI를 열면 기존 주입 블록과 `[Resource...VB]` / `= copy vb0` 구문을 자동으로 인식해 세트로 불러옵니다.
- **다중 세트 관리**: 여러 개의 `copy vb0` 주입 세트를 추가·수정·삭제할 수 있습니다.
- **조건문(`if / elif / else / endif`) 유지 이동**: 토글 조건문 안에 있는 `drawindexed`를 선택해 옮길 때 주석과 조건문 구조를 유지한 채 대상 섹션으로 이동하며, 원본 섹션의 빈 조건문은 안전하게 정리합니다.
- **텍스처 / SlotFix 설정 복사 옵션**: 체크 시 원본 IB 섹션의 ZZMI SlotFix(`Resource\ZZMI\...`, `run = CommandList\ZZMI\SetTextures`) 및 `ps-t*` 텍스처 바인딩 구문을 함께 복사해 주입합니다.
- **버퍼 리소스 자동 추론 & 수동 지정**: `vb0`, `ib`, `vb1`(Texcoord), `vb2`(Blend), `vb3`를 자동 추론하며, 이름 추론이 어려운 경우 직접 선택/입력할 수 있습니다.
- **메모리 편집 & 인라인 코드 비교 적용**: 모든 편집은 메모리에서 진행되며, **적용** 버튼을 누르면 Migoto Studio의 인라인 Diff 비교(`proposeChanges`)로 변경 내용을 직접 검토한 뒤 수락/취소할 수 있습니다.
