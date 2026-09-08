# pi-token-budget-local

Pi의 큰 정상 bash 출력을 복원 가능한 head/tail 발췌문으로 바꾸는 로컬 확장이다. 전체 토큰 사용 최적화 설명과 외부 확장 비교는 [한국어 가이드](TOKEN_OPTIMIZATION.ko.md)를 참고한다.

## 실행

검증 환경: Node.js 24.13.1, `@earendil-works/pi-coding-agent@0.85.1`. 해당 pi 버전의 Node 요구 사항은 `>=22.19.0`이다. 구형 `@mariozechner/pi-coding-agent`에 대한 검증은 수행하지 않았다.

```bash
cd /Users/hanchanghui/Documents/ai/pi-s
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm test
npm run smoke
```

검증은 모델 요청과 API 키 없이 실행한다. 라이브 pi 사용에는 기존에 설정한 공급사 인증이 필요하다.

현재 폴더에서 확장과 스킬을 임시 로드:

```bash
./node_modules/.bin/pi -e ./src/index.ts --skill ./skills/token-frugal
```

pi가 이미 설치된 다른 프로젝트에서는 절대 경로로 실행한다.

```bash
pi -e /Users/hanchanghui/Documents/ai/pi-s/src/index.ts \
  --skill /Users/hanchanghui/Documents/ai/pi-s/skills/token-frugal
```

지속적으로 쓰려면 대상 프로젝트에서 로컬 패키지를 등록한다.

```bash
pi install -l /Users/hanchanghui/Documents/ai/pi-s
```

설치 뒤 pi를 재시작하거나 `/reload`한다. 같은 확장을 패키지와 `-e`로 중복 로드하지 않는다. 이번 작업에서는 전역 설정이나 다른 프로젝트에 자동 설치하지 않았다.

Pi 안에서:

```text
/token-budget status
/token-budget off
/token-budget on
/skill:token-frugal src/network의 재시도 버그를 조사하고 수정해줘
```

기본값은 켜짐이다. `on`/`off`와 제거 바이트 통계는 확장 인스턴스 수명 동안만 유지된다. `/reload`·재시작하면 초기화된다. 세션 전환만으로 제거 통계를 초기화하지 않으며, 사용량 표시는 현재 세션 분기의 assistant usage만 합산한다. UI가 없는 환경에서 명령 출력을 제공할 때는 stderr를 사용해 JSON stdout을 오염시키지 않는다.

## 동작과 범위

```mermaid
flowchart TD
    A[bash tool_result] --> B{정상 출력·단일 일반 텍스트·read 사용 가능?}
    B -->|아니오| G[원래 출력 전달]
    B -->|예| C{6000바이트 초과?}
    C -->|아니오| G
    C -->|예| D{아카이브 예산 내 저장 성공?}
    D -->|아니오| G
    D -->|예| E[앞부분 + 생략 안내·복원 경로 + 뒷부분]
    E --> F[pi가 결과를 문맥과 세션에 기록]
```

- 발췌문 **전체**가 UTF-8 6000바이트 이하다. 한글·이모지 코드 포인트를 바이트 중간에서 잘라 깨뜨리지 않는다. 결합 문자·복합 이모지 전체의 시각적 단위 보존은 별도로 보장하지 않는다.
- `read`, `edit`, `write`, 실패 출력, 이미지, 여러 텍스트 블록, 추가 콘텐츠 메타데이터는 그대로 둔다. `read`라는 도구가 활성화되어 있어야 축약한다. 복원은 로컬 파일을 읽을 수 있는 도구 구성을 전제로 한다.
- 중간 내용은 생략된다. 의미 요약이나 실패 감지가 아니다. 중요한 근거가 가운데 있으면 아카이브를 확인해야 한다. 일반 파일은 `read`의 줄 단위 `offset`/`limit`, 매우 긴 한 줄은 `bash`의 범위 제한 검색·바이트 조회로 복원한다.
- 원문은 **확장이 받은 출력**이다. pi 기본 도구나 먼저 실행된 확장이 이미 잘랐거나 변환한 이전 원문까지 복원하지는 못한다. `details`, `usage`, `isError`, 호출 정보는 변경하지 않는다.
- 아카이브 폴더 0700, 파일 0600, UUID 파일명·배타적 생성(`wx`)을 사용한다. 저장에 실패하면 축약을 하지 않는다.
- 아카이브 예산은 1건 2MiB, 인스턴스 전체 64MiB다. 비동기 저장 전에 용량을 예약해 동시 요청에서도 한도를 적용한다. 저장 실패 파일 정리에 실패하면 예약량을 유지한다.
- 한도·저장 실패 시 원문을 전달하므로 **전체 세션 토큰의 강제 상한**은 아니다. 명령 수정, 과거 대화 pruning, 자동 compaction, 별도 모델 호출, 추가 LLM 도구 정의, 시스템 프롬프트 추가는 수행하지 않는다.

상수는 [src/core.ts](src/core.ts)의 `OUTPUT_BYTES`, `MAX_BYTES_PER_OUTPUT`, `MAX_ARCHIVE_BYTES`다. 작은 한도로 과도하게 줄이면 원문 재조회가 늘 수 있다. 값을 바꾼 경우 테스트 기준도 함께 검토한다.

## 저장 수명과 통계 해석

아카이브 위치는 `os.tmpdir()/pi-token-budget-<임의값>/`이며 종료 시 자동 삭제하지 않는다. `/token-budget status`로 경로를 확인할 수 있다. 운영체제가 임시 파일을 정리하거나 사용자가 삭제하면 과거 발췌문에서 원문 복원이 불가능하다. 오래 보존할 로그는 해당 아카이브를 별도 보관한다. 인스턴스별 한도이므로 재시작·재로드를 반복할 때 시스템 전체 누적 용량은 64MiB를 초과할 수 있다.

Pi 세션에는 축약된 결과가 저장된다. 이 구현에서 원문은 별도 파일에만 보관되므로, 세션 자체에 원문이 계속 남는 기록 pruning 확장과 저장 특성이 다르다. `off`는 미래 축약을 멈추며 기존 세션 내용을 자동 복원하지 않는다.

통계의 `processed`는 켜진 상태에서 복원 도구가 있고 콘텐츠 조건에 맞았던 bash 결과 수다. `clipped`, `bytesRemoved`, `archiveFailures`, `budgetSkips`는 확장 로드 이후의 집계다. 아카이브 재조회로 다시 들어간 내용이나 이후 요청에서 반복 재사용된 내용은 제거 바이트 수에 반영하지 않는다.

`input`, `output`, `cacheRead`, `cacheWrite`는 **현재 분기 assistant 메시지**의 공급사 보고 usage 합계다. 다른 분기·세션, 별도 요약 호출과 서브에이전트 비용을 합친 청구서가 아니다. 문맥 사용량이 아직 없으면 `unknown`을 표시한다. 캐시 비율의 분모는 `input + cacheRead + cacheWrite`다.

## 검수 결과

사용자는 `astra-light` 서브에이전트를 요청했으나 이 환경의 호출 가능 모델 목록에 없었다. 대체 모델 사용을 안내한 뒤 `gpt-6-astra` 서브에이전트가 `src/`, `tests/`를 작성했고, 부모 에이전트가 설계·문서·통합 검수와 수정 요청을 담당했다.

검수에서 여러 텍스트 블록을 구분 없이 합치는 문제를 발견해 단일 텍스트 블록으로 적용 범위를 제한했다. 긴 단일 행은 줄 기반 `read`만으로 필요한 구간을 읽기 어려울 수 있어 복원 안내에도 범위 검색·바이트 조회를 추가했다.

검증 완료:

- `npm run check`: 설치된 Pi 0.85.1 타입으로 컴파일 검증 통과.
- `npm test`: 8개 테스트 통과. UTF-8 한도, 예외 출력 보존, 정확한 복원·권한, 저장 실패, 동시 용량 제한, 불필요한 저장 방지, 명령 토글, usage 집계를 확인.
- `npm run smoke`: 실제 Pi 확장 로더·ExtensionRunner·스킬 로더 통과. 모델 레지스트리는 접근 시 실패하는 스텁으로 대체했으며 실제 추론 요청은 수행하지 않음.
- skill-creator 검증기: 스킬 frontmatter와 형식 검사 통과.

합성 출력 통합 시험:

| 입력 | 축약 전 | 축약 후 | 출력 바이트 감소 | 원문 복원 |
|---|---:|---:|---:|---|
| ASCII 로그 | 49,500 B | 6,000 B | 87.88% | 바이트 단위 일치 |
| 한글·이모지 로그 | 39,000 B | 5,999 B | 84.62% | 바이트 단위 일치 |

임시 경로 길이에 따라 Unicode 사례의 최종 바이트 수는 조금 달라질 수 있다. 6000바이트 상한은 동일하다. 이 시험은 텍스트 변환·복원을 검증한다. 실제 API 청구 토큰 절감률, 캐시 적중률, 코딩 작업 성공률 또는 모든 외부 확장과의 호환성을 검증한 것은 아니다.

## 파일

- [src/index.ts](src/index.ts): 이벤트 등록·명령·현재 분기 사용량.
- [src/core.ts](src/core.ts): UTF-8 발췌·아카이브·동시 저장 예산.
- [tests/token-budget.test.ts](tests/token-budget.test.ts): 회귀 검증.
- [scripts/smoke.ts](scripts/smoke.ts): 실제 pi 로더와 이벤트 처리 통합 시험.
- [skills/token-frugal/SKILL.md](skills/token-frugal/SKILL.md): 짧은 작업 지침.
- [examples/settings.json](examples/settings.json): 기존 설정에 병합할 예시.
