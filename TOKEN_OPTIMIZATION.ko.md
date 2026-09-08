# Pi 토큰 최적화 가이드

조사 기준: 2026-09-08. 구현·타입 검증 기준: `@earendil-works/pi-coding-agent@0.85.1`, Node.js 24.13.1. 기존 `@mariozechner/pi-coding-agent` 계열과 모든 버전에서의 호환성을 보장하지 않는다. 이 작업 폴더는 처음에 비어 있었고 pi 실행 파일·개인 세션 기록은 없었다. 따라서 아래는 공식 문서와 공개 구현을 근거로 한 권장안이며, 사용자의 실제 비용 원인을 실측한 결과는 아니다.

## 1. 총 토큰과 실제 비용을 구분한다

작업의 토큰 사용은 최종 답변뿐 아니라 각 모델 요청에 재전송되는 시스템 지침, 도구 정의, 대화와 도구 결과에 의해 늘어난다. 큰 로그 하나가 이후 여러 요청에서 반복 입력될 수 있다. 다만 캐시 읽기는 새 입력과 과금 방식이 다를 수 있다.

다음을 따로 기록한다.

| 지표 | 판단할 내용 |
|---|---|
| 새 입력 `input` | 새로 처리하는 문맥이 계속 커지는가 |
| 캐시 읽기 `cacheRead` | 긴 공통 문맥이 재사용되는가 |
| 캐시 쓰기 `cacheWrite` | 요약·도구 변경 등으로 캐시를 자주 다시 만드는가 |
| 출력 `output` | 장황한 응답이나 높은 추론 수준이 사용량을 늘리는가 |
| 모델 호출·재시도·서브에이전트 수 | 본 에이전트 외의 사용량을 빠뜨렸는가 |
| 작업 성공·수정 횟수·시간 | 절약 때문에 재작업이 늘었는가 |

Pi의 정규화된 usage 필드를 기준으로 입력 캐시 재사용 비율을 계산할 때는 `cacheRead / (input + cacheRead + cacheWrite)`로 구분한다. 개별 공급사의 원시 `input_tokens`를 같은 의미로 가정하면 중복 합산할 수 있다. 필드가 없으면 미확인으로 표시한다. 공급사 정규화 구현과 타입은 [pi-ai 소스](https://github.com/earendil-works/pi/tree/main/packages/ai)에서 확인할 수 있다.

비용을 비교할 때는 각 범주의 토큰 × 해당 단가에 요약·재시도·위임 호출을 더한다. 실제 청구 금액은 공급사의 사용 내역과 대조한다. 이 프로젝트의 `bytes removed`는 텍스트 출력에서 제거한 UTF-8 바이트 수이며 토큰 수나 청구 할인액이 아니다. 한국어·코드·JSON에 일괄적으로 `문자 수 / 4`를 적용해 정확한 절약률로 보고하지 않는다.

## 2. 설정을 바꾸기 전에 입력 생산량부터 줄인다

### 파일과 로그

파일 목록 → 심볼 검색 → 필요한 범위 읽기 순으로 탐색한다. 예:

```bash
rg --files src
rg -n 'retry|backoff' src/network
```

파일 위치를 찾았다면 pi의 `read`에 `offset`/`limit`를 지정한다. 이후 의존 관계와 오류가 요구하는 만큼 범위를 넓힌다. 저장소 전체, lockfile, 빌드 산출물, 성공 로그를 습관적으로 덤프하지 않는다. 테스트 출력이 크면 전체 로그를 파일에 남기고 종료 코드와 실패 구간을 읽는다. `head`로 잘린 출력만 보고 성공이라고 판단하지 않는다.

Pi의 기본 도구도 출력 절단을 수행한다. 따라서 추가 절단으로 얻는 이득은 **기본 절단 후** 출력에 대한 이득이다. [공식 출력 절단 코드](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/tools/truncate.ts)

### 지침·스킬·도구 정의

AGENTS.md에는 프로젝트의 실제 규칙과 필수 명령을 남기고, 상세 매뉴얼은 참조 문서로 옮긴다. Pi는 전역·상위·현재 디렉터리의 문맥 파일들을 모으므로 중복 지침이 누적될 수 있다. [공식 사용 문서](https://pi.dev/docs/latest)

Pi 스킬은 이름·설명이 발견 시점부터 문맥에 들어가고, 본문은 필요할 때 읽는다. 스킬 수백 개를 연결하거나 설명을 길게 쓰면 발견 비용도 커진다. 스킬 본문은 핵심 제약을 담고, 세부 자료는 필요한 것만 읽도록 연결한다. `--no-skills --skill <필요한 경로>`로 특정 작업의 스킬을 제한할 수 있다. `disable-model-invocation: true`는 자동 발견 목록에서 빼고 `/skill:이름`으로만 호출하려는 경우에 선택한다. 단순히 `enableSkillCommands: false`로 바꾸는 것은 스킬 문맥 제거와 다르다. [공식 스킬 문서](https://pi.dev/docs/latest/skills)

작업에 필요 없는 확장 도구도 제외한다. 예를 들어 검색 중심 분석에는 다음처럼 제한할 수 있다. 테스트·수정이 필요해지면 필요한 도구를 다시 허용한다. [공식 CLI 문서](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/README.md)

```bash
pi --tools read,grep,find,ls --thinking low
```

### 추론 수준과 작업 분할

일상적인 수정은 `low`로 시작해 보고, 설계·동시성 버그·보안 검토처럼 어려운 작업에는 올린다. 작은 모델이나 낮은 추론 수준이 재시도를 늘리면 총 사용량은 오를 수 있다. `hideThinkingBlock`은 UI에서 생각 블록을 숨기는 옵션이며 추론 비용을 줄이는 설정이 아니다. [공식 설정 문서](https://pi.dev/docs/latest/settings)

무관한 작업은 `/new`로 시작한다. 연속 작업은 결정 사항, 수정 파일, 테스트 결과, 미해결 과제를 짧게 인계한다. 위임할 때는 목표·담당 파일·제약·검증 기준·필요한 발견만 전달한다. 전체 대화 복제는 필요한 경우에 한한다. 서브에이전트는 부모 문맥을 줄일 수 있지만 전체 토큰 합계를 반드시 줄여 주는 것은 아니다.

작업 프롬프트 예:

```text
src/network의 재시도 버그를 고쳐줘.
먼저 호출 경로와 관련 테스트를 찾아 필요한 범위만 읽어.
전체 테스트 로그는 파일에 남기고 종료 코드와 실패 근거를 확인해.
변경 코드에 맞는 회귀 검증을 수행하고 결과·수정 파일·제약을 설명해.
```

## 3. Compaction은 작업 경계에 맞춘다

시작 예시는 [examples/settings.json](examples/settings.json)이다. 기존 `.pi/settings.json` 또는 `~/.pi/agent/settings.json`에 필요한 키를 병합한다. 자동으로 기존 설정을 덮어쓰는 파일은 아니다.

```json
{
  "defaultThinkingLevel": "low",
  "showCacheMissNotices": true,
  "compaction": {
    "enabled": true,
    "reserveTokens": 16384,
    "keepRecentTokens": 20000
  }
}
```

`keepRecentTokens`는 요약 뒤에 원문으로 유지할 최근 구간이다. 이 값은 전체 세션의 토큰 한도가 아니다. 문맥이 큰 작업에서 연속성을 확인하며 12000~16000 정도로 실험할 수 있지만, 그만큼 오래된 상세 내용은 요약에 의존한다. 위 예시는 기본 보존량을 유지한다.

자동 요약 조건은 대략 `contextTokens > contextWindow - reserveTokens`다. `reserveTokens`를 낮추면 더 늦게 요약될 수 있으므로 절약을 위한 만능 조정값으로 보면 안 된다. 200000 문맥 모델에서 기본 예시의 조건은 `contextTokens > 183616`이므로, 비용을 줄이려면 한계 도달 전에 작업 경계에서 수동 요약할 수도 있다.

```text
/compact 목표, 확정된 결정, 수정 파일, 테스트 결과, 미해결 문제를 보존해줘
```

요약은 자체 모델 호출 비용이 들고 일부 정보가 손실된다. 너무 자주 요약하면 요약 비용과 캐시 재구축 비용이 커진다. [공식 compaction 문서](https://pi.dev/docs/latest/compaction)

## 4. 찾아본 확장과 스킬

공식 문서·제작자 저장소·npm 메타데이터를 확인했다. 아래의 외부 확장들을 사용자 환경에 설치하거나 실제 과금 세션으로 평가하지는 않았다. 공개 설명에 나오는 절감률은 이 프로젝트의 검증 수치가 아니다.

| 후보 | 역할 | 적용 판단 |
|---|---|---|
| [pi-context-usage](https://github.com/championswimmer/pi-context-usage) | `/context`, `/context details`로 시스템·도구·대화 구성 표시 | 우선 진단용. 구성별 숫자 일부는 추정값이다 |
| [RTK의 Pi 확장](https://github.com/rtk-ai/rtk/blob/develop/hooks/pi/README.md) | bash 명령을 대응하는 `rtk` 명령으로 바꿔 출력 축소 | 지원 명령의 긴 로그가 많은 경우. RTK 바이너리가 필요하다 |
| [pi-context-prune](https://github.com/championswimmer/pi-context-prune) | 완료된 도구 출력을 요약하고 원문을 `context_tree_query`로 복원 | 긴 세션용. 기본 `agent-message` 또는 수동 경계부터 평가한다 |
| [pi-condense](https://github.com/jjuraszek/pi-condense) | 위 접근에 배치 선별·중복 처리·도구 체인 압축 등을 추가 | 더 많은 제어가 필요한 장기 작업. 요약 비용·지연도 포함해 측정한다 |
| [pi-skill-smart-read](https://github.com/YHM404/pi-skill-smart-read) | 큰 스킬을 목차·섹션 단위로 읽는 `skill_read` 추가 | 대형 스킬을 유지해야 할 때. 도구 정의와 매 턴 안내가 추가되고 필수 제약 누락 가능성도 평가해야 한다 |
| [gg-skills/pi](https://github.com/gg-skills/pi) | pi 설정·확장 개발을 위한 참조형 스킬 | 절약 엔진은 아니다. 2026-03-24 문서 스냅샷 기반이므로 최신 공식 문서 대조가 필요하다 |

권장 순서: 사용량 관찰 → 출력 생산량 감소 → 필요할 때 기록 요약. `pi-context-prune`와 `pi-condense`는 `/pruner` 및 복원 도구가 겹치므로 둘 중 하나를 선택하는 편이 명확하다. 짧은 스킬을 직접 관리할 수 있다면 먼저 본문·참조 문서를 정리하고, 이후 `pi-skill-smart-read`의 추가 비용 대비 이득을 평가한다.

설치 명령 예시(필요한 것만 선택):

```bash
pi install npm:pi-context-usage@1.0.2
pi install npm:pi-context-prune@1.4.0
```

`pi-context-prune` 대신 `pi-condense`를 선택하는 경우:

```bash
pi install npm:pi-condense@2.10.3
```

버전은 조사 시 npm 확인 값이며 pi 카탈로그는 조금 늦을 수 있다. 기존 pi 버전과 peer dependency를 확인한다. 설치 뒤 `/reload`, `/pruner status`, 필요하면 `/pruner on`을 사용한다. 요약 모델은 접근 가능한 모델 중 요구 정보를 정확히 보존하는 저비용 모델로 고른다. `every-turn` 모드는 자주 앞부분을 바꿔 캐시 손실을 일으킬 수 있어 일반 사용의 시작점으로 권하지 않는다. [prune 제작자 설명](https://github.com/championswimmer/pi-context-prune)

RTK 공식 Pi 통합 문서는 `rtk >= 0.23.0` 확인과 아래 명령을 제시한다. 문서가 `develop` 브랜치에 있으므로 설치된 릴리스의 `rtk init --help`로 지원 여부를 확인한다. [RTK Pi 통합](https://github.com/rtk-ai/rtk/blob/develop/hooks/pi/README.md)

```bash
rtk init --agent pi
rtk gain --history
```

직접 제공한 [token-frugal 스킬](skills/token-frugal/SKILL.md)은 검색 범위, 출력 재조회, 작업 인계 원칙을 담는다. 스킬은 모델의 행동을 유도하며 토큰 상한을 강제하지 않는다. 강제 출력 한도는 이 프로젝트의 TypeScript 확장이 담당한다.

## 5. 직접 구현한 확장의 선택

`tool_result` 이벤트에서 새 출력이 문맥에 들어가기 전에 한 번 줄인다. 매 요청의 `context` 이벤트에서 과거 결과를 계속 바꾸지 않는다. 원문 아카이브에 성공했을 때만 축약하며, 추가 LLM 호출·복원 도구 정의·시스템 프롬프트 주입은 없다. 선택 설치한 스킬의 발견 설명과 실제 축약 안내문은 문맥에 포함된다. [공식 이벤트 API](https://pi.dev/docs/latest/extensions)

기본 정책은 성공한 `bash`의 일반 텍스트에만 적용된다. 전체 파일 읽기나 실패 결과까지 무조건 줄이면 필요한 근거가 사라질 수 있어 `read`, 오류, 이미지, 알 수 없는 콘텐츠 메타데이터는 보존한다. 정상 bash 출력의 중간에도 중요한 정보가 있을 수 있으므로 안내문은 생략을 명시하며 필요하면 복원하도록 한다. 이는 의미 요약기가 아닌 head/tail 발췌기다.

전체 발췌문과 안내문을 합쳐 6000 UTF-8 바이트로 제한한다. 원문은 운영체제 임시 디렉터리에 0700 폴더·0600 파일로 보관한다. 1건 2MiB, 확장 인스턴스 전체 64MiB 예산을 넘거나 저장에 실패하면 원래 출력을 전달한다. 예산은 시스템 전체 누적 한도가 아니다. `/reload`·프로세스 재시작마다 새 인스턴스가 생기며 예전 아카이브가 자동 삭제되지 않는다.

원문 저장 후 축약 결과가 pi 세션에 기록된다. 따라서 이 구현에서 축약 전 전체 텍스트의 복원 원천은 **별도 아카이브**다. 운영체제가 임시 파일을 정리하면 오래된 세션의 원문을 다시 읽지 못할 수 있다. 장기간 세션 복원이 중요한 사용자는 이 프로토타입 대신 세션 기반 아카이브를 제공하는 기존 확장을 평가하거나, 향후 영속 저장·보존기간 기능을 추가해야 한다.

한도는 현재 도구 결과에만 적용된다. 6000 바이트 결과도 계속 쌓이며, 이미 쌓인 기록·추론 출력·시스템 프롬프트를 이 확장이 줄이지는 않는다. 캐시 적중이나 작업 품질 향상도 보장하지 않는다.

## 6. 적용 효과를 검증하는 방법

1. 같은 코드 상태·모델·추론 수준에서 대표 작업을 정한다: 짧은 수정, 로그가 큰 실패 분석, 긴 연속 작업.
2. 새 세션을 사용해 확장 켠 경우와 끈 경우를 비교한다. 한 번의 결과는 모델 변동성의 영향을 받으므로 절약률을 일반화하지 않는다.
3. 새 입력, 캐시 읽기/쓰기, 출력, 요약·위임 호출, 재시도, 완료 시간과 정확성을 함께 기록한다.
4. 아카이브 재조회가 잦으면 6000 바이트 한도가 지나치게 낮은지 확인하거나 관련 명령의 출력 생산 방식을 개선한다.
5. `/token-budget status`의 제거 바이트와 공급사 사용 기록의 변화는 따로 해석한다.

로컬 합성 출력 시험은 Unicode 처리·용량 제한·원문 복원과 같은 기계적 동작을 확인한다. 실제 토큰 절감률이나 코딩 성공률을 증명하지 않는다. 실행 방법과 검수 결과는 [README](README.md)에 기록한다.
