# 오늘의 가전·생활 특가 (coupang-deals)

쿠팡 파트너스 Open API로 매일 아침 자동 수집한 가전·디지털 / 생활용품 / 골드박스 / 워치리스트 특가를 보여주는 정적 웹 페이지입니다.
GitHub Pages 로 배포되며, GitHub Actions 가 매일 **08:05 KST** (UTC 23:05, 골드박스 07:30 갱신 이후) 데이터를 갱신합니다.

- 라이브: https://k-boss77.github.io/coupang-deals/
- 저장소: https://github.com/k-boss77/coupang-deals

> 이 페이지는 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.

## 구성

| 경로 | 설명 |
| --- | --- |
| `index.html` | 정적 페이지 (스타일 포함) |
| `app.js` | `data/catalog.json` 을 불러와 탭·검색·로켓/무료배송 필터·정렬·상세 모달·가격 추이 선 그래프 렌더링 |
| `data/catalog.json` | 웹앱이 읽는 오늘 데이터 + 상품별 누적 가격 이력 |
| `data/latest.json` | 오늘 수집 결과 JSON 다운로드 (catalog 와 동일 내용) |
| `data/latest.csv` | 오늘 수집 결과 CSV 다운로드 (엑셀 호환 UTF-8 BOM) |
| `data/history/YYYY-MM-DD.json` | 하루 1개 스냅샷 (자동 수집이 누적) |
| `scripts/daily_update.py` | 일일 수집·정제·이력 누적·출력 생성 스크립트 |
| `.github/workflows/daily-fetch.yml` | 매일 08:05 KST 자동 실행 + 수동 실행(workflow_dispatch) |

## 일일 수집 (`scripts/daily_update.py`)

- **하루 1회 총 10콜**, 호출 간 1.2초 간격, 재시도 루프 없음
  1. `products/bestcategories/1016?limit=100` (가전·디지털)
  2. `products/bestcategories/1014?limit=100` (생활용품)
  3. `products/goldbox` (골드박스)
  4. `products/search?keyword=…&limit=10` × 7 — 워치리스트 모델명 키워드
     - `한일의료기 탄소 전기요`, `넥소버 가습기`, `애니클리어 HOT3`, `비브르 V25000`, `아이룸 차이슨`, `리빙웰 에어프라이어`, `LG 그램 14`
- HTTP **401/403/429** 또는 인증/한도 rCode(`4004`, `4005`, `4290`) 이면 **즉시 중단**하고 기존 파일을 덮어쓰지 않은 채 실패 종료합니다.
- 카테고리 필터, `productId` 중복 제거(`srcs`·`kws` 병합).
- 이전에 워치리스트로 추적하던 상품이 오늘 검색에 없으면 `status: "미노출"`, `price: null` 로 기록합니다. 다른 상품 가격으로 채우지 않습니다.
- 환경변수 `COUPANG_ACCESS_KEY`, `COUPANG_SECRET_KEY` 는 GitHub Actions **Repository Secrets** 로 저장하며, 어떤 로그·파일에도 출력하지 않습니다.

## 표기 원칙

- 가격: `API 확인가 (쿠폰·카드할인 미포함)`
- 가격 이력: 관측 3회 미만이면 `이력 부족 (N일차)` 배지 — 살 때 지수 단정 금지 / 3회 이상이면 `최근 N일 관측 중 최저`·중앙값 표시 + 실제 수집 가격 선 그래프(SVG)
- 상단·하단에 쿠팡 파트너스 고지 문구 표시
- 상단 우측·푸터에 CSV / JSON 다운로드 버튼

## 로컬 확인

```sh
python3 -m http.server 8765 --directory .
# http://127.0.0.1:8765/
```

`COUPANG_ACCESS_KEY=… COUPANG_SECRET_KEY=… python3 scripts/daily_update.py` 로 수동 수집도 가능합니다. (오늘처럼 추가 호출을 피해야 할 때는 실행하지 마세요.)
