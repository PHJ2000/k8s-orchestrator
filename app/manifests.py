"""만들 수 있는 단일 컨테이너 배포의 범위를 좁게 고정한다."""

from __future__ import annotations

from pydantic import ValidationError

from .schemas import PROFILE, DeployRequest, DeskError

MANAGED = "app.kubernetes.io/managed-by"
INSTANCE = "app.kubernetes.io/instance"
OWNER = "naru"
PROFILE_KEY = "naru-profile"


def policy(spec, settings):
    if spec.replicas > settings.cap:
        raise DeskError(
            "replicas", f"이 작업대는 최대 {settings.cap}개까지 허용합니다.", 422
        )
    if not spec.image.startswith(settings.allowed):
        raise DeskError("registry", "허용한 레지스트리 경로를 확인하세요.", 422)
    if settings.require_digest and "@sha256:" not in spec.image:
        raise DeskError(
            "digest", "이 환경은 sha256 다이제스트로 고정한 이미지만 받습니다.", 422
        )
    return spec


def manifest(spec: DeployRequest, ns: str):
    labels = {MANAGED: OWNER, INSTANCE: spec.name}
    cpu, mem, cmax, mmax = PROFILE[spec.profile]
    return {
        "apiVersion": "apps/v1",
        "kind": "Deployment",
        "metadata": {
            "name": spec.name,
            "namespace": ns,
            "labels": {**labels, PROFILE_KEY: spec.profile},
        },
        "spec": {
            "replicas": spec.replicas,
            "revisionHistoryLimit": 5,
            "progressDeadlineSeconds": 300,
            "selector": {"matchLabels": dict(labels)},
            "strategy": {
                "type": "RollingUpdate",
                "rollingUpdate": {"maxSurge": 1, "maxUnavailable": 0},
            },
            "template": {
                "metadata": {"labels": dict(labels)},
                "spec": {
                    "automountServiceAccountToken": False,
                    "enableServiceLinks": False,
                    "securityContext": {
                        "runAsNonRoot": True,
                        "seccompProfile": {"type": "RuntimeDefault"},
                    },
                    "containers": [
                        {
                            "name": spec.name,
                            "image": spec.image,
                            "imagePullPolicy": "IfNotPresent",
                            "ports": [
                                {
                                    "name": "app",
                                    "containerPort": spec.port,
                                    "protocol": "TCP",
                                }
                            ],
                            "readinessProbe": {
                                "tcpSocket": {"port": "app"},
                                "periodSeconds": 5,
                                "timeoutSeconds": 2,
                                "failureThreshold": 3,
                                "successThreshold": 1,
                            },
                            "resources": {
                                "requests": {"cpu": f"{cpu}m", "memory": f"{mem}Mi"},
                                "limits": {
                                    "cpu": f"{cmax}m",
                                    "memory": f"{mmax}Mi" if mmax != 1024 else "1Gi",
                                },
                            },
                            "securityContext": {
                                "readOnlyRootFilesystem": True,
                                "allowPrivilegeEscalation": False,
                                "capabilities": {"drop": ["ALL"]},
                            },
                        }
                    ],
                },
            },
        },
    }


def contract(raw, settings):
    """기존 배포나 명세 밖의 변경을 자동으로 인수하지 않는다."""
    try:
        meta = raw["metadata"]
        labels = meta["labels"]
        if (
            labels[MANAGED] != OWNER
            or meta.get("deletionTimestamp")
            or meta.get("ownerReferences")
        ):
            return None
        spec = raw["spec"]
        pod = spec["template"]["spec"]
        (container,) = pod["containers"]
        item = policy(
            DeployRequest(
                name=meta["name"],
                image=container["image"],
                replicas=spec["replicas"],
                port=container["ports"][0]["containerPort"],
                profile=labels[PROFILE_KEY],
            ),
            settings,
        )
        wanted = manifest(item, settings.namespace)
        if meta["namespace"] != settings.namespace or any(
            labels.get(k) != v for k, v in wanted["metadata"]["labels"].items()
        ):
            return None
        # API 서버가 기본으로 붙이는 값만 허용한다. 추가 컨테이너, 볼륨, 환경 변수 등은 조회 전용이다.
        normalized = pod.copy()
        for key, default in {
            "restartPolicy": "Always",
            "dnsPolicy": "ClusterFirst",
            "schedulerName": "default-scheduler",
            "terminationGracePeriodSeconds": 30,
            "serviceAccountName": "default",
            "serviceAccount": "default",
        }.items():
            if normalized.get(key) == default:
                normalized.pop(key)
        clean = container.copy()
        for key, default in {
            "terminationMessagePath": "/dev/termination-log",
            "terminationMessagePolicy": "File",
        }.items():
            if clean.get(key) == default:
                clean.pop(key)
        normalized["containers"] = [clean]
        expected = wanted["spec"]
        pod_meta = spec["template"]["metadata"]
        if pod_meta.get("labels") != expected["template"]["metadata"][
            "labels"
        ] or pod_meta.get("annotations"):
            return None
        if any(
            spec.get(k) != v for k, v in expected.items() if k != "template"
        ) or spec.get("paused"):
            return None
        return item if expected["template"]["spec"] == normalized else None
    except (
        KeyError,
        TypeError,
        ValueError,
        IndexError,
        AttributeError,
        ValidationError,
        DeskError,
    ):
        return None


def status(raw, settings):
    meta = raw["metadata"]
    spec = raw["spec"]
    info = raw.get("status") or {}
    desired = spec.get("replicas", 1)
    actual = info.get("replicas", 0) or 0
    ready = info.get("readyReplicas", 0) or 0
    available = info.get("availableReplicas", 0) or 0
    updated = info.get("updatedReplicas", 0) or 0
    generation = meta.get("generation", 1)
    observed = info.get("observedGeneration", 0) or 0
    fail = any(
        (
            c.get("type") == "Progressing"
            and c.get("status") == "False"
            and c.get("reason") == "ProgressDeadlineExceeded"
        )
        or (c.get("type") == "ReplicaFailure" and c.get("status") == "True")
        for c in info.get("conditions") or []
    )
    if meta.get("deletionTimestamp"):
        phase = "deleting"
    elif spec.get("paused"):
        phase = "paused"
    elif observed < generation:
        phase = "pending"
    elif fail:
        phase = "blocked"
    elif desired == 0 and actual == 0:
        phase = "stopped"
    elif (
        desired
        and updated == desired
        and actual == desired
        and available == desired
        and ready == desired
    ):
        phase = "ready"
    else:
        phase = "rolling"
    clean = contract(raw, settings)
    containers = spec.get("template", {}).get("spec", {}).get("containers", [])
    image = containers[0].get("image", "")[:340] if containers else ""
    return {
        "name": meta["name"],
        "replicas": desired,
        "available_replicas": available,
        "actual": actual,
        "ready": ready,
        "updated": updated,
        "phase": phase,
        "generation": generation,
        "observed": observed,
        "created": meta.get("creationTimestamp"),
        "version": meta["resourceVersion"],
        "image": image,
        "count": len(containers),
        "current": clean.model_dump() if clean else None,
    }


def changes(before, after, settings):
    """JSON Patch의 검증 연산으로 다른 세대나 재생성된 개체에 적용되지 않게 한다."""
    meta = before["metadata"]
    spec = manifest(after, settings.namespace)
    candidate = spec["spec"]["template"]["spec"]["containers"][0]
    old = before["spec"]["template"]["spec"]["containers"][0]
    root = "/spec/template/spec/containers/0/"
    ops = [
        {"op": "test", "path": "/metadata/" + k, "value": meta[k]}
        for k in ("uid", "resourceVersion")
    ]
    for path, was, now in [
        ("/spec/replicas", before["spec"]["replicas"], after.replicas),
        ("/metadata/labels/" + PROFILE_KEY, meta["labels"][PROFILE_KEY], after.profile),
        *((root + k, old[k], candidate[k]) for k in ("image", "ports", "resources")),
    ]:
        if was != now:
            ops.append({"op": "replace", "path": path, "value": now})
    return ops
