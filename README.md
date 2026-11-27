# Character Asset Manager (Marinara Engine 확장)

캐릭터 편집기의 **캐릭터 갤러리**에 `에셋` 탭을 추가하는 Marinara Engine Personal Extension입니다.
감정·상황별 이미지를 등록해 두면 AI가 채팅 중에 `[img:설명]`으로 맞는 이미지를 보여줍니다.

## 기능

| 기능 | 설명 |
| --- | --- |
| 에셋 탭 | 캐릭터 갤러리의 `Images` / `Videos` 옆에 `에셋` 탭이 생깁니다. |
| 감정/상황 에셋 (최대 200개) | 드래그 앤 드롭 / 클릭 업로드(다중 선택), 또는 기존 갤러리 이미지에서 선택. 각 에셋에 설명(예: `미소 짓는 서진`)을 붙입니다. |
| 에셋 자동 사용 | **켜짐**: AI가 장면에 맞는 이미지를 알아서 넣습니다. **꺼짐(수동 호출만 사용)**: 프롬프트에 직접 쓴 `[img:...]` 규칙대로만 넣습니다. |
| 자동 이름 붙이기 (토글) | 이름을 하나씩 넣지 않아도 어떤 감정인지 대신 적어줍니다. **분석만 (AI 없음)** 또는 **AI 비전 모델**(Marinara 연결에서 선택 가능) 중에서 고릅니다. 꺼져 있으면 의미 있는 파일 이름(`smile.png`)을 그대로 씁니다. 에셋마다 ✨ 버튼으로 다시 지을 수 있습니다. |
| 복사 버튼 | `[img:설명]` 호출 문구 / 이미지 마크다운(`![설명](card://self/gallery/…)`, 첫 메시지 등에 직접 넣기용) 복사. |

## 작동 방식

수작업 방식(갤러리 업로드 → 참조 복사 → 이미지마다 정규식 → 프롬프트 블록 → 채팅마다 스코프 정규식 설정)을 자동화합니다.

1. 이미지는 **캐릭터 갤러리**에 업로드됩니다. 그래서 캐릭터 카드를 내보내면 함께 따라갑니다.
2. 에셋 목록은 이 캐릭터에 연결된 **숨김 로어북** `🖼 에셋 · <캐릭터 이름>`의 상시(constant) 항목으로 프롬프트에 들어갑니다.
   항목에는 `[img:설명] → ![설명](card://self/gallery/<파일>)` 매핑표와 자동/수동 규칙이 들어 있습니다.
3. AI는 그 마크다운을 그대로 출력하고, Marinara가 `card://self/gallery/…`를 말하는 캐릭터의 갤러리 이미지로 표시합니다.
   정규식 스크립트나 채팅별 "Scoped Regex Scripts" 설정이 필요 없습니다.

에셋을 수정할 때마다 로어북 항목이 자동으로 갱신됩니다. 에셋이 0개면 항목은 꺼집니다.

## 설치

이 확장은 캐릭터 편집 화면에 탭을 넣어야 해서 **Full page access**(비샌드박스) 권한이 필요합니다.
코드를 직접 읽어보고 신뢰할 때만 설치하세요.

1. 서버 `.env`에 `ENABLE_EXTERNAL_EXTENSIONS=true`를 넣고 Marinara를 재시작합니다.
2. **Settings → Advanced → Danger Zone**에서 **Allow third-party extension imports**를 켭니다.
3. 이 저장소를 ZIP으로 받거나 클론한 뒤, **Settings → Addons → External Extensions → Import Extension Folder**로 폴더(`manifest.json`이 있는 곳)를 고릅니다.
4. 가져온 확장을 열어 코드를 확인하고 **Review and Run**으로 해시를 승인합니다.
5. 캐릭터를 열고 **캐릭터 갤러리 → 에셋** 탭을 사용합니다.

자세한 내용: Marinara 문서 `docs/extending/writing-personal-extensions.md`, `docs/extending/personal-extensions.md`.

## 자동 이름 붙이기

에셋 탭의 `자동 이름 붙이기`를 켜고 ⚙ 버튼에서 방식을 고릅니다.

### 분석만 (AI 없음) — 기본값

키나 모델 없이, 이미지에 이미 들어 있는 단서로 감정을 찾습니다.

- **원래 파일 이름**: `smile.png`, `angry_01.png`, `웃음_02.png`, `부끄.webp` …
- **이미지에 저장된 생성 프롬프트**: NovelAI(`Description`, `Comment`)·Stable Diffusion(`parameters`) PNG 메타데이터, Marinara로 생성한 이미지의 프롬프트
- 부정 프롬프트(NovelAI `uc`, SD `Negative prompt:`)는 무시합니다. 거기 적힌 감정은 이미지에 없는 감정이기 때문입니다.
- 결과 예: `미소 짓는 서진`, `화난 서진`, `얼굴 붉힌 서진`. 같은 설명이 이미 있으면 `… 2`를 붙입니다.
- 단서가 없으면(해시 같은 파일명, `IMG_2024…`, 스크린샷 등) 비워두고 `설명 필요` 표시를 띄웁니다.

인식하는 감정: 우는, 화난, 얼굴 붉힌, 크게 웃는, 미소 짓는, 슬픈, 놀란, 겁먹은, 당황한, 삐친, 의기양양한, 윙크하는, 생각에 잠긴, 잠든, 졸린, 지친, 설레는, 질린, 어리둥절한, 진지한, 무표정한.

### AI 비전 모델

이미지를 직접 보고 감정·상황을 적습니다. **OpenAI 호환** 엔드포인트를 씁니다.

- **Marinara 연결에서 불러오기**: Marinara에 저장한 연결을 고르면 엔드포인트와 모델이 채워집니다.
  Marinara는 보안상 확장에 API 키를 넘겨주지 않아서, **키는 직접 한 번 입력**해야 합니다(로컬 모델이면 비워도 됩니다).
- 프리셋:

| 프리셋 | 엔드포인트 | 기본 모델 |
| --- | --- | --- |
| OpenRouter | `https://openrouter.ai/api/v1` | `google/gemini-2.5-flash` |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4.1-mini` |
| 로컬 (Ollama) | `http://localhost:11434/v1` | `qwen2.5vl` |

- API 키는 이 확장의 저장소(Marinara 서버의 확장 저장소)에만 보관됩니다.
- 이미지는 640px로 줄여서 입력한 엔드포인트로만 전송됩니다.
- 실패하면 나중에 ✨ 버튼이나 `설명 없는 N개 자동으로 채우기`로 다시 시도할 수 있습니다.

## 수동 호출 예시

`에셋 자동 사용`을 끄면, 캐릭터 설명이나 출력 지침에 이런 규칙을 써 두었을 때만 이미지가 나옵니다.

```
## 이미지 규칙
- 서진이 웃을 때: [img:미소 짓는 서진]
- 생각에 잠길 때: [img:창밖을 바라보는 서진]
- 기본 상태: [img:기본 서진]
```

## 참고 / 한계

- 에셋에서 제거해도 갤러리 이미지는 지워지지 않습니다. 갤러리에서 이미지를 지우면 에셋에서도 자동으로 빠집니다.
- 그룹 채팅에서는 이 캐릭터가 말할 때만 이 캐릭터의 에셋이 표시됩니다 (`card://self`는 말하는 캐릭터의 갤러리를 가리킵니다).
- 에셋 하나당 프롬프트 토큰 약 30~50개가 듭니다.
- 에셋 설명·토글 상태는 확장 저장소에 저장됩니다(최대 약 1MB). 이미지 자체는 캐릭터 갤러리에 있습니다.
- 탭은 Marinara의 갤러리 탭 버튼(`Images`, `Videos`)을 찾아서 붙습니다. Marinara UI가 크게 바뀌면 업데이트가 필요할 수 있습니다.

## 파일

```
manifest.json   확장 매니페스트 (runtime: client, capabilities: full_page_access)
extension.js    탭 주입, 업로드, 로어북 동기화, AI 이름 붙이기
extension.css   에셋 탭 스타일 (Marinara 테마 변수 사용)
```
