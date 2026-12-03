# 이력서 업로드 설정

배포 전에 Supabase SQL Editor에서 `supabase/resumes-migration.sql` 전체를 실행합니다. `scheduler.interviews.resume_url` nullable 컬럼과 Public `resumes` 버킷을 생성합니다. 기존 예약은 파일 없이 유지됩니다. 파일 첨부는 선택입니다.

초기 버전 SQL을 이미 실행했다면 아래 권한 쿼리를 추가로 실행하세요. 기존 관리자 인증 SQL은 컬럼별 INSERT 권한을 사용하므로 새 컬럼에도 권한이 필요합니다.

```sql
grant insert (resume_url) on scheduler.interviews to anon, authenticated;
```

버킷은 최대 5MB(5,242,880바이트), PDF·Word·JPG·PNG·WebP MIME 형식을 허용합니다. Storage의 프로젝트 전역 파일 크기 제한도 5MB 이상이어야 합니다. 이미 `resumes` 버킷이 있으면 Storage → Buckets → `resumes` → Edit bucket에서 허용 MIME 형식에 `image/jpeg`, `image/png`, `image/webp`를 추가하세요. 초기 설정 SQL을 다시 실행하는 경우에도 기존 파일은 유지되고 버킷 설정만 갱신됩니다. 공개 URL을 아는 사람은 로그인 없이 파일에 접근할 수 있습니다.

Vercel에는 기존 서버 환경 변수 `SUPABASE_SECRET_KEY`(또는 `SUPABASE_SERVICE_ROLE_KEY`)가 필요합니다. 프런트엔드에는 기존 public URL과 anon/publishable key만 사용합니다. 추가 패키지나 환경 변수는 필요하지 않습니다.

예약 확정 시 서버에서 제한된 업로드 URL을 발급하고 브라우저가 Supabase로 직접 파일을 전송합니다. 서버는 지원자 이름·전화번호에 연결된 서명 티켓을 검증하고 저장된 파일의 크기·내용 형식을 확인한 뒤 공개 URL을 예약에 저장합니다. 파일명은 무작위 UUID입니다. PDF와 DOC의 헤더, DOCX의 ZIP/word 디렉터리, JPG·PNG·WebP 파일 시그니처를 검사하며 악성코드 검사 기능은 포함하지 않습니다.

지원자는 `/application`에서 확정 상태의 예약에 연결된 이력서를 확인하고 새 파일을 등록하거나 교체할 수 있습니다. **지원서 제출**을 누르면 변경한 일정과 선택한 이력서를 저장하고 완료 모달을 표시합니다. 변경 사항이 없는 경우에도 기존 예약을 제출 완료로 안내합니다. 모달의 확인을 누르면 지원하기 로그인 화면으로 돌아갑니다. 새 파일의 형식·크기와 예약자의 이름·전화번호를 다시 확인한 뒤 예약에 연결하며, 저장이 완료된 후 이전 업로드 파일을 정리합니다. 수정 화면에서 저장하려면 [이력서 갱신 권한 SQL](../supabase/candidate-resume-update-migration.sql)을 실행해 서버 전용 `service_role`에 `resume_url` 컬럼의 UPDATE 권한을 부여해야 합니다. 취소·채용 상태의 예약에서는 이력서를 변경할 수 없습니다. 관리자는 예약 현황에서 이력서 미리보기 모달을 열고 PDF·이미지를 확인하거나 파일을 다운로드할 수 있습니다. Word 파일은 다운로드해서 확인합니다.

파일 업로드 후 예약 저장이 실패하면, 예약에서 참조되지 않는 새 파일을 삭제합니다. 이력서를 교체하면 새 URL을 예약에 저장한 다음 이전 파일을 삭제합니다. 삭제가 일시적으로 실패하거나 브라우저 종료·네트워크 단절로 저장 요청이 전달되지 않은 경우를 위해, Vercel Cron이 매일 `01:00 UTC`에 `resumes/uploads`를 검사합니다. 예약에서 참조하지 않고 업로드한 지 24시간이 지난 파일만 삭제하며, `CRON_SECRET`으로 실행을 제한합니다. 기존 캘린더 Cron과 같은 환경 변수를 사용하므로 추가 설정은 필요하지 않습니다.

취소 예약 자동 삭제를 사용하려면 운영 DB에 [취소 예약 보관 마이그레이션](../supabase/cancelled-interview-retention-migration.sql)을 적용합니다. 관리자·지원자 취소 모두 DB 트리거가 `cancelled_at`을 기록합니다. 기존 취소 예약은 실제 취소일을 알 수 없어 마이그레이션 적용일부터 30일을 셉니다. 매일 `00:30 UTC`에 서버 전용 Cron이 30일 지난 미채용 취소 예약을 삭제하고, 연결이 끊긴 이력서를 Storage에서 제거합니다. Google 일정 동기화 대기 작업이 남은 예약은 삭제하지 않으며 다음 실행에서 다시 확인합니다. 파일 제거 실패분은 매일 `01:00 UTC`에 실행하는 기존 파일 정리 작업이 재시도합니다. 채용·확정 예약은 대상이 아닙니다. `CRON_SECRET`과 Supabase 서버 키는 기존 Cron과 동일하게 사용합니다.

관리자 모바일 카드와 PC 표에 이력서 버튼이 표시됩니다. PDF와 이미지는 모달에서 미리 보고 Word는 모달에서 다운로드할 수 있습니다.

검증: PDF/DOC/DOCX/JPG/PNG/WebP 업로드 → 예약 저장 → 관리자 버튼 확인. 5MB 초과 및 허용하지 않은 형식은 차단되어야 합니다. 첨부 없이 예약 및 기존 예약 변경·취소도 확인하세요.

[Supabase 공개 URL 안내](https://supabase.com/docs/reference/javascript/file-buckets-getpublicurl), [파일 제한 설정](https://supabase.com/docs/guides/storage/uploads/file-limits).
