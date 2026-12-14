# 나루 · Naru 1.0

단일 Kubernetes 네임스페이스의 Deployment를 조회하고 변경을 검토하는 한국어 로컬 작업대입니다. 이름이나 이미지로 찾고, 준비된 복제본과 세대 정보를 확인한 뒤 설정을 비교하세요. 도구가 관리하는 범위 안에서는 새 배포, 버전 변경, 규모 조절, 직전 설정 복원과 삭제를 지원합니다.

## 연습부터 시작하기

배포용 ZIP을 받았다면 압축을 풀고 터미널에서 해당 플랫폼의 `Naru` 실행 파일을 실행합니다. Linux 예시는 `./Naru/Naru`입니다. 소스에서는 Python 3.12를 기준으로 다음 명령을 사용하세요.

```sh
python -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python -m app
```

시작하면 `http://127.0.0.1:8815`가 열립니다. 처음 열리는 탭에는 2분 동안 한 번 유효한 접속 코드가 전달됩니다. 직접 열었다면 터미널의 **나루 접속 키**를 입력하세요. **클러스터 토큰은 웹 화면에 입력하지 않습니다.** `--port 8850`으로 포트를 바꾸거나 `--no-browser`로 자동 열기를 끌 수 있습니다. 화면 공유 시 키가 보이지 않도록 주의하세요.

1. 연습 공간에서 **확인 필요** 필터를 눌러 `image-resizer`를 선택합니다.
2. **설정 변경**에서 복제본을 3개로 늘리고 **변경 검토**를 누릅니다. 이미지·복제본·포트·자원 차이를 보고 YAML을 저장할 수 있습니다.
3. **연습 공간에 적용**을 누른 후 약 6초 뒤 새로 고쳐 보세요. 자동 확인은 탭이 보일 때 15초 간격입니다.
4. **이전 설정 복원**으로 돌아가거나 **변경 기록**에서 시각과 설정을 확인합니다. CSV는 현재까지 불러온 항목을 저장합니다.
5. **잠그기**는 탭의 접속 정보를 지우고 서버 세션을 닫습니다. 프로그램은 터미널에서 Ctrl+C로 종료합니다.

연습 공간은 모의 상태만 바꿉니다. `registry.example.com/team/` 이미지도 예시입니다. 이미지 다운로드와 Pod 실행을 수행하지 않습니다. 시작 시 5가지 사례가 있으며 **연습 초기화**는 이 PC의 모의 배포를 원래 사례로 바꿉니다. 기록은 유지됩니다.

## 모드와 연결

| `NARU_MODE` | 작업 범위 |
| --- | --- |
| `demo` 기본 | 모의 네임스페이스 `sandbox`. 외부 설정과 kubeconfig를 읽지 않음 |
| `read` | 명시한 연결에서 Deployment 상태와 목록만 조회 |
| `apply` | 명시한 연결에서 검토 후 변경 가능. 전용 환경에서 검증을 마친 경우에만 선택 |

한 명의 운영자가 신뢰하는 자기 PC에서 사용하는 도구입니다. 보안 경계는 클러스터 관리자가 정하는 네임스페이스와 권한, 승인 정책입니다. 전용 네임스페이스의 워크로드를 만들 권한 자체가 강한 권한입니다. 다른 팀의 데이터나 비밀이 있는 환경과 분리하세요. [Kubernetes 권한 운영 지침](https://kubernetes.io/docs/concepts/security/rbac-good-practices/)을 검토하세요.

처음 연결할 때는 별도의 읽기 전용 계정으로 시작하세요. 아래 경로와 서버는 예시입니다. 설정 파일이나 키를 저장소에 넣지 마세요.

```sh
export NARU_MODE=read
export NARU_NAMESPACE=naru-team
export NARU_SERVER=https://cluster.example.com:6443
export NARU_CA_FILE="$HOME/.config/naru/cluster-ca.crt"
export NARU_TOKEN_FILE="$HOME/.config/naru/reader.token"
export NARU_IMAGES=registry.example.com/team/
python -m app
```

- `NARU_SERVER`에는 HTTPS 주소와 선택적 포트만 사용합니다. 지정한 CA로 인증서를 검사합니다. 토큰은 클러스터 요청마다 별도 파일에서 읽어 갱신된 값을 사용할 수 있습니다. 기본 kubeconfig, 외부 인증 명령과 시스템 프록시는 사용하지 않습니다.
- `NARU_NAMESPACE`는 한 곳만 지정합니다. `default` 및 `kube-`로 시작하는 이름은 사용할 수 없습니다. `examples/read-role.yaml`, `examples/role.yaml`은 관리자가 검토할 네임스페이스 Role 예시입니다. 사용자·서비스 계정 지정과 권한 부여를 자동 수행하지 않습니다. 적용 계정에 필요한 동작은 `apps/deployments`의 get, list, create, patch, delete입니다.
- `NARU_IMAGES`는 마지막 슬래시를 포함한 허용 레지스트리 경로 목록입니다. 여러 경로는 쉼표로 구분합니다. 실제 연결은 기본적으로 `@sha256:` 뒤에 64자리 소문자 16진수가 붙은 이미지만 허용합니다. 테스트 환경에서 `NARU_REQUIRE_DIGEST=0`을 설정하면 명시적 태그도 허용합니다. `latest`는 지원하지 않습니다. `NARU_MAX_REPLICAS`는 1~30이며 기본 상한은 12입니다. 0개로의 축소는 별도 확인을 받습니다.
- 비대화형 실행에는 `NARU_ACCESS_FILE`을 나루 전용 접속 키 파일 경로로 지정하세요. 예시는 `python -c "import secrets;print(secrets.token_urlsafe(32))"`로 생성한 임의 값입니다. 클러스터 토큰과 공유하지 마세요. 접근 권한을 해당 사용자로 한정하고 키를 바꾸면 프로그램을 다시 시작하세요. 브라우저 세션은 탭에 보관하고 최대 8시간 유지합니다.
- 운영 중인 서버에 직접 노출하거나 다중 사용자로 공유하지 마세요. 루프백, 단일 프로세스, 단일 작업자 기준입니다. 작업자의 브라우저 확장과 기기 접근 권한도 관리하세요. 인증서 자동 발급, 사용자별 역할, 외부 감사 보관을 제공하지 않습니다.

## 변경 기준

1. **상태 확인**을 먼저 합니다. 최신 세대를 아직 관측하지 못했으면 대기, 복제본 준비·가용·새 버전 수가 모두 최신 목표와 일치하면 정상입니다. 진행 제한 초과와 복제본 실패는 확인 필요 상태입니다. [Deployment 상태 정의](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/)를 참고하세요. ‘요청 수락’은 배포 완료를 뜻하지 않습니다.
2. **검토**할 때 생성과 수정은 서버 [dry-run](https://kubernetes.io/docs/reference/using-api/api-concepts/#dry-run)으로 검증합니다. 서버가 실행 설정을 변경하면 검토를 거절합니다. 삭제는 GET만 수행합니다. 삭제 권한과 정책의 최종 판단은 실제 요청 시점에 이뤄집니다.
3. **확인**은 검토한 동일 세션에서 3분 이내 한 번만 할 수 있습니다. 이름과 변경 전후를 확인합니다. 실제 변경, 0개로 축소 또는 삭제 시 `네임스페이스/이름`을 입력하세요. 수정은 JSON Patch로 UID와 resourceVersion을 다시 비교합니다. 삭제는 [대상 사전 조건](https://kubernetes.io/docs/reference/kubernetes-api/definitions/preconditions-v1-meta/)을 사용합니다. 상태 업데이트만으로도 버전이 바뀌면 다시 검토해야 합니다.
4. **기록**은 적용 요청을 보내기 전에 먼저 남깁니다. 거절, 결과 미확인, 요청 수락을 구분합니다. 연결이 끊겨 확인되지 않거나 ‘요청 기록’에 머물면 다른 관리 도구에서도 먼저 상태를 대조하세요. 자동 재시도하지 않습니다.
5. **이전 설정 복원**은 같은 UID의 마지막 변경 목표와 현재 설정이 일치하고 변경 전 기록이 있을 때 제공합니다. 이전 이미지, 크기, 포트와 복제본 수를 새 변경으로 다시 검토합니다. 삭제한 객체, 외부 데이터, 저장 장치와 서비스 트래픽은 복원하지 않습니다.

### 검토 취소와 적용 결과 확인

검토창의 취소, 닫기, Esc, 다시 편집은 서버에서 해당 검토를 폐기합니다. 다시 편집하면 입력값을 유지하고 다음 검토에 새 번호를 발급합니다. 잠그기는 그 세션의 남은 검토도 폐기합니다. 브라우저 강제 종료와 네트워크 단절 시에는 취소 요청이 도착하지 않을 수 있습니다. 원래의 3분 유효 시간이 지나면 사용할 수 없습니다.

취소가 확인되지 않으면 적용 버튼을 비활성화합니다. **취소 재시도**로 응답을 다시 확인할 수 있습니다. **창만 닫기**는 서버 취소를 보장하지 않습니다. 적용이 먼저 수락된 경우 취소로 되돌릴 수 없습니다. 대상과 변경 기록을 대조하고 필요한 경우 이전 설정 복원을 새로 검토하세요. 취소한 검토는 배포 변경 기록이나 복원 후보를 추가하지 않습니다.

## 실행 조건과 기록

나루가 구성한 단일 컨테이너 Deployment 형식만 변경합니다. 관리 라벨이 있어도 소유자 참조, 다른 Pod 설정, 추가 볼륨, 환경 변수, 일시 정지 등 허용 범위를 벗어나면 조회 전용입니다. 레이블은 소유권 인증 수단이 아닙니다. 다른 배포 도구, HPA 또는 GitOps가 제어하는 리소스와 섞지 마세요.

생성 대상은 1024~65535 TCP 포트, TCP 준비 검사, 비루트 실행, 읽기 전용 루트 파일 시스템, 기본 시스템 호출 필터와 서비스 계정 토큰 자동 마운트 해제를 사용합니다. [Pod 보안 기준](https://kubernetes.io/docs/concepts/security/pod-security-standards/)과 운영 이미지 요구 사항을 확인하세요. 업데이트는 최대 1개를 추가로 띄우므로 여유 자원이 필요합니다. Service, Ingress, 볼륨, 시크릿은 생성하지 않습니다. 이미지 풀 권한과 네트워크, 쿼터, 컨트롤러 동작은 운영 환경에서 별도 검증하세요.

| 크기 | CPU 요청 / 제한 | 메모리 요청 / 제한 |
| --- | --- | --- |
| 작게 | 100m / 300m | 128 / 256 MiB |
| 보통 | 250m / 750m | 256 / 512 MiB |
| 크게 | 500m / 1500m | 512 / 1024 MiB |

로컬 저장 위치는 `~/.naru/desk.sqlite3`입니다. 실행 전에 `NARU_HOME`으로 변경할 수 있습니다. 종료 후 이 파일을 백업하세요. 이미지를 포함한 변경 내역과 모의 배포는 로컬에 남습니다. 클러스터 원본 응답과 인증 키를 기록하지 않습니다. 서버 주소와 네임스페이스별로 기록을 분리합니다. 원격 조회는 50건씩, 최대 1,000개 배포를 지원합니다. 접근 권한을 회수하거나 서버 주소를 재사용할 때는 별도 작업 폴더를 쓰고 기존 기록의 보관 정책을 점검하세요.

## 로컬 API와 이전 클라이언트

정적 화면과 `GET /healthz` 이외에는 `Authorization: Bearer <나루 접속 키>`가 필요합니다. JSON은 8 KiB 이내입니다. 같은 요청을 자동 반복하지 마세요.

| 요청 | 의미 |
| --- | --- |
| `GET /api/desk` | 모드, 대상, 허용 범위와 상태 |
| `GET /api/deployments/{name}` | 현재 설정, 복원 후보, 기록과 명세 |
| `GET /api/journal?name=sample&before=100` | 두 조건 모두 선택 사항. 다음 페이지는 반환된 next 값 사용 |
| `POST /api/plans/create` | name, image 필수. replicas 기본 2, port 기본 8080, profile 기본 small |
| `POST /api/plans/update` | 위 다섯 값과 최신 version 모두 필요 |
| `POST /api/plans/rollback`, `POST /api/plans/delete` | name, version 필요 |
| `DELETE /api/plans/{ticket}` | 발급 세션에서 미사용 검토를 취소한다. 성공은 200과 `{"result":"cancelled"}`이다. 유효시간 내 최근 취소 최대 256건은 재확인할 수 있다. 이미 사용했거나 만료·확인 불가한 번호는 409다. |
| `POST /api/plans/{ticket}/apply` | 검토 결과의 대상 이름을 확인한 후 `{"phrase":"sandbox/sample"}`처럼 입력 |

`GET /list`와 `GET /status/{name}`은 인증 후 계속 사용할 수 있습니다. 최초 API 규칙에 따라 `/list`의 `replicas`는 목표 수, `/status/{name}`의 `replicas`는 관측된 실제 수입니다. 후자의 `desired`는 목표 수입니다. `/api/deployments/{name}`에서는 `item.replicas`가 목표 수, `item.actual`이 실제 수입니다. 과거의 즉시 변경 경로인 `POST /deploy`, `DELETE /delete/{name}`은 HTTP 410으로 종료합니다. 새 경로에서는 검토 결과의 변경 전후와 대상, 현재 상태를 사람이 확인한 후 적용하세요.

## 검사와 패키지 만들기

```sh
python -m unittest discover -s tests -v
npm ci
npx playwright install chromium
npm test
```

브라우저 검사는 Node.js 22, Python 가상환경 활성화를 기준으로 합니다. 설치된 Chrome은 `PLAYWRIGHT_CHANNEL=chrome npm test`로 사용합니다. `NARU_PYTHON`으로 Python 실행 경로를 바꿀 수 있고 `NARU_TEST_BINARY`로 빌드한 실행 파일을 검사할 수 있습니다. 다른 엔진은 해당 브라우저를 설치한 뒤 `NARU_BROWSER=firefox` 또는 `NARU_BROWSER=webkit`을 지정합니다. 브라우저 검사는 항상 임시 저장소의 연습 모드를 엽니다.

배포용 새 가상환경에서 `python -m pip install -r requirements-build.txt` 후 `python package.py`를 실행하세요. `dist/`에 현재 플랫폼용 ZIP을 만듭니다. 포함된 안내와 의존성 고지를 함께 보관하세요.

이번 검토 취소와 복원 검사는 모의 작업대에서 수행했습니다. 기존 1.0 검증에는 별도 로컬 Kubernetes 1.37 API 서버와 etcd도 사용했습니다. 읽기 전용 계정, 비저장 사전 검증, 복제본·이미지·자원 변경, 직전 설정 복원, 버전 불일치 거절, 삭제와 페이지 조회를 확인했습니다. API 서버만 가동한 검사로 실제 노드의 이미지 실행, 트래픽과 가용성은 다루지 않았습니다.
