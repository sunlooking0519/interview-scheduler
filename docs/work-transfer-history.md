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

## 동명 영업기관 확인과 병합

5단계 웹 코드를 배포하기 전에 `supabase/sales-merge-migration.sql`을 적용합니다. 새 함수가 필요하므로 웹을 먼저 배포하면 영업기관 미리보기가 중단됩니다. 이 SQL 자체는 영업기관을 병합하지 않습니다.

미리보기는 인수자 작업공간에서 공백과 대소문자를 정규화한 이름이 같은 기관을 찾습니다. 일치 항목은 보류합니다. 다른 기관이면 동명 기관을 제외하거나 이름을 구분하여 다시 선택합니다. 같은 기관이면 양측 상세를 대조하고 유지할 영업 상태와 후속 일정을 각각 선택해 한 쌍만 확정합니다. 나머지 기관은 별도로 이관합니다.

인수자 기관 ID를 유지하고 양측의 기존 기관 정보를 접근 제한된 sales_merge_archive에 보관합니다. 인계자 기관의 연결 자료를 이동한 뒤 원래 기관 행을 삭제합니다. 인계자 기관의 이전 상세 링크는 더 이상 유효하지 않습니다. 기존 활동 변경 이력 트리거가 기관 변경도 기록합니다. 추가 종속 테이블이 발견되면 취소하고 실패 이력을 남깁니다. 화면에서 병합을 되돌릴 수 없습니다.

격리 DB 테스트는 앞 절의 영업 이관 테스트 직후 같은 DB에 `supabase/sales-merge-migration.sql`과 `tests/sales-merge.sql`을 차례로 실행합니다.

## 이관 후 검증

5단계 SQL 뒤에 `supabase/transfer-verification-migration.sql`을 적용합니다. 최고관리자가 이관 내역에서 완료 건을 열면 현재 담당자가 인수자와 같은지, 계정이 활동 중인지 확인합니다. 병합은 인수자에게 남긴 기관을 기준으로 집계합니다. 이후 재배정이나 추가 병합으로 결과가 달라질 수 있으므로 최초 처리 결과와 현재 상태를 별도로 표시합니다. 삭제되었거나 다른 기관에 흡수된 대상은 대상 없음으로 표시될 수 있습니다.

기존 학교 조회 정책에 현재 계정의 역할과 정지 여부 검사를 추가하고, 학교 기록 변경 시에도 사용자 상태를 검사합니다. 이 검사는 이미 발행된 명함 이미지 서명 URL을 만료시키지는 않습니다.

학교·영업·병합·현재 배정 및 만료 전 토큰 검사는 빈 일회용 로컬 DB에서만 실행합니다.

```sh
psql -X -v ON_ERROR_STOP=1 -d transfer_test -f tests/transfer-scenarios.sql
```

## 예정 면접 이관

6단계와 강사별 면접 기능 적용 후 `supabase/interview-work-transfer-migration.sql`을 적용합니다. 기존 담당자의 강사 카드에서 **예정 면접 이관**을 펼쳐 활동 중인 인수자를 선택합니다. 한국 시간으로 아직 시작하지 않은 확정 예약 중 채용되지 않은 건만 표시합니다. 인수자가 같은 시간대를 열지 않았거나 이미 예약이 있으면 선택할 수 없습니다. 미개방 시간은 인수자가 면접 관리에서 직접 연 뒤 시간표를 다시 확인합니다.

한 번에 최대 1,000건을 선택합니다. 확정 시 서버에서 기존 담당자, 예약 일시, 채용·취소 여부와 인수자의 시간을 다시 검사합니다. 선택한 한 건이라도 충돌하면 전부 취소합니다. 예약 번호와 첨부 이력서 경로, 지원자 정보는 그대로 두고 담당자만 바꿉니다. 이관 상세에는 예약 번호와 일시를 남기며 자동 알림은 발송하지 않습니다. 기존 담당자가 활동 중이면 기존에 열린 시간이 비어 다시 예약될 수 있습니다. 개별 강사의 시간표와 개인 캘린더 설정은 이전하지 않습니다.

## 강사별 실적

7단계 예정 면접 이관 적용 후 `supabase/instructor-performance-migration.sql`을 실행합니다. 관리자는 강사관리에서 **강사별 실적**을 열어 전체 또는 개인 실적을 한국 시간 기준으로 조회할 수 있습니다.

- 학교 상담, 영업기관 등록, 영업 활동, 채용은 기록에 남은 작성자 또는 처리자에게 집계합니다. 병합된 원본 기관의 등록 실적은 보관된 병합 기록에서 복원합니다. 삭제된 학교 상담과 자동 상태 변경 내역은 제외합니다.
- 명함 등록과 영업 성사는 추적 시작 이후 기록만 집계합니다. 과거 처리자가 없는 기록은 현재 담당자에게 소급하지 않습니다.
- 인계와 인수는 완료된 이관의 항목 수입니다. 현재 담당 학교, 영업기관, 예정 면접은 선택한 기간과 관계없이 조회 시점 기준입니다.

위의 격리 DB 회귀 테스트에 실적 집계와 접근 권한 검증도 포함됩니다.
