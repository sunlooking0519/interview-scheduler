# 업무 이관 내역

Supabase SQL Editor에서 기존 scheduler 스키마에 `supabase/work-transfer-history-migration.sql`을 적용합니다. 최고관리자는 강사 관리 → 이관 내역에서 최신순으로 결과를 조회합니다. 기존 학교 배정 이력은 별도로 유지되며 소급 등록하지 않습니다.

## 후속 이관 함수에서 기록하는 방법

- 로그인한 최고관리자의 요청을 처리하는 동일 소유자의 SECURITY DEFINER 함수에서만 `scheduler.record_work_transfer`를 호출합니다. 일반 클라이언트와 서비스 역할에는 직접 실행 권한이 없습니다.
- 호출 인자는 기존 담당자 UUID, 신규 담당자 UUID, 사유, 대상 JSON 배열, 선택 메모, 실패 코드, 재시도 원본 UUID 순입니다. 처리자는 auth.uid()에서 확인합니다.
- 서버가 실제 소유권과 인수자 자격을 검증하고 DB에서 대상 목록을 구성합니다. 각 항목에 entity_type (school, sales_organization, interview), entity_id 문자열, entity_name 표시명을 사용합니다. 면접은 지원자 개인정보 대신 예약 번호로 표시합니다.
- 한 건은 전부 성공하거나 전부 실패합니다. 성공 시 변경과 기록을 같은 트랜잭션에 넣습니다. 실패 시 PL/pgSQL 예외 블록에서 업무 변경을 롤백한 뒤 미리 확보한 대상 목록과 표준 실패 코드로 기록하고 오류 결과를 반환합니다. 예외를 다시 던지면 실패 기록도 롤백됩니다. 연결 종료 등 전체 트랜잭션 실패는 기록되지 않습니다.
- 재시도는 이전 실패 건의 담당자 쌍과 대상 집합이 같아야 합니다. 다른 담당자로 다시 이관하면 독립된 건으로 기록합니다. 이름은 당시 표시명이며 식별 기준은 UUID입니다.

## 로컬 회귀 검사

빈 일회용 PostgreSQL 데이터베이스에만 아래 순서로 실행합니다. 테스트 스크립트는 운영 환경에 적용하지 않습니다.

```sh
psql -X -v ON_ERROR_STOP=1 -d transfer_test \
  -f tests/work-transfer-fixture.sql \
  -f supabase/work-transfer-history-migration.sql \
  -f supabase/work-transfer-history-migration.sql \
  -f tests/work-transfer-history.sql
```

## 학교 이관

기존 학교 관리 및 상담 기능이 적용된 프로젝트에서 이관 이력 SQL 다음에 `supabase/school-work-transfer-migration.sql`을 적용합니다. 별도 테스트 파일은 운영에서 실행하지 않습니다. 강사 관리에서 활동중·휴직·퇴사 강사 카드의 학교 업무 이관을 열고 인수자, 학교, 사유를 선택한 다음 미리보기에서 확인합니다. 한 번에 최대 5,000곳이며 필터를 바꿔도 선택은 유지됩니다. 여러 강사에게 분배할 때는 인수자별로 나눠 실행합니다.

배정 충돌은 ASSIGNMENT_CHANGED, 배정 함수의 실행 실패는 ASSIGNMENT_FAILED로 기록됩니다. 권한 부족, 유효하지 않은 요청, 삭제된 학교는 기록 전에 거부합니다. 실패한 경우 현재 학교 배정을 확인하고 다시 선택하세요. 개별 학교 관리 메뉴의 기존 배정 작업은 기존 배정 이력에만 기록됩니다.

로컬 회귀 검사는 앞의 일회용 테스트 명령에 이어 동일 DB에서 school-management-migration.sql, school-follow-up-migration.sql, school-work-transfer-migration.sql, tests/school-work-transfer.sql 순으로 실행합니다.

## 영업기관 이관

기존 영업 워크스페이스와 업무 이관 이력 SQL이 적용된 프로젝트에 `supabase/sales-work-transfer-migration.sql`을 실행합니다. 마지막 결과의 sales_rpc가 비어 있지 않은지 확인합니다. 운영 SQL은 실제 이관을 실행하지 않습니다. 기존 삭제·엑셀 함수가 설치되어 있으면 소유자 확인을 현재 담당자 기준으로 바꿉니다. 알려진 버전과 다르면 전체 적용을 중단하므로 해당 함수 정의를 먼저 비교합니다. 이전 삭제·엑셀 SQL을 다시 설치한 경우 이 마이그레이션도 다시 적용합니다.

최고관리자는 강사 관리에서 원래 담당자의 영업기관 업무 이관을 펼쳐 지역, 영업 단계, 이름으로 검색합니다. 인수자별로 최대 5,000곳을 선택해 대상과 메모를 확인합니다. 같은 작업 중 담당자가 바뀌거나 인수자에게 공백·대소문자를 정규화한 같은 이름이 있으면 전부 취소됩니다. 중복 기관을 제외하고 다시 선택할 수 있습니다.

기관 ID는 그대로 유지되고 소속 워크스페이스만 바뀝니다. 연결된 연락처·명함·활동·제안서·미팅은 기존 기관을 따라갑니다. 새 담당자가 엑셀을 다시 내려받아 사용해야 합니다. 과거에 발급된 명함 이미지 서명 URL은 자체 만료 시간까지 유효할 수 있습니다. 개인 캘린더 인증은 이전하지 않습니다.

### 격리 DB 회귀 검사

운영과 분리된 빈 로컬 PostgreSQL에서 저장소 루트 기준으로 실행합니다.

```sh
psql -X -v ON_ERROR_STOP=1 -d sales_transfer_test \
  -f tests/work-transfer-fixture.sql -f tests/sales-transfer-fixture.sql \
  -f supabase/sales-management-migration.sql \
  -f supabase/migrations/20261025022333_sales_workflow.sql \
  -f supabase/migrations/20261025031207_sales_follow_up_queue.sql \
  -f supabase/sales-card-visit-details-migration.sql \
  -f supabase/sales-activity-edit-migration.sql \
  -f supabase/sales-follow-up-update-date-migration.sql \
  -f supabase/sales-manager-workspaces-migration.sql \
  -f supabase/sales-safe-delete-migration.sql -f supabase/sales-excel-import-migration.sql \
  -f supabase/work-transfer-history-migration.sql \
  -f supabase/sales-work-transfer-migration.sql \
  -f supabase/sales-work-transfer-migration.sql \
  -f tests/sales-work-transfer.sql
```
