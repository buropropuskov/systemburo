"""Точечная проверка первичных текстов и реакции на изменения."""
import importlib.util
import json
import shutil
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("gen-third-party-notices.py")
spec = importlib.util.spec_from_file_location("notices", SCRIPT)
notices = importlib.util.module_from_spec(spec)
spec.loader.exec_module(notices)


class NoticesTest(unittest.TestCase):
    def setUp(self):
        original = notices.REPO_ROOT
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.addCleanup(setattr, notices, "REPO_ROOT", original)
        notices.REPO_ROOT = self.root
        policy = "scripts/notices-reviewed.json"
        data = json.loads((original / policy).read_text(encoding="utf-8"))
        for path in [policy, "scripts/fsevents-2.3.3.LICENSE", *data["files"]]:
            dest = self.root / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(original / path, dest)
        self.supplements = self.root / "scripts/npm-materials.json"
        self.supplements.write_bytes(b"{}")
        self.lock = self.root / "frontend/package-lock.json"
        packages = json.loads((original / "frontend/package-lock.json").read_text(encoding="utf-8"))["packages"]
        self.packages = packages
        self.fsevents = packages["node_modules/fsevents"]
        selected = {}
        for name, rule in data["packages"].items():
            key = "node_modules/" + name
            selected[key] = packages[key]
            for filename in ["package.json", *rule["sha256"]]:
                target = self.root / "frontend" / key / filename
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(original / "frontend" / key / filename, target)
        self.lock.write_text(json.dumps({"packages": selected}), encoding="utf-8")

    def test_render(self):
        npm, platform = notices.collect_npm()
        result = notices.render(npm, platform, [])
        self.assertEqual(result, notices.render(*notices.collect_npm(), []))
        for expected in ["(MIT OR GPL-3.0-or-later) | MIT | Copyright",
                         "(MPL-2.0 OR Apache-2.0) | Apache-2.0 | (c) Cure53",
                         "The Roboto Project Authors", "The Montserrat.Git Project Authors",
                         "Bitstream Vera Fonts Copyright", "Arev Fonts Copyright",
                         "Mozilla Public License Version 2.0", "JSZip is dual licensed"]:
            self.assertIn(expected, result)
        self.assertNotIn("PT Sans", result)
        self.assertNotIn("## 2. Условия, требующие", result)

    def test_changed_lock(self):
        data = json.loads(self.lock.read_text(encoding="utf-8"))
        for key in ["version", "license", "integrity"]:
            with self.subTest(key=key):
                entry = data["packages"]["node_modules/jszip"]
                old = entry[key]
                entry[key] = "changed"
                self.lock.write_text(json.dumps(data), encoding="utf-8")
                with self.assertRaises(SystemExit):
                    notices.collect_npm()
                entry[key] = old

    def test_changed_materials(self):
        for name in ["frontend/node_modules/dompurify/LICENSE", "frontend/node_modules/jszip/NOTICE",
                     "frontend/node_modules/pdfmake/build/vfs_fonts.js", "internal/export/fonts/DejaVuSans.ttf",
                     "frontend/src/assets/fonts/OFL.txt"]:
            with self.subTest(name=name):
                path = self.root / name
                old = path.read_bytes() if path.exists() else None
                path.write_bytes(b"changed")
                with self.assertRaises(SystemExit):
                    notices.collect_npm()
                if old is None:
                    path.unlink()
                else:
                    path.write_bytes(old)


    def test_routes(self):
        packages = {
            "": {"devDependencies": {"vite": "1"}},
            "node_modules/vite": {"optionalDependencies": {"fsevents": "2"}},
            "node_modules/fsevents": {},
            "node_modules/vite/node_modules/fsevents": {"peerDependencies": {"vite": "1"}},
        }
        paths = notices.npm_routes(packages)
        self.assertEqual(paths["node_modules/vite/node_modules/fsevents"], ("vite", ["vite", "fsevents"]))
        self.assertNotIn("node_modules/fsevents", paths)

    def test_release_missing_text(self):
        c = notices.Component("test-component", "1.0", "MIT", "Author", "")
        rows = [("component", c, "test", "test", "test")]
        revision = "a" * 40
        registry = self.root / "THIRD-PARTY-NOTICES.md"
        registry.write_bytes(b"test registry")
        sha = notices.hashlib.sha256(registry.read_bytes()).hexdigest()
        bundle = notices.shipment_template(rows, revision, sha)

        def issues():
            return notices.release_issues(rows, bundle, self.root, revision, sha)

        self.assertTrue(issues())
        for group in notices.REVIEW_TARGETS:
            for entry in bundle[group]:
                entry.update(included=False, evidence="unit test")
        item = bundle["components"]["component"]
        item.update(included=True, evidence="unit test")
        errors = issues()
        self.assertEqual(len(errors), 1)
        self.assertIn("отсутствует лицензия", errors[0])
        path = self.root / "sample.txt"
        path.write_bytes(b"sample text")
        item["materials"] = {"file": "sample.txt", "sha256": notices.hashlib.sha256(path.read_bytes()).hexdigest()}
        self.assertFalse(issues())
        for invalid in [True, 123, "   ", ["unchecked"]]:
            item["evidence"] = invalid
            self.assertTrue(issues())
        item["evidence"] = "unit test"
        for group in ("embedded", "tools"):
            bundle[group].append({"name": "@playwright/test", "included": True})
            self.assertTrue(any("Playwright" in error for error in issues()))
            bundle[group].pop()
        bundle["revision"] = "b" * 40
        self.assertTrue(issues())
        bundle["revision"] = revision
        registry.write_bytes(b"stale")
        self.assertTrue(issues())
        registry.write_bytes(b"test registry")
        bundle["images"].append(dict(bundle["images"][0]))
        self.assertTrue(issues())
        bundle["images"].pop()
        self.assertFalse(issues())
        path.write_bytes(b"changed")
        self.assertTrue(issues())
        c.license_text = "existing text"
        self.assertTrue(issues())
        item["materials"]["file"] = "../sample.txt"
        self.assertFalse(notices.checked_material(self.root, item["materials"]))
        item.update(included=False)
        del item["materials"]
        self.assertTrue(issues())
        item.update(included=True)
        self.assertFalse(issues())
        del bundle["images"]
        self.assertTrue(issues())

    def test_optional_wasm_without_native_install(self):
        # Эти пакеты больше не входят в lock. Сохраняем проверку на пяти учебных записях.
        lock = json.loads(self.lock.read_bytes())
        optional = {}
        for i in range(5):
            key = f"node_modules/example-wasm-{i}"
            entry = {"version": "1.0.0", "optional": True, "license": "MIT",
                     "integrity": f"test-{i}", "resolved": f"https://example.org/{i}"}
            lock["packages"][key] = entry
            body = f"sample {i}"
            optional[key] = {**entry, "optional_author": "Test", "source": "fixture",
                             "materials": [{"kind": "license", "body": body,
                                            "sha256": notices.hashlib.sha256(body.encode()).hexdigest()}]}
        self.supplements.write_text(json.dumps(optional), encoding="utf-8")
        self.lock.write_text(json.dumps(lock), encoding="utf-8")
        components, _ = notices.collect_npm()
        self.assertEqual(sum(bool(c.license_text) for c in components
                             if "node_modules/" + c.name in optional), 5)
        lock["packages"][next(iter(optional))]["optional"] = False
        self.lock.write_text(json.dumps(lock), encoding="utf-8")
        with self.assertRaises(SystemExit):
            notices.collect_npm()

    def test_readme_licenses(self):
        for name in ("imurmurhash", "isarray", "esrecurse"):
            with self.subTest(name=name):
                key = "node_modules/" + name
                path = self.root / "README.md"
                if name == "esrecurse" and key not in self.packages:
                    # Локальная фикстура для старого формата README с лицензией в конце.
                    policy = self.root / "scripts/notices-reviewed.json"
                    rules = json.loads(policy.read_bytes())
                    rule = rules["readmes"][name]
                    path.write_bytes(b"intro\n" * (rule["start"] - 1) + b"Copyright\nTHIS SOFTWARE")
                    rule["sha256"] = notices.hashlib.sha256(path.read_bytes()).hexdigest()
                    policy.write_text(json.dumps(rules), encoding="utf-8")
                    meta = {"name": name, "license": rule["license"]}
                    entry = dict(rule)
                else:
                    directory = SCRIPT.parent.parent / "frontend" / key
                    meta = json.loads((directory / "package.json").read_bytes())
                    shutil.copyfile(directory / "README.md", path)
                    entry = self.packages[key]
                text = notices.npm_license(self.root, entry, meta)
                self.assertNotIn("intro\n", text)
                self.assertIn("Copyright", text)
                self.assertIn("THIS SOFTWARE" if name == "esrecurse" else "THE SOFTWARE", text)
                with self.assertRaises(SystemExit):
                    notices.npm_license(self.root, {**entry, "integrity": "changed"}, meta)
                path.write_bytes(b"changed")
                with self.assertRaises(SystemExit):
                    notices.npm_license(self.root, entry, meta)

    def test_fsevents(self):
        key = "node_modules/fsevents"
        lock = json.loads(self.lock.read_text(encoding="utf-8"))
        lock["packages"][key] = self.fsevents
        self.lock.write_text(json.dumps(lock), encoding="utf-8")
        npm, platform = notices.collect_npm()
        self.assertEqual(platform[0].spdx, "MIT")
        self.assertIn("Philipp Dunkel", notices.render(npm, platform, []))
        self.assertNotIn(key, notices.material_gaps(notices.collect_inventory(npm, platform, [])[0]))
        for field in ("version", "integrity", "resolved", "license", "os"):
            with self.subTest(field=field):
                lock["packages"][key] = {**self.fsevents, field: "changed"}
                self.lock.write_text(json.dumps(lock), encoding="utf-8")
                with self.assertRaises(SystemExit):
                    notices.collect_npm()
        lock["packages"][key] = self.fsevents
        self.lock.write_text(json.dumps(lock), encoding="utf-8")
        (self.root / "scripts/fsevents-2.3.3.LICENSE").write_bytes(b"changed")
        with self.assertRaises(SystemExit):
            notices.collect_npm()

    def setup_go(self):
        src = SCRIPT.parent
        self.rules = json.loads((src / "notices-reviewed.json").read_bytes())["go_modules"]
        shutil.copytree(src / "go-licenses", self.root / "scripts/go-licenses")
        self.mod = self.root / "go.mod"
        self.sums = self.root / "go.sum"
        self.mod.write_text("require (\n" + "".join(
            f"  {m} {r['version']}\n" for m, r in self.rules.items()) + ")\n")
        self.sums.write_text("".join(
            f"{m} {r['version']} {r['sum']}\n" for m, r in self.rules.items()))

    def test_go_materials(self):
        self.setup_go()
        npm, platform = notices.collect_npm()
        product, tools, dev = notices.partition_inventory(npm, platform, [])
        result = notices.render_development(tools, dev)
        self.assertFalse(any(key.startswith("go/") for key, *_ in product))
        self.assertNotIn("go.yaml.in/yaml/v3", notices.render(npm, platform, []))
        for m, r in self.rules.items():
            for filename in r["files"]:
                path = self.root / "scripts/go-licenses" / f"{m}@{r['version']}" / filename
                self.assertIn(path.read_text(encoding="utf-8"), result)
        self.assertIn("MIT AND Apache-2.0", result)
        self.assertIn("Остальные файлы модуля распространяются по Apache-2.0.", result)
        self.assertIn("Нет пропусков в обозначениях.", result)

    def test_go_version_and_sum(self):
        self.setup_go()
        for path in (self.mod, self.sums):
            old = path.read_text()
            path.write_text(old.replace("v3.0.5", "v3.0.6"))
            with self.assertRaises(SystemExit):
                notices.render(*notices.collect_npm(), [])
            path.write_text(old)

    def test_go_altered_materials(self):
        self.setup_go()
        for path in (self.root / "scripts/go-licenses").rglob("*"):
            if path.is_file():
                old = path.read_bytes()
                path.write_bytes(b"changed")
                with self.assertRaises(SystemExit):
                    notices.render(*notices.collect_npm(), [])
                path.write_bytes(old)

    def use_materials(self):
        shutil.copyfile(SCRIPT.parent / "npm-materials.json", self.supplements)
        return notices.npm_rules(self.packages)

    def test_pins(self):
        rules = self.use_materials()
        self.assertEqual(len(rules), 54)
        self.assertTrue(all(rule.get("source") for rule in rules.values()))
        for key in rules:
            changed = dict(self.packages)
            changed[key] = {**changed[key], "integrity": "changed"}
            with self.assertRaises(SystemExit):
                notices.npm_rules(changed)
            del changed[key]
            with self.assertRaises(SystemExit):
                notices.npm_rules(changed)

    def test_platform_materials(self):
        rules = self.use_materials()
        path = self.root / "frontend/node_modules/lightningcss/LICENSE"
        path.parent.mkdir(parents=True)
        shutil.copyfile(SCRIPT.parent.parent / "frontend/node_modules/lightningcss/LICENSE", path)
        for key, rule in rules.items():
            if "os" not in rule and "cpu" not in rule:
                continue
            name = key.split("node_modules/")[-1]
            c = notices.platform_component(name, self.packages[key])
            notices.supplement_npm(c, key, rules)
            expected = name.startswith("lightningcss-") or name in {
                "@rolldown/binding-wasm32-wasi", "napi-windows-process-start-time",
            }
            self.assertEqual(bool(c.license_text), expected)
        path.write_bytes(b"changed")
        key = "node_modules/lightningcss-linux-x64-gnu"
        with self.assertRaises(SystemExit):
            notices.supplement_npm(notices.Component("example", "1", "MPL-2.0", "", ""), key, rules)

    def test_extra_texts(self):
        rules = self.use_materials()
        for key, rule in rules.items():
            if not rule.get("materials"):
                continue
            c = notices.Component(key.split("/")[-1], rule["version"], rule["license"], "", "")
            for item in rule["materials"]:
                if "body" not in item:
                    path = self.root / "frontend" / key / item["file"]
                    path.parent.mkdir(exist_ok=True, parents=True)
                    shutil.copyfile(SCRIPT.parent.parent / "frontend" / key / item["file"], path)
            notices.supplement_npm(c, key, rules)
            for item in rule["materials"]:
                if item["kind"] == "notice":
                    self.assertIn(item["file"], c.notice_text)
                else:
                    self.assertTrue(c.license_text)
                original = item["sha256"]
                item["sha256"] = "changed"
                with self.assertRaises(SystemExit):
                    notices.supplement_npm(c, key, rules)
                item["sha256"] = original

    def test_unknown_platform(self):
        key = "node_modules/example-platform"
        lock = json.loads(self.lock.read_text(encoding="utf-8"))
        lock["packages"][key] = {"version": "2.3.3", "os": ["darwin"]}
        self.lock.write_text(json.dumps(lock), encoding="utf-8")
        rows, _ = notices.collect_inventory(*notices.collect_npm(), [])
        self.assertIn(key, notices.material_gaps(rows))
        self.assertTrue(any("darwin" in group for _, _, group, _, _ in rows))

    def test_browser_tools_cannot_become_runtime_dependencies(self):
        lock = json.loads(self.lock.read_text(encoding="utf-8"))
        for package in ["playwright", "playwright-core", "@playwright/test"]:
            key = "node_modules/parent/node_modules/" + package
            lock["packages"][key] = {"version": "1", "os": ["linux"]}
            self.lock.write_text(json.dumps(lock), encoding="utf-8")
            with self.assertRaisesRegex(SystemExit, "зависимостью разработки"):
                notices.collect_npm()
            del lock["packages"][key]

    def test_shared_package_uses_product_path(self):
        lock = json.loads(self.lock.read_text(encoding="utf-8"))
        packages = lock["packages"]
        packages[""] = {"dependencies": {"app": "1"}, "devDependencies": {"lint": "1"}}
        for name, child in [("lint", "shared"), ("app", "middle"), ("middle", "shared"), ("shared", None)]:
            packages["node_modules/" + name] = {
                "version": "1", "os": ["linux"], "dev": name == "lint",
                "dependencies": {child: "1"} if child else {},
            }
        self.lock.write_text(json.dumps(lock), encoding="utf-8")
        product, _, _ = notices.partition_inventory(*notices.collect_npm(), [])
        self.assertIn("app → middle → shared", [row[-1] for row in product])

    def test_dev_separate(self):
        lock = json.loads(self.lock.read_text(encoding="utf-8"))
        key = "node_modules/example-tool"
        lock["packages"][key] = {"version": "1", "dev": True}
        lock["packages"][""] = {"devDependencies": {"example-tool": "1"}}
        self.lock.write_text(json.dumps(lock), encoding="utf-8")
        folder = self.root / "frontend" / key
        folder.mkdir(parents=True)
        (folder / "package.json").write_text(json.dumps({"name": "example-tool", "version": "1", "license": "MIT"}))
        npm, platform = notices.collect_npm()
        self.assertNotIn("example-tool", [c.name for c in npm])
        rows, dev = notices.collect_inventory(npm, platform, [])
        self.assertEqual(dev[0].name, "example-tool")
        self.assertEqual(len(rows), 4)
        product, tools, materials = notices.partition_inventory(npm, platform, [])
        self.assertEqual([r[0] for r in tools], [key])
        self.assertEqual(len(product), 3)
        self.assertNotIn("example-tool", notices.render(npm, platform, []))
        self.assertIn("example-tool", notices.render_development(tools, materials))
        self.assertTrue(notices.development_issues(tools, {key: {"included": True}}))
        self.assertFalse(notices.development_issues(tools, {key: {"included": False}}))


if __name__ == "__main__":
    unittest.main()
