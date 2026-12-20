# 오늘의 가전·생활 특가 (coupang-deals)

쿠팡 파트너스 Open API로 매일 아침 자동 수집한 가전·디지털 / 생활용품 / 골드박스 / 워치리스트 특가를 보여주는 정적 웹 페이지입니다.
Vercel 정본으로 배포되며(GitHub Pages 미러도 같은 파일을 서빙), GitHub Actions 가 매일 **08:05 KST** (UTC 23:05, 골드박스 07:30 갱신 이후) 데이터를 갱신합니다.

- 라이브(Vercel, 정본): https://coupang-deals-iota.vercel.app/
- 저장소: https://github.com/k-boss77/coupang-deals
- 통계: GA4 속성 `coupang-deals` (측정 ID `G-4LZER8Q63T`, kodingi77@gmail.com 소유)

> 이 페이지는 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.

## 구성

| 경로 | 설명 |
| --- | --- |
| `index.html` | 정적 페이지 (스타일 포함) + GA4 gtag.js 스니펫 + canonical·og:url |
| `robots.txt` / `sitemap.xml` | SEO 기본 (Vercel 정본 주소 기준) |
| `app.js` | `data/catalog.json` 을 불러와 탭·검색·로켓/무료배송 필터·가격대 필터·정렬·상세 모달·가격 추이 선 그래프 렌더링 |
| `data/catalog.json` | 웹앱이 읽는 오늘 데이터 + 상품별 누적 가격 이력 |
| `data/latest.json` | 오늘 수집 결과 JSON 다운로드 (catalog 와 동일 내용) |
| `data/latest.csv` | 오늘 수집 결과 CSV 다운로드 (엑셀 호환 UTF-8 BOM) |
| `data/history/YYYY-MM-DD.json` | 하루 1개 스냅샷 (자동 수집이 누적) |
| `data/thumbs/{productId}.webp` | 상품 카드용 400px WebP 썸네일 (catalog 모든 item 의 `thumb` 경로, 175장 합계 약 1.4MB) |
| `data/thumbs/manifest.json` | 썸네일 원본 URL 해시·크기 기록 (변경 없으면 재다운로드 skip) |
| `scripts/daily_update.py` | 일일 수집·정제·이력 누적·썸네일 생성·출력 생성 스크립트 |
| `requirements.txt` | 워크플로 의존성 (`Pillow` — 400px WebP 변환용) |
| `.github/workflows/daily-fetch.yml` | 매일 08:05 KST 자동 실행 + 수동 실행(workflow_dispatch) |

## 일일 수집 (`scripts/daily_update.py`)

- **하루 1회 총 9콜**, 호출 간 1.2초 간격, 재시도 루프 없음
  1. `products/bestcategories/1016?limit=100` (가전·디지털)
  2. `products/bestcategories/1014?limit=100` (생활용품)
  3. `products/goldbox` (골드박스)
  4. `products/search?keyword=…&limit=10` × 6 — 워치리스트 모델명 키워드
     - `한일의료기 탄소 전기요`, `넥소버 가습기`, `애니클리어 HOT3`, `비브르 V25000`, `아이룸 차이슨`, `리빙웰 에어프라이어`
- 워치리스트 키워드는 **6개 모델명**만 씁니다. 노트북·카테고리 일반어(예: `노트북`)는 넣지 않습니다 — 같은 상품(productId)의 가격이 매일 안정적으로 쌓이도록 하기 위해서입니다.
- HTTP **401/403/429** 또는 인증/한도 rCode(`4004`, `4005`, `4290`) 이면 **즉시 중단**하고 기존 파일을 덮어쓰지 않은 채 실패 종료합니다.
- 카테고리 필터, `productId` 중복 제거(`srcs`·`kws` 병합).
- 이전에 워치리스트로 추적하던 상품이 오늘 검색에 없으면 `status: "미노출"`, `price: null` 로 기록합니다. 다른 상품 가격으로 채우지 않습니다.
- 환경변수 `COUPANG_ACCESS_KEY`, `COUPANG_SECRET_KEY` 는 GitHub Actions **Repository Secrets** 로 저장하며, 어떤 로그·파일에도 출력하지 않습니다.

## 이미지 썸네일 최적화

- 원본 상품 이미지(평균 300~500KB, 최대 3.5MB)는 그대로 두고, 카드에는 **400px WebP 썸네일**(평균 약 8KB)을 씁니다. `catalog.json` 각 item 에 `thumb`(상대 경로 `data/thumbs/{productId}.webp`)이 추가되며 원본 `image` URL 은 상세 모달·fallback 용으로 유지됩니다.
- `daily_update.py` 가 매일 수집 후 썸네일을 자동 생성합니다. 원본 URL 해시가 바뀐 상품만 새로 받고, `catalog` 에 없는 과거 썸네일은 지웁니다. 썸네일 생성이 실패한 상품은 `thumb` 없이 저장되어 화면이 원본 이미지로 자동 대체합니다.
- API 호출 없이 썸네일만 다시 만들기: `python3 scripts/daily_update.py --thumbs-only [--force]`
- 화면: 첫 화면 상위 12장은 `loading="eager"` + `fetchpriority="high"`, 나머지는 `loading="lazy"` + `decoding="async"`. 로딩 중에는 `.thumb` 스켈레톤(`#F3F6FB` ↔ `#E9EEF6`)이 보이고, 썸네일 실패 시 원본으로 1회 fallback 후 그래도 실패하면 `.noimg` 처리합니다.

## 화면

- 상단: 수집 기준 시각, 오늘 상품 수, 며칠차, 오늘 미노출 수. 데이터 로드 전에는 숫자 대신 `—` 로 표시합니다.
- 탭: 전체 / ⭐ 워치리스트 / ⚡ 골드박스 / 💻 가전·디지털 / 🧻 생활용품.
- 필터: 🚀 로켓배송 · 🆓 무료배송 · 가격대 `1만 이하` `1~3만` `3~10만` `10만 이상`(다중 선택).
- 정렬: 추천/순위순 · 가격 하락순 · 낮은 가격순 · 높은 가격순.
- 상세 모달: 가격 이력 배지, 가격 추이 SVG 선 그래프, 하단 고정 `쿠팡에서 가격 확인` 버튼.
- 다운로드(CSV·JSON·catalog.json)는 푸터에 있습니다.

## 표기 원칙

- 가격: `API 확인가 (쿠폰·카드할인 미포함)`
- 가격 이력: 관측 3회 미만이면 `가격 이력 수집 중 · N회 관측` — 살 때 지수 단정 금지 / 3회 이상이면 `최근 N회 관측 중 최저`·중앙값 표시 + 실제 수집 가격 선 그래프(SVG)
- 워치리스트 카드: 검색 결과 순위(`N위`)를 매기지 않고 `⭐ 워치리스트` + 수집 키워드 배지로만 표시합니다. 전체 탭에 같은 상품이 있어도 카드는 한 번만 나옵니다(중복 카드 없이 출처·키워드 병합).
- 상단 띠·푸터에 쿠팡 파트너스 고지 문구 표시

## GA4 측정

- `index.html` 의 gtag.js 스니펫(`G-4LZER8Q63T`)으로 페이지뷰·유입을 수집합니다.
- 상세 모달의 `쿠팡에서 가격 확인` 클릭 시 `outbound_coupang_click` 이벤트를 보냅니다:
  `item_name`, `item_category`, `item_price`, `link_url`, `item_id` (이벤트 범위 맞춤 측정기준으로 등록해 Looker Studio 통계판에서 상품명·클릭수를 봅니다).

## 로컬 확인

```sh
python3 -m http.server 8765 --directory .
# http://127.0.0.1:8765/
```

`COUPANG_ACCESS_KEY=… COUPANG_SECRET_KEY=… python3 scripts/daily_update.py` 로 수동 수집도 가능합니다. (오늘처럼 추가 호출을 피해야 할 때는 실행하지 마세요.)
