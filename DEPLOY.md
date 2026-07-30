# 🚀 Vercel 배포 가이드 (초보자용)

이 폴더는 **빌드가 필요 없는 순수 정적 사이트**입니다.
`index.html` 이 폴더 맨 위에 있으므로, Vercel에 폴더만 올리면 바로 URL이 생깁니다.

> 이미 준비된 것: `vercel.json`(정적 설정), `.gitignore`
> 필요 없는 것: npm 설치, 빌드 명령, 환경변수, 데이터베이스

---

## 방법 A — Vercel CLI (가장 빠름, 권장)

Node.js가 없으면 한 번만 설치하면 됩니다.

### A-1. Node.js 설치 (한 번만)

PowerShell을 열고:

```bash
winget install OpenJS.NodeJS.LTS
```

설치 후 **PowerShell 창을 닫고 새로 열어야** `node` 명령이 인식됩니다. 확인:

```bash
node --version
```

### A-2. 배포

이 폴더에서 아래 한 줄만 실행하세요.

```bash
npx vercel --cwd "C:\Users\정보화담당관실\Desktop\기후부html\climate-sim-lab"
```

처음 실행하면 이렇게 물어봅니다. 그냥 Enter로 넘어가도 됩니다.

| 질문 | 답 |
|---|---|
| `Set up and deploy?` | **Y** (Enter) |
| `Which scope?` | 본인 계정 선택 (Enter) |
| `Link to existing project?` | **N** |
| `What's your project's name?` | `climate-sim-lab` (Enter) |
| `In which directory is your code located?` | `./` (Enter) |
| `Want to modify these settings?` | **N** |

> 로그인이 안 되어 있으면 브라우저가 열리며 Vercel 로그인 화면이 나옵니다.
> 로그인은 **직접** 하세요 (비밀번호는 어디에도 붙여넣지 마세요).

끝나면 이런 URL이 출력됩니다 → 이게 미리보기 주소입니다.

```
https://climate-sim-lab-xxxxxx.vercel.app
```

### A-3. 정식(프로덕션) 주소로 올리기

```bash
npx vercel --prod --cwd "C:\Users\정보화담당관실\Desktop\기후부html\climate-sim-lab"
```

이러면 짧고 고정된 주소가 됩니다.

```
https://climate-sim-lab.vercel.app
```

### A-4. 나중에 코드를 고쳤을 때

같은 명령을 다시 실행하면 됩니다. 같은 URL에 덮어써집니다.

```bash
npx vercel --prod --cwd "C:\Users\정보화담당관실\Desktop\기후부html\climate-sim-lab"
```

---

## 방법 B — GitHub 연동 (Node.js 설치 없이)

Git은 이미 설치되어 있습니다. 코드를 GitHub에 올리고 Vercel이 자동으로 가져가는 방식입니다.
**장점**: 앞으로 `git push` 만 하면 자동 재배포됩니다.

### B-1. GitHub에서 빈 저장소 만들기

1. https://github.com/new 접속
2. Repository name: `climate-sim-lab`
3. **Public** 또는 Private 선택
4. README·gitignore·license는 **추가하지 마세요** (체크 해제)
5. `Create repository` 클릭
6. 나오는 주소를 복사 (예: `https://github.com/내아이디/climate-sim-lab.git`)

### B-2. 이 폴더를 올리기

PowerShell에서 (`내아이디` 부분만 본인 것으로 바꾸세요):

```bash
cd "C:\Users\정보화담당관실\Desktop\기후부html\climate-sim-lab"; git init; git add -A; git commit -m "기후에너지 시뮬레이션 랩 최초 커밋"; git branch -M main; git remote add origin https://github.com/내아이디/climate-sim-lab.git; git push -u origin main
```

> 처음 `git push` 할 때 브라우저 로그인 창이 뜹니다 (Git Credential Manager).
> GitHub 계정으로 **직접** 로그인하세요.

### B-3. Vercel에서 가져오기

1. https://vercel.com/new 접속 → GitHub 계정 연결
2. `climate-sim-lab` 저장소 옆 **Import** 클릭
3. Framework Preset: **Other** (자동 감지됨)
4. Build Command / Output Directory: **비워두기** (정적 사이트라 필요 없음)
5. **Deploy** 클릭

1분 안에 URL이 나옵니다.

---

## 배포 후 확인 체크리스트

브라우저에서 URL을 열고 확인하세요.

- [ ] 홈 화면에 **회전하는 3D 지구**가 보인다 (히어로 영역)
- [ ] 좌측 하단에 **시뮬레이터 14 / 라이브러리 11** 로 표시된다
- [ ] 카드를 아무거나 클릭 → 3D가 뜨고 우측 슬라이더를 움직이면 숫자가 바뀐다
- [ ] `🧮 계산식` 탭에 공식과 출처가 보인다
- [ ] F12 → Console 에 빨간 오류가 없다

### 3D가 안 보인다면?

| 증상 | 원인 | 해결 |
|---|---|---|
| 로딩 스피너에서 안 넘어감 | CDN 차단 (사내망·방화벽) | 다른 네트워크에서 시도 |
| "표시할 수 없습니다" | 라이브러리 로드 실패 | 새로고침(Ctrl+F5) |
| 화면이 검게만 보임 | GPU 가속 꺼짐 | 브라우저 설정 → 하드웨어 가속 켜기 |

이 사이트는 3D 라이브러리를 **CDN(jsDelivr·unpkg)에서** 불러옵니다.
따라서 방문자에게도 인터넷 연결이 필요합니다.

---

## 참고 — 왜 Claude가 직접 못 올렸나?

1. Vercel 커넥터 인증이 만료된 상태였습니다 (`/mcp` 에서 재연결 필요).
2. 재연결해도 이 프로젝트는 **약 583KB (토큰 약 15만)** 라서,
   파일 내용을 한 번의 요청에 담아 보내는 커넥터 방식으로는 한도를 초과합니다.

그래서 위 두 방법처럼 **사용자 PC에서 직접 업로드**하는 편이 확실하고 빠릅니다.
한 번 설정해두면 이후 업데이트는 명령 한 줄입니다.
