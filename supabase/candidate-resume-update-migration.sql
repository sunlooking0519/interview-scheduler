-- 지원자 수정 화면에서 서버 전용 키로 이력서 URL을 갱신할 때 필요합니다.
-- 기존 데이터는 변경하지 않고 service_role에 해당 컬럼의 UPDATE 권한만 추가합니다.
begin;
grant update (resume_url) on scheduler.interviews to service_role;
commit;
