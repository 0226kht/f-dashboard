# f-dashboard
재무 대시보드

## Google Apps Script 예제 (ECOS 환율 수집기)

`gas/` 디렉터리는 한국은행 ECOS Open API를 활용해 환율 데이터를 수집하고 스프레드시트에 적재하는 Apps Script 예제 코드를 포함합니다.

- `config.gs` : 통계표 코드, 통화 매핑, 시트 설정 등 공통 상수 정의
- `Code.gs` : 기간별 환율 수집(`collectEcosRates`)과 로깅 등 핵심 로직
- `index.html` : 사용자 입력(조회 시작/종료일)과 Apps Script 백엔드 호출을 처리하는 프런트엔드

### 사용 방법 요약
1. Apps Script 편집기에서 `gas/` 폴더의 파일을 각각 추가합니다.
2. 아래 두 가지 중 편한 방법으로 ECOS 인증키를 설정합니다.
   - `gas/config.gs`의 `FX_CONFIG.API_KEY`에 직접 입력
   - 또는 `Script Properties`에 `ECOS_API_KEY`(또는 `FX_CONFIG.API_KEY_PROPERTY`에 지정한 이름) 저장
3. 스프레드시트에서 웹 앱을 배포한 뒤, 기간을 입력하고 **환율 조회** 버튼을 실행하면 해당 기간의 환율이 연도별 시트(`환율_YYYY`)에 누적됩니다.
4. 로그는 `_ECOS_LOG` 시트에 기록됩니다.

> 통화 코드 매핑은 ECOS 통계표 `731Y001` 기준이며, 100단위 제공 통화(JPY, ITL, ESP, IDR, VND 등)는 1단위 환율로 자동 변환됩니다. 위안 관련 항목은 `CNY`(중국 위안 본토), `CNH`(홍콩 위안)처럼 코드로 구분해 저장합니다.
