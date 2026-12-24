import unittest
from types import SimpleNamespace

if __package__:
    from .shipment_policy import policy_issues
else:
    from shipment_policy import policy_issues


class ShipmentPolicyTest(unittest.TestCase):
    def check_component(self, spdx, verified="", **fields):
        component = SimpleNamespace(spdx=spdx, choice=verified)
        item = {"included": True, **fields}
        return policy_issues([("npm/test", component, "", "", "")],
                             {"components": {"npm/test": item}})

    def test_review_cannot_override_mandatory_licence(self):
        for expression in ("GPL-2.0+", "AGPL-3.0-only", "GPLv3", "MIT AND GPL-2.0",
                           "(MIT OR Apache-2.0) AND (AGPL-3.0 OR GPL-3.0)"):
            with self.subTest(expression=expression):
                result = self.check_component(expression, choice="MIT", review="ok", licence="MIT")
                self.assertIn("обязательная", result[0])

    def test_permitted_and_excluded(self):
        for expression in ("LGPL-2.1-only", "MIT AND LGPL-3.0", "MIT AND Apache-2.0"):
            self.assertEqual(self.check_component(expression), [])
        self.assertEqual(self.check_component("AGPL-3.0-only", included=False), [])
        package = {"name": "infra", "included": True, "licence": "GPL-2.0"}
        self.assertEqual(policy_issues([], {"tools": [package], "images": [package]}), [])

    def test_verified_jszip(self):
        expression = "(MIT OR GPL-3.0-or-later)"
        self.assertEqual(self.check_component(expression, verified="MIT"), [])
        self.assertTrue(self.check_component(expression, verified="MIT", choice="GPL-3.0-or-later"))

    def test_alternative_requires_reviewed_selection(self):
        expression = "MIT OR GPL-2.0 AND BSD-3-Clause"
        for fields in ({}, {"review": "ok"}, {"choice": "MIT", "review": " "},
                       {"choice": "BSD-3-Clause", "review": "ok"},
                       {"choice": "GPL-2.0 AND BSD-3-Clause", "review": "ok"}):
            self.assertTrue(self.check_component(expression, **fields))
        self.assertEqual(self.check_component(expression, choice="MIT", review="ok"), [])

    def test_nested_alternative_requires_complete_branch(self):
        expression = "(MIT OR GPL-3.0) AND (Zlib OR Apache-2.0)"
        for choice in ("MIT", "Zlib", "MIT OR Zlib", "MIT AND BSD", "GPL-3.0 AND Zlib"):
            self.assertTrue(self.check_component(expression, choice=choice, review="ok"))
        self.assertEqual(self.check_component(expression, choice="Zlib AND MIT", review="ok"), [])

    def test_manual_licence_and_embedded(self):
        self.assertTrue(self.check_component("не указана", licence="GPL-3.0", review="ok"))
        entry = {"included": True, "name": "web-bundles", "licence": "MIT OR AGPL-3.0"}
        self.assertIn("web-bundles", policy_issues([], {"embedded": [entry]})[0])
        entry.update(choice="MIT", review="ok")
        self.assertEqual(policy_issues([], {"embedded": [entry]}), [])

    def test_unsupported_expressions_block_release(self):
        for expression in ("(MIT OR GPL", "MIT OR GPL)", "MIT / GPL", "MIT OR GPL AND",
                           "GPL-2.0-only WITH Classpath-exception-2.0", "MIT OR " * 33 + "GPL"):
            self.assertTrue(self.check_component(expression, choice="MIT", review="ok"))


if __name__ == "__main__":
    unittest.main()
