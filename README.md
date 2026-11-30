# 🌿 그린메이커 자동화 봇 (Green Maker Auto Bot)

이 프로젝트는 [그린메이커(green-office.uk)](https://green-office.uk/) 커뮤니티 활동을 자동화하기 위한 도구입니다. GitHub Actions 스케줄에 따라 **평일 오전 6~11시 출석 가능 시간에 자동 출석체크**를, **평일 오전 8시경에는 물방울 뽑기(조건부 자동 응모)** 를, **금요일 오전 9시에는 동료 칭찬 포스팅**을 수행합니다. (월·수 포스팅은 현재 **비활성화** 상태입니다.)

---

## 🔎 한눈에 보기 (At a Glance)

이 프로젝트는 **① GitHub Actions 스케줄(트리거)** → **② 봇(`bot.js` + Playwright)** → **③ 그린메이커 사이트**로 이어지는 단순한 파이프라인입니다. 포스팅에 필요한 글감은 로컬 데이터 파일과 외부 API에서 가져오고, 실행이 실패하면 GitHub Issue가 자동으로 생성됩니다.

```mermaid
flowchart LR
    subgraph TRIGGER["⏰ 트리거 (GitHub Actions cron)"]
        A1["출석 워크플로우<br/>평일 01:07~09:17 KST 예약<br/>(06시 전 시작 시 대기)"]
        A2["포스팅 워크플로우<br/>금 09:00 KST 동료 칭찬<br/>(월·수는 비활성)"]
        A3["뽑기 워크플로우<br/>평일 08:07 KST 예약"]
    end

    subgraph SRC["📚 콘텐츠 소스"]
        Q["data/quotes.json<br/>(명언 100개)"]
        L["data/life-tips.json<br/>(생활정보 100개)"]
        C["data/coworkers.txt<br/>(동료 명단)"]
        LOT["data/lottery.json<br/>(응모 대상 물품)"]
        HOL["data/holidays.json<br/>(법정 공휴일)"]
        API["행복 명언 API<br/>(api.sobabear.com)"]
    end

    subgraph BOT["🤖 자동화 봇 (bot.js · Playwright Stealth)"]
        LOGIN["🔐 로그인"]
        ATT["✅ 출석체크"]
        POST["📝 자동 포스팅"]
        LOTTERY["🎯 물방울 뽑기<br/>(확률 10%↑ 조건부 응모)"]
        LOGIN --> ATT
        LOGIN --> POST
        LOGIN --> LOTTERY
    end

    SITE["🌿 green-office.uk"]
    ISSUE["🐙 GitHub Issue<br/>자동 생성"]

    A1 --> LOGIN
    A2 --> LOGIN
    A3 --> LOGIN
    Q --> POST
    L --> POST
    C --> POST
    API --> POST
    LOT --> LOTTERY
    HOL --> ATT
    HOL --> LOTTERY
    HOL --> POST
    ATT --> SITE
    POST --> SITE
    LOTTERY --> SITE
    BOT -. 실행 실패 시 .-> ISSUE
```

| 구성 요소 | 역할 | 관련 파일 |
|-----------|------|-----------|
| **트리거** | 정해진 시각에 봇을 실행하는 GitHub Actions 스케줄 (cron) | 활성: [`.github/workflows/auto-attendance.yml`](.github/workflows/auto-attendance.yml), [`.github/workflows/auto-lottery.yml`](.github/workflows/auto-lottery.yml), [`.github/workflows/auto-post-coworker-praise.yml`](.github/workflows/auto-post-coworker-praise.yml) / 비활성: `auto-post-proverb.yml.disable`, `auto-post-happy-message.yml.disable` |
| **봇 엔진** | Playwright(스텔스)로 로그인·출석·포스팅·뽑기를 수행하는 핵심 로직 | [`bot.js`](bot.js), [`index.js`](index.js) |
| **콘텐츠 소스** | 요일별 포스팅 글감 + 뽑기 응모 대상 + 출석·뽑기·포스팅 제외 공휴일 (명언·생활정보·동료 명단·응모 물품·공휴일·외부 API) | [`data/quotes.json`](data/quotes.json), [`data/life-tips.json`](data/life-tips.json), [`data/coworkers.txt`](data/coworkers.txt), [`data/lottery.json`](data/lottery.json), [`data/holidays.json`](data/holidays.json) |
| **대상 사이트** | 실제 활동이 반영되는 그린메이커 커뮤니티 | [green-office.uk](https://green-office.uk/) |
| **실패 알림** | 실행 실패 시 상세 로그를 담아 자동 생성되는 GitHub Issue | (워크플로우의 `failure()` 단계) |

---

## ✨ 주요 기능

- **자동 로그인**: 설정된 계정 정보를 사용하여 안전하게 접속합니다.
- **매일 자동 출석체크 (평일 06:00~11:00 KST)**: `출근 완료!` 옵션으로 자동 출석체크를 완료합니다. GitHub 예약 실행이 몇 시간씩 늦어져도 출석하도록 01:07부터 여러 번 예약하고, 06시 전에 시작되면 06시까지 기다렸다가 출석합니다. 11시까지 출석하지 못한 날은 **"출석 누락" 이슈로 알려 줍니다.** **법정 공휴일(대체공휴일·선거일 포함)에는 출석을 시도하지 않습니다.**
- **주간 자동 포스팅 (월·수·금 오전 9시) — 현재 금요일 동료 칭찬만 활성**: 요일별로 카테고리와 내용이 다른 글을 매주 자동으로 포스팅합니다. **법정 공휴일에는 포스팅하지 않습니다.**
- **물방울 뽑기 조건부 자동 응모 (평일 08:07 KST 예약)**: `data/lottery.json`에 등록한 물품의 **당첨확률이 10% 이상일 때만** 자동으로 응모(뽑기)합니다. 1회 응모마다 물방울 30개가 차감됩니다.

---

## 🎯 물방울 뽑기 자동 응모 방식

평일 **08:07(KST) 예약**으로 `/gacha` 페이지의 뽑기 카드를 확인하여, `data/lottery.json`에 등록한 물품 중 **현재 당첨확률이 기준(기본 10%) 이상**인 것만 자동으로 응모합니다. (관련 로직: [`bot.js`](bot.js)의 `handleLottery`, 스케줄: [`.github/workflows/auto-lottery.yml`](.github/workflows/auto-lottery.yml))

### 응모 대상 등록 (`data/lottery.json`)

```json
[
  { "name": "이지블루", "minProbability": 10 },
  { "name": "와인", "minProbability": 10 }
]
```

- **`name`**: 뽑기 카드에 표시되는 물품 이름(부분 일치). 예) `이지블루`, `와인`
- **`minProbability`** (선택): 이 물품을 응모할 최소 당첨확률(%). 생략하면 기본값 **10%** 가 적용됩니다.
- 문자열만 적어도 됩니다. 예) `"와인"` → 기본 임계값 10% 적용.

### 응모 판정 규칙

| 상태 | 조건 | 동작 |
|------|------|------|
| `eligible` | 당첨확률 ≥ 기준(%) **그리고** 재고 있음 | ✅ 응모 (물방울 −30) |
| `below_threshold` | 당첨확률 < 기준(%) | ⏭️ 건너뜀 |
| `out_of_stock` | 재고 0개 | ⏭️ 건너뜀 |
| `not_found` | 페이지에 해당 물품 카드 없음 | ⏭️ 건너뜀 |

> [!NOTE]
> - **뽑기 상품이 모두 소진**되어 페이지에 상품 카드가 하나도 없으면(페이지는 정상) **실패가 아니라 "현재 뽑기 상품이 없습니다"로 정상 종료**합니다. 카드가 늦게 뜰 수 있어 최대 15초 기다리며, 페이지 자체가 정상 표시되지 않으면(`LOTTERY_NO_CARDS`) 오류로 알립니다.
> - GitHub 예약 실행은 몇 시간씩 늦어질 수 있어, 과거 15:00 예약이 한밤중에 실행되던 문제를 피하려고 **오전 08:07**에 하루 1회만 예약합니다. (중복 응모로 물방울이 두 번 소모되지 않도록 1회만 예약)
> - 당첨확률은 카드의 대표 확률만 읽습니다. 예) `당첨확률: 4.66% (+2.93%p 보너스)` → **4.66%** 로 판정 (괄호 안 보너스 `%p`는 무시).
> - `오늘 남은 횟수`가 0이거나, 응모 중 **물방울 부족** 안내가 감지되면 즉시 중단합니다.
> - **법정 공휴일**(`data/holidays.json`)에는 로그인 전에 바로 종료하므로 응모하지 않고 물방울도 차감되지 않습니다.
> - 예시 화면 기준 `이지블루`의 당첨확률은 4.66%로 10% 미만이므로 응모되지 않으며, 확률이 10% 이상으로 오른 날에만 자동 응모됩니다.

---

## 🎄 시간의 방 선물 상자 게임 (수동 실행 전용)

[`시간의 방`](https://green-office.uk/time-room/3) 이벤트의 선물 상자 게임을 대신 플레이합니다. **자동 예약은 없고**, GitHub Actions의 [`Time Room Games`](.github/workflows/time-room-games.yml) 워크플로우를 **"Run workflow"로 직접 실행**할 때만 동작합니다. (push·예약으로는 실행되지 않습니다.)

| 입력 | 설명 |
|------|------|
| `game` | `memory`(기억의 조각) · `stopwatch`(초침 멈추기) · `numbers`(시간의 숫자판, 아래 주의) · `info`(화면·랭킹 확인만, 물방울 소모 없음) |
| `attempts` | 최대 도전 횟수. **재도전은 물방울 10개가 소모**되며, 이 횟수에서 반드시 멈춥니다. (안전 상한 10) |
| `target_rank` | 이 순위 이내가 되면 도전을 멈춥니다. 비우면 `attempts`만큼 실행합니다. |
| `stopwatch_offset_ms` | 초침 멈추기 보정값(ms). 비우면 기본값(-2ms) |
| `numbers_seconds` | 시간의 숫자판에서 숫자판이 나타난 뒤 마지막 터치까지 걸릴 목표 시간(초, 5~30). 비우면 **12.5초** |

- **기억의 조각**: 재도전 확인창과 "게임 시작"을 거쳐, 카드를 직접 뒤집어 **화면에 보인 그림만 기억해** 같은 쌍을 찾습니다. (보통 11~13회 시도, 약 6초)
- **초침 멈추기**: "멈추기" 버튼이 화면에 나타난 순간부터 정확히 10초 뒤에 멈춥니다. 사이트 시계는 시작 요청의 응답 후에 시작되어 클릭 시각 기준으로는 약 0.2~0.25초 어긋나기 때문입니다. (실제 결과: 오차 +1ms)
- 첫 도전은 무료이고("다시 입장하기"), 이후는 "재도전 💧10"입니다. 이미 시작 화면이 열려 있으면 물방울을 또 쓰지 않습니다.
- 실행이 끝나면 랭킹 탭에서 내 순위를 읽어 로그에 남깁니다. 1~3위의 점수는 사이트에서 잠겨 있어 순위만 확인합니다.

- **시간의 숫자판**: 1~25를 실제 마우스 클릭으로 **목표 시간(`numbers_seconds`, 기본 12.5초)에 걸쳐 일정 간격으로** 터치합니다. 점수는 13초까지 감점이 없고 이후 0.25초당 -1점(올림), 오답 1회당 -10점이므로 **13초 이내면 만점(1000점)**입니다. 실행 후 사이트가 표시한 소요 시간을 읽어 목표 범위 이내인지 로그로 확인합니다.

> [!WARNING]
> **`numbers_seconds`를 너무 작게 하면 0점이 됩니다.** 0.2초 만에 1~25를 모두 누른 기록이 사이트에서 **0점으로 처리**되었습니다(2026-11-30). 사람이 불가능한 속도의 기록을 사이트가 무효로 보는 것으로 추정되며, 5초 미만은 실행 자체를 거부합니다. 14.5초는 994점, 14.2초는 995점이었습니다(13초 초과분 감점).

---

## 📅 주간 자동 포스팅 방식

매주 **월·수·금 오전 9시(KST)** 에 포스팅이 실행되며, 요일마다 글의 출처와 "새로운 글을 가져오는 방식"이 다릅니다. (관련 로직: [`bot.js`](bot.js), 스케줄: `.github/workflows/auto-post-proverb.yml.disable`(월), `auto-post-happy-message.yml.disable`(수), [`auto-post-coworker-praise.yml`](.github/workflows/auto-post-coworker-praise.yml)(금))

> [!NOTE]
> 현재 **금요일 동료 칭찬만 활성**이고, 월요일 명언·수요일 행복 한마디는 **비활성화**(`.yml.disable`) 상태라 실행되지 않습니다. GitHub Actions는 `.yml`/`.yaml` 파일만 실행하므로, 다시 켜려면 원하는 파일 이름 끝의 `.disable`만 지우면 됩니다. (예: `auto-post-proverb.yml.disable` → `auto-post-proverb.yml`)

| 요일 | 카테고리 | 내용 | 출처 | 새 글을 가져오는 방식 | 중복 방지 |
|------|----------|------|------|----------------------|-----------|
| **월** | 긍정 문구 | 오늘의 명언 + 의미 해설 | 로컬 파일 (`data/quotes.json`) | 연중 **주차(week-of-year) 번호 % 목록 개수** 로 다음 명언을 순서대로 선택 (명언+저자+해설을 함께 게시) | ✅ **목록 한 바퀴까지 중복 없음** (현재 100개 → 약 100주 주기로 순환) |
| **수** | 긍정 문구 | 오늘의 행복 한마디 | 외부 API (`api.sobabear.com` 행복 명언) → 실패 시 로컬 `data/life-tips.json` 폴백 | API가 **날짜별로 바뀌는** 행복 명언 반환 (월요일 일반 명언과 "행복" 테마로 차별화). 실패 시 로컬 목록을 **주차 순환** | ⚠️ API는 **보장 안 됨**(이력 미기록) / 폴백 시 ✅ 한 바퀴까지 중복 없음 |
| **금** | 동료 칭찬 | ***님을 칭찬합니다. | 로컬 파일 (`data/coworkers.txt`) + 기준점 (`data/coworker-rotation.json`) | 기준일부터 **실제로 포스팅한 금요일(공휴일 제외) 수**만큼 목록을 순서대로 넘김 | ✅ **누락·중복 없음** — 공휴일 금요일에도, 해가 바뀌어도 아무도 건너뛰지 않음 (현재 16명 → 16회 포스팅마다 한 바퀴) |

> [!NOTE]
> - **수요일**은 외부 행복 명언 API를 우선 사용하고, API 장애 시 `data/life-tips.json`(주차 순환)으로 자동 폴백합니다. 폴백 목록을 늘리려면 `data/life-tips.json`에 `{ "title": "...", "content": "..." }` 항목을 추가하세요.
> - **월요일**은 `data/quotes.json`(명언+해설)을 주차 순환하므로 목록을 다 쓰기 전까지 중복이 없습니다. 명언을 추가하려면 `data/quotes.json`에 `{ "quote": "...", "author": "...", "profile": "...", "meaning": "..." }` 항목을 더 넣으면 순환 주기가 길어집니다.
> - **금요일**은 `data/coworkers.txt`를 **위에서부터 순서대로 한 명씩** 칭찬합니다. 순번은 `data/coworker-rotation.json`의 기준일·기준 동료부터 **공휴일이 아닌 금요일만** 세어 정하므로, **금요일이 공휴일이면 그 주 차례인 동료는 다음 금요일로 넘어가고 아무도 건너뛰지 않습니다.** 해가 바뀌어도 순번이 처음으로 돌아가지 않습니다.
>   ```json
>   { "anchorDate": "2026-10-30", "anchorName": "전희식" }
>   ```
>   "다음 칭찬을 특정 동료부터 다시 시작"하고 싶다면, `anchorDate`를 **직전 금요일**, `anchorName`을 **그 바로 앞 사람**으로 바꾸면 됩니다. 대상 동료를 늘리려면 `data/coworkers.txt`에 이름을 한 줄에 하나씩 추가하세요(추가한 자리에서 순번에 끼어듭니다).

---

## 🔁 동작 흐름 (Operation Flow)

봇은 크게 **출석체크**와 **자동 포스팅** 두 가지 시나리오로 동작합니다. 두 시나리오 모두 로그인으로 시작하며, 어느 단계에서든 실패하면 워크플로우의 `failure()` 단계가 실패 로그를 담아 GitHub Issue를 자동 생성합니다.

### 1) 출석체크 흐름 (평일 01:07~09:17 KST 예약, 출석은 06:00~11:00)

```mermaid
sequenceDiagram
    participant CRON as ⏰ GitHub Actions
    participant BOT as 🤖 bot.js
    participant SITE as 🌿 green-office.uk
    participant GH as 🐙 GitHub Issues

    Note over CRON: 오늘 출석 완료 기록(캐시)이 있으면 → 바로 종료
    CRON->>BOT: node index.js attendance
    Note over BOT: 사전 점검 (로그인 전)<br/>공휴일·주말 → 종료 / 06시 전 → 06:00까지 대기<br/>11시 이후 → 출석 누락(실패)
    BOT->>SITE: 로그인 (USER_ID / USER_PASSWORD)
    SITE-->>BOT: 로그인 성공
    BOT->>SITE: /attendance 페이지 이동
    alt 출석 가능 시간 (평일 06~11시)
        BOT->>SITE: 출석 옵션 선택 → "출석하기" 클릭
        SITE-->>BOT: 출석 완료
    else 시간 외 · 이미 출석함
        SITE-->>BOT: 거부 메시지 또는 "출석 완료" 감지 → 종료
    end
    BOT-->>CRON: 출석 완료 기록 → 캐시 저장 (같은 날 뒤이은 실행은 건너뜀)
    opt 실행 실패 · 출석 누락
        BOT->>GH: 실패 로그로 이슈 자동 생성 (출석 누락은 날짜별 1건)
    end
```

#### ⏰ GitHub 예약 실행 지연 대비

GitHub Actions의 예약 실행은 **정시 실행을 보장하지 않습니다.** 2026년 10~11월에는 06:17 예약이 09:30~10:00에야 시작되는 등 **3~9시간 지연**이 관측됐고, **2026-11-03에는 예약 4개가 모두 11:00 이후로 밀려 출석을 놓쳤습니다.** 그래서 다음과 같이 동작합니다.

| 상황 | 동작 |
|------|------|
| 06:00 전에 실행 시작 (01:07/03:07/05:07 예약이 제때 실행) | **06:00까지 기다렸다가** 출석 |
| 06:00~11:00에 실행 시작 | 바로 출석 |
| 오늘 이미 출석 완료 기록이 있음 | 브라우저를 띄우지 않고 바로 종료 (중복 출석 방지) |
| 11:00 이후에 실행 시작 & 오늘 출석 기록 없음 | **첫 감지 실행만 실패**로 처리하고 **"📅 YYYY-MM-DD 출석 누락" 이슈 생성** (날짜별 1건). 같은 날 뒤이어 시작되는 실행은 이미 알렸으므로 실패시키지 않고 **정상 종료** |
| 공휴일·주말 | 로그인 전에 바로 종료 |

> [!TIP]
> 실행이 겹치지 않도록 `concurrency`로 한 번에 하나씩만 실행하며, 06:00을 기다리는 동안 뒤이은 예약 실행은 대기했다가 출석 완료 기록을 보고 바로 끝납니다. 저장소가 public이라 대기 시간에 Actions 요금은 들지 않습니다.

#### 🗓️ 법정 공휴일에는 출석·뽑기·포스팅을 하지 않음 (`data/holidays.json`)

평일이라도 **법정 공휴일**(예: 7/17 제헌절, 10/9 한글날, 설·추석 연휴, **대체공휴일**, 선거일)에는 휴일이므로 **출석, 물방울 뽑기, 자동 포스팅을 모두** 시도하지 않습니다. 봇은 **브라우저를 띄우거나 로그인하기 전에** `data/holidays.json`을 확인해 바로 종료합니다. (정상 종료이므로 실패 이슈도 생성되지 않습니다.)

```json
{
  "2026-07-17": "제헌절",
  "2026-10-05": "개천절 대체 휴일",
  "2026-10-09": "한글날"
}
```

> [!IMPORTANT]
> - 현재 **2026·2027년** 공휴일이 등록되어 있습니다(Python [`holidays`](https://pypi.org/project/holidays/) 라이브러리 기준, 대체공휴일·선거일 포함).
> - 정부가 **임시공휴일**을 새로 지정하거나 **회사 지정 휴무일**이 있으면 `"YYYY-MM-DD": "이름"` 한 줄을 추가하세요.
> - 목록에 **해당 연도 데이터가 없으면** 실행 로그에 경고가 표시됩니다. 매년 말 다음 해 공휴일을 추가해 주세요.

### 2) 자동 포스팅 흐름 (월·수·금 09:00 KST)

요일에 따라 글감을 가져오는 **데이터 소스가 달라지는 것**이 핵심입니다.

```mermaid
sequenceDiagram
    participant CRON as ⏰ GitHub Actions
    participant BOT as 🤖 bot.js
    participant DATA as 📚 데이터 소스 / API
    participant SITE as 🌿 green-office.uk
    participant GH as 🐙 GitHub Issues

    CRON->>BOT: node index.js post
    Note over BOT: 사전 점검 (로그인 전)<br/>공휴일(data/holidays.json)이면 → 바로 종료
    BOT->>SITE: 로그인
    Note over BOT: KST 기준 요일 판별 (getDay)
    alt 월요일 — 긍정 문구
        BOT->>DATA: quotes.json 주차 순환 선택
        DATA-->>BOT: 명언 + 저자 + 의미 해설
    else 수요일 — 긍정 문구(행복)
        BOT->>DATA: 행복 명언 API 호출
        DATA-->>BOT: 성공 시 행복 명언
        DATA-->>BOT: 실패 시 life-tips.json 폴백(주차 순환)
    else 금요일 — 동료 칭찬
        BOT->>DATA: coworkers.txt 순번 선택<br/>(기준일부터 공휴일 아닌 금요일 수)
        DATA-->>BOT: 칭찬 대상 동료 이름
    end
    Note over BOT: 제목/내용 생성
    BOT->>SITE: 카테고리 선택 → 제목·내용 입력
    opt 금요일 (동료 칭찬)
        BOT->>SITE: "태그할 동료" 자동완성에서 동료 태그(필수)
    end
    BOT->>SITE: "등록하기" 클릭
    SITE-->>BOT: 등록 검증 (URL 변경 / 작성 폼 사라짐)
    opt 실행 실패
        BOT->>GH: 실패 로그로 이슈 자동 생성
    end
```

---

## 🛠 설치 및 로컬 실행 방법

로컬 환경(내 컴퓨터)에서 테스트하거나 실행하고 싶을 때 다음 단계를 따르세요.

### 1. 사전 요구 사항
- [Node.js](https://nodejs.org/) (v18 이상 권장) 가 설치되어 있어야 합니다.

### 2. 프로젝트 내려받기 및 의존성 설치
```bash
# 레포지토리 클론
git clone https://github.com/leemgs/my-auto-comment.git
cd my-auto-comment

# 필요한 패키지 설치
npm install

# Playwright 브라우저 엔진 설치
npx playwright install chromium
```

### 3. 환경 변수 설정
프로젝트 루트 디렉토리에 `.env` 파일을 만들고 로그인 정보를 입력합니다. ( `.env.example` 파일을 복사해서 사용하세요)

```bash
cp .env.example .env
```

`.env` 파일 내용 예시:
```env
USER_ID=your_id_here
USER_PASSWORD=your_password_here
SITE_URL=https://green-office.uk/
```

### 4. 실행 테스트
```bash
# 자동 출석체크 테스트
node index.js attendance

# 자동 포스팅 테스트
node index.js post

# 물방울 뽑기(조건부 자동 응모) 테스트
node index.js lottery
```

---

## 🤖 GitHub Actions로 자동화하기 (권장)

GitHub Actions를 설정하면 내 컴퓨터를 켜두지 않아도 매일 정해진 시간에 봇이 자동으로 실행됩니다.

### Step 1: 환경 변수(Secrets) 등록
GitHub 레포지토리 페이지에서 다음 설정을 수행합니다.
1. **Settings** 탭 클릭
2. 좌측 사이드바에서 **Secrets and variables > Actions** 클릭
3. **Secrets** 탭(기본값)인지 확인합니다. (Variables 탭이 아님을 주의하세요!)
4. **New repository secret** 버튼 클릭
5. 다음 두 항목을 각각 추가합니다:
   - 이름: `USER_ID` / 값: 본인의 그린메이커 아이디
   - 이름: `USER_PASSWORD` / 값: 본인의 그린메이커 비밀번호

> [!IMPORTANT]
> 반드시 **Secrets** 탭에 등록해야 합니다. **Variables** 탭에 등록할 경우 보안상 위험하며, 일부 워크플로우에서 인식되지 않을 수 있습니다.

### Step 2: 스케줄 확인
이미 다음 워크플로우 파일에 스케줄이 설정되어 있습니다. (활성 워크플로우는 `workflow_dispatch`로 수동 실행도 가능합니다.) **현재 자동 실행되는 것은 출석, 뽑기, 금요일 동료 칭찬입니다.**

| 워크플로우 | 실행 시각 (KST) | cron (UTC) | 동작 |
|-----------|-----------------|------------|------|
| [`auto-attendance.yml`](.github/workflows/auto-attendance.yml) | 평일 01:07/03:07/05:07/06:17/07:17/08:17/09:17 (출석은 06:00~11:00) | `7 16,18,20 * * 0-4`, `17 21~23 * * 0-4`, `17 0 * * 1-5` | 자동 출석체크 (06시 전 시작 시 대기, 누락 시 알림) |
| [`auto-lottery.yml`](.github/workflows/auto-lottery.yml) | 평일 오전 8시 (08:07) | `7 23 * * 0-4` | 물방울 뽑기 조건부 자동 응모 (당첨확률 10%↑) |
| `auto-post-proverb.yml.disable` ⛔ | (월 오전 9시) | `0 0 * * 1` | 명언 포스팅 — **비활성** |
| `auto-post-happy-message.yml.disable` ⛔ | (수 오전 9시) | `0 0 * * 3` | 행복 한마디 포스팅 — **비활성** |
| [`auto-post-coworker-praise.yml`](.github/workflows/auto-post-coworker-praise.yml) | 금 오전 9시 | `0 0 * * 5` | 동료 칭찬 포스팅 (공휴일 제외) |

---

## ⚠️ 주의 사항 및 면책 조항
- 이 봇은 학습 및 개인적인 편의를 위해 제작되었습니다.
- 커뮤니티 운영 정책을 준수해 주세요. 과도한 자동 활동은 계정 정지의 원인이 될 수 있습니다.
- 본 도구의 사용으로 인해 발생하는 모든 책임은 사용자에게 있습니다.

---

## 🤝 기여
기여 방법과 커밋 규칙(**DCO `Signed-off-by` 서명 필수**)은 [`CONTRIBUTING.md`](CONTRIBUTING.md)를 참고하세요.

---

## 📄 라이선스
MIT License
