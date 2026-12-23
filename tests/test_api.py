"""클러스터 계정이나 인터넷 없이 수행한다."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import certifi
import httpx

from app.k8s_manager import Cluster
from app.main import create_app
from app.manifests import manifest
from app.schemas import DeployRequest, DeskError
from app.settings import Settings, random_key


class LocalHTTP(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.cfg = Settings(Path(self.folder.name), random_key())
        self.once = random_key()
        self.app = app = create_app(self.cfg, once=self.once)
        await self.enterAsyncContext(app.router.lifespan_context(app))
        self.client = await self.enterAsyncContext(
            httpx.AsyncClient(
                base_url="http://127.0.0.1:8815", transport=httpx.ASGITransport(app=app)
            )
        )
        self.headers = {"Authorization": "Bearer " + self.cfg.access}

    async def test_static(self):
        for path in [
            "/",
            "/assets/desk.css",
            "/assets/desk.js",
            "/assets/display.js",
            "/assets/deployments.js",
            "/assets/journal.js",
            "/assets/resources.js",
            "/assets/capacity.js",
            "/assets/plan-file.js",
            "/assets/naru.svg",
            "/healthz",
        ]:
            response = await self.client.get(path)
            self.assertEqual(response.status_code, 200)
            self.assertIn(
                "frame-ancestors 'none'", response.headers["content-security-policy"]
            )
            self.assertEqual(response.headers["cache-control"], "no-store")
            self.assertNotIn(self.cfg.access, response.text)
            if path.endswith(".js"):
                self.assertIn("javascript", response.headers["content-type"])
        self.assertEqual((await self.client.get("/assets/unknown")).status_code, 404)

    async def test_private_and_origin(self):
        for path in ["/list", "/status/catalog-api", "/api/desk", "/api/journal"]:
            self.assertEqual((await self.client.get(path)).status_code, 401)
            self.assertEqual(
                (await self.client.get(path, headers=self.headers)).status_code, 200
            )
        for header in [
            {"Origin": "http://localhost:5555"},
            {"Host": "other.invalid"},
            {"Sec-Fetch-Site": "cross-site"},
        ]:
            result = await self.client.get(
                "/api/desk", headers={**self.headers, **header}
            )
            self.assertEqual(result.status_code, 403)

    async def test_login_and_lock(self):
        token = {"Authorization": "Bearer " + self.once}
        r = await self.client.post("/api/session", headers=token)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(
            (await self.client.post("/api/session", headers=token)).status_code, 401
        )
        browser = {"Authorization": "Bearer " + r.json()["session"]}
        self.assertEqual(
            (await self.client.get("/api/desk", headers=browser)).status_code, 200
        )
        self.assertEqual(
            (await self.client.delete("/api/session", headers=browser)).status_code, 200
        )
        self.assertEqual(
            (await self.client.get("/api/desk", headers=browser)).status_code, 401
        )

    async def test_discard_is_private_and_does_not_touch_the_deployment(self):
        async def browser():
            res = await self.client.post("/api/session", headers=self.headers)
            return {"Authorization": "Bearer " + res.json()["session"]}

        a, b = await browser(), await browser()
        name = "catalog-api"
        status = "/status/" + name
        original = (await self.client.get(status, headers=a)).json()
        payload = {"name": name, "version": original["version"]}

        async def preview(headers):
            response = await self.client.post(
                "/api/plans/delete", headers=headers, json=payload
            )
            self.assertEqual(response.status_code, 200)
            return "/api/plans/" + response.json()["ticket"]

        url = await preview(a)
        self.assertEqual((await self.client.delete(url)).status_code, 401)
        self.assertEqual((await self.client.delete(url, headers=b)).status_code, 409)
        for _ in range(2):
            res = await self.client.delete(url, headers=a)
            self.assertEqual(res.json(), {"result": "cancelled"})
        res = await self.client.post(
            url + "/apply", headers=a, json={"phrase": "sandbox/" + name}
        )
        self.assertEqual(res.status_code, 409)
        self.assertEqual((await self.client.get(status, headers=a)).json()["version"], original["version"])
        self.assertEqual((await self.client.get("/api/journal", headers=a)).json()["events"], [])

        second_a, only_b = await preview(a), await preview(b)
        await self.client.delete("/api/session", headers=a)
        self.assertEqual(list(self.app.state.service.pending), [only_b.split("/")[-1]])
        self.assertEqual((await self.client.delete(second_a, headers=a)).status_code, 401)
        self.assertEqual((await self.client.delete(only_b, headers=b)).status_code, 200)
        self.assertEqual((await self.client.delete("/api/plans/bad", headers=b)).status_code, 422)

    async def test_sanitized_validation(self):
        path = "/api/plans/create"
        for value in [
            {"name": "x", "image": "PRIVATE_VALUE"},
            {
                "name": "x",
                "image": "registry.example.com/team/img:1",
                "additional": "PRIVATE_VALUE",
            },
        ]:
            r = await self.client.post(path, json=value, headers=self.headers)
            self.assertEqual(r.status_code, 422)
            self.assertNotIn("PRIVATE_VALUE", r.text)
        self.assertEqual(
            (
                await self.client.post(
                    path, json={"a": "x" * 9000}, headers=self.headers
                )
            ).status_code,
            413,
        )
        self.assertEqual(
            (
                await self.client.post(path, content=b"test", headers=self.headers)
            ).status_code,
            415,
        )

    async def test_legacy_count_contract_during_rollout(self):
        driver = self.app.state.service.driver
        row = driver.find("catalog-api")
        row["spec"]["replicas"] = 6
        row["status"]["replicas"] = 4
        row["status"]["availableReplicas"] = 3
        with (
            patch.object(driver, "find", return_value=row),
            patch.object(driver, "items", return_value=[row]),
        ):
            async def get(url):
                response = await self.client.get(url, headers=self.headers)
                self.assertEqual(response.status_code, 200)
                return response.json()

            listing = (await get("/list"))[0]
            legacy = await get("/status/catalog-api")
            modern = (await get("/api/deployments/catalog-api"))["item"]
            for entry in (listing, legacy, modern):
                self.assertEqual(entry["name"], "catalog-api")
                self.assertEqual(entry["available_replicas"], 3)
            self.assertEqual(listing["replicas"], 6)
            self.assertEqual(legacy["replicas"], 4)
            self.assertEqual(legacy["desired"], 6)
            self.assertEqual(modern["replicas"], 6)
            self.assertEqual(modern["actual"], 4)

    async def test_legacy_cannot_apply(self):
        self.assertEqual(
            (
                await self.client.post("/deploy", json={}, headers=self.headers)
            ).status_code,
            410,
        )
        self.assertEqual(
            (
                await self.client.delete("/delete/catalog-api", headers=self.headers)
            ).status_code,
            410,
        )

    async def test_plan_confirm_read_export(self):
        r = await self.client.post(
            "/api/plans/create",
            json={"name": "first", "image": "registry.example.com/team/my-app:2"},
            headers=self.headers,
        )
        plan = r.json()
        self.assertEqual(
            (await self.client.get("/status/first", headers=self.headers)).status_code,
            404,
        )
        path = "/api/plans/" + plan["ticket"] + "/apply"
        self.assertEqual(
            (
                await self.client.post(
                    path, json={"phrase": plan["phrase"]}, headers=self.headers
                )
            ).status_code,
            200,
        )
        self.assertEqual(
            (await self.client.delete("/api/plans/" + plan["ticket"], headers=self.headers)).status_code, 409
        )
        detail = (
            await self.client.get("/api/deployments/first", headers=self.headers)
        ).json()
        self.assertEqual(detail["item"]["phase"], "rolling")
        self.assertEqual(detail["history"][0]["result"], "accepted")
        self.assertEqual(
            (
                await self.client.post(
                    path, json={"phrase": plan["phrase"]}, headers=self.headers
                )
            ).status_code,
            409,
        )


class ClusterTransport(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.token = Path(folder.name) / "token"
        self.token.write_text(random_key())
        self.cfg = Settings(
            Path(folder.name),
            random_key(),
            "apply",
            "naru-team",
            "https://localhost:12345",
            self.token,
            Path(certifi.where()),
        )
        self.calls = []
        self.before = DeployRequest(
            name="checkout", image="registry.example.com/team/checkout:1"
        )
        self.after = self.before.model_copy(
            update={"replicas": 6, "image": "registry.example.com/team/checkout:2"}
        )
        self.plan = {
            "action": "update",
            "name": "checkout",
            "before": self.before.model_dump(),
            "after": self.after.model_dump(),
            "uid": "obj-1",
            "version": "v1",
        }
        self.doc = manifest(self.after, self.cfg.namespace)
        self.doc["metadata"].update({"uid": "obj-1", "resourceVersion": "v2"})
        self.code = 200

        def reply(req):
            self.calls.append(req)
            return httpx.Response(self.code, json=self.doc)

        self.driver = Cluster(self.cfg, httpx.MockTransport(reply))
        self.addCleanup(self.driver.close)

    def test_patch_preconditions_and_dry(self):
        self.driver.submit(self.plan, True)
        self.driver.submit(self.plan, False)
        dry, apply = self.calls
        self.assertEqual(dry.url.params.get("dryRun"), "All")
        self.assertNotIn("dryRun", apply.url.params)
        self.assertEqual(dry.content, apply.content)
        self.assertEqual(apply.method, "PATCH")
        self.assertEqual(apply.headers["content-type"], "application/json-patch+json")
        patch_ops = json.loads(apply.content)
        self.assertEqual(
            [(i["op"], i["path"]) for i in patch_ops[:2]],
            [("test", "/metadata/uid"), ("test", "/metadata/resourceVersion")],
        )
        self.assertEqual([i["value"] for i in patch_ops[:2]], ["obj-1", "v1"])

    def test_delete_must_not_send_at_preview(self):
        self.plan.update(action="delete", after=None)
        self.driver.submit(self.plan, True)
        self.assertEqual(len(self.calls), 0)
        self.driver.submit(self.plan, False)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.calls[0].method, "DELETE")
        self.assertEqual(
            json.loads(self.calls[0].content)["preconditions"],
            {"uid": "obj-1", "resourceVersion": "v1"},
        )

    def test_partial_response_and_permissions(self):
        self.doc = {"details": "private text"}
        for code in (401, 403, 409, 422, 429, 500):
            self.code = code
            with self.assertRaises(DeskError) as err:
                self.driver.find("checkout")
            self.assertNotIn("private text", str(err.exception))
        self.code = 404
        self.assertIsNone(self.driver.find("checkout"))
        self.code = 200
        with self.assertRaises(DeskError):
            self.driver.items()

    def test_scoped_paging(self):
        with patch.object(
            self.driver,
            "request",
            side_effect=[
                {"items": [self.doc], "metadata": {"continue": "next"}},
                {"items": [self.doc]},
            ],
        ) as req:
            self.assertEqual(len(self.driver.items()), 2)
            self.assertEqual(req.call_args.kwargs["params"]["continue"], "next")
        self.driver.find("checkout")
        self.assertEqual(
            self.calls[0].url.path,
            "/apis/apps/v1/namespaces/naru-team/deployments/checkout",
        )

    def test_rotated_token(self):
        self.driver.find("checkout")
        self.token.write_text(random_key())
        self.driver.find("checkout")
        self.assertNotEqual(
            self.calls[0].headers["authorization"],
            self.calls[1].headers["authorization"],
        )

    def test_no_retries_on_timeout(self):
        with (
            patch.object(
                self.driver.client,
                "stream",
                side_effect=httpx.ReadTimeout("not disclosed"),
            ) as send,
            self.assertRaises(DeskError) as err,
        ):
            self.driver.submit(self.plan, False)
        self.assertEqual(send.call_count, 1)
        self.assertEqual(err.exception.code, "unconfirmed")

    def test_connection_rejects_weak_settings(self):
        from dataclasses import replace

        for kwargs in [
            {"namespace": "kube-team"},
            {"namespace": "default"},
            {"server": "http://localhost:12345"},
            {"allowed": ("registry.example.com/",)},
            {"server": "https://localhost/path"},
        ]:
            with self.assertRaises(ValueError):
                replace(self.cfg, **kwargs)
