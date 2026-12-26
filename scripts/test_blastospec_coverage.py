"""Tests for blastospec_coverage.py. Run: python3 scripts/test_blastospec_coverage.py"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
import blastospec_coverage as coverage

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "scripts" / "blastospec_coverage.py"


def found(source):
    return {(method + " " + path).strip() for method, path in coverage.blasto_routes(source)}


class BlastoRoutes(unittest.TestCase):
    def test_absolute_routes(self):
        cases = {
            '@GET("/reports")': "GET /reports",
            '@post("/api/reports")': "POST /api/reports",
            'if (action === "PUT /api/reports") {}': "PUT /api/reports",
            'if (action === "GET /device") {}': "GET /device",
            'if (path == "/api/reports") {}': "/api/reports",
            'if (path === "/reports") {}': "/reports",
            'if (url.pathname === "/reports") {}': "/reports",
            'return `/icons/${name}.svg` === path;': "/icons/${name}.svg",
            'const paths = ["/api/reports"];': "/api/reports",
        }
        for source, route in cases.items():
            with self.subTest(source):
                self.assertIn(route, found(source))

    def test_match_arms(self):
        source = 'match (path) { "/api/a" => one(), "/b" | "/c" => two(), _ => none() }'
        self.assertEqual(found(source), {"/api/a", "/b", "/c"})

    def test_prefixes(self):
        source = '''
            if (path.startsWith("/api/v1/files/")) {}
            if (action.startsWith("POST /api/totp/")) {}
            const file = action.stripPrefix("GET packages/");
            if (value.startsWith("https://") || value.startsWith("bearer ")) {}
        '''
        self.assertEqual(found(source), {"/api/v1/files/*", "POST /api/totp/*", "GET packages/*"})

    def test_relative_tables(self):
        self.assertEqual(found('if (key === "POST audit/:id/undo") {}'), {"POST audit/:id/undo"})
        self.assertEqual(found('if (rest === "invites/redeem" || rest === "") {}'), {"invites/redeem"})
        self.assertEqual(found('if (parts.rest === "invites/redeem") {}'), {"invites/redeem"})
        self.assertEqual(found('const row = record(rest.stripPrefix("billing/"), "products deals", "none");'), {"billing/products", "billing/deals"})
        self.assertEqual(found('const part = record(rest, "tenants", "extend status");'), {"tenants", "{}/extend", "{}/status"})

    def test_comments_and_assertions_are_not_routes(self):
        source = '''
            /// Answers "GET /api/comment".
            /* path === "/api/block" */
            const link = "https://example.test"; if (path === "/api/real") {}
test(command("route.resolve", ["GET", "/api/absent; still a string"]) ===
    "missing /api/absent");
test(route("GET /api/absent") === "missing");
if (path === "/api/after") {}
        '''
        self.assertEqual(found(source), {"/api/real", "/api/after"})

    def test_joined_paths(self):
        source = '''
            for (const name of ["reports", "research/runs"]) {
                const root = "/api/" + name;
            }
            const file = path === "/icons/" + id + ".svg";
            const url = origin + "/elsewhere/" + id;
            const next = "/api/v1/files/" + key;
        '''
        self.assertEqual(found(source), {"/api/reports*", "/api/research/runs*", "/icons/*", "/api/v1/files/*"})

    def test_names_after_a_prefix(self):
        source = '''
export function form(path: string): string {
    const name = path.stripPrefix("/api/auth/");
    return ["login", "logout"].includes(name) ? name : "";
}
export function other(name: string): boolean { return ["unrelated"].includes(name); }
        '''
        self.assertEqual(found(source), {"/api/auth/*", "/api/auth/login", "/api/auth/logout"})

    def test_paths_relative_to_a_prefix(self):
        self.assertEqual(found('if (path === "audit/export" || path === "" || rule.path === "other") {}'), {"audit/export"})

    def test_relative_routes_join_the_prefix_that_was_removed(self):
        cases = {
            'const path = text(a, "path").stripPrefix("/api/trust/"); if (path === "capabilities") {}': "/api/trust/capabilities",
            'const rest = path.stripPrefix("/api/billing/"); if (rest === "deals") {}': "/api/billing/deals",
            'const part = record(path.stripPrefix("/api/admin/"), "tenants", "none");': "/api/admin/tenants",
            'const step = method + " " + path.stripPrefix("/api/auth/sso/"); if (step === "GET callback") {}': "GET /api/auth/sso/callback",
        }
        for source, route in cases.items():
            with self.subTest(source):
                self.assertIn(route, found(source))
                self.assertFalse([r for r in found(source) if not r.rpartition(" ")[2].startswith("/")])

    def test_repository_route_tables_are_scanned(self):
        routes = coverage.code_routes(REPO)
        for route in ["/api/health", "/api/auth/register", "/api/worksheets*", "/api/trust/*", "/repo-icons/*",
                      "GET /api/auth/sso/callback", "/api/trust/capabilities", "/api/trust/kill-switch/pause"]:
            with self.subTest(route):
                self.assertTrue(routes.get(route, "").endswith(".blasto"))

    def test_repository_trust_capabilities_needs_its_own_entry(self):
        paths = coverage.spec_paths("\n".join(coverage.read(f) for f in coverage.spec_files(REPO)))
        routes = coverage.code_routes(REPO)
        self.assertEqual([r for r in routes if not coverage.listed(r, paths)], [])
        self.assertIn("/api/capabilities", paths)
        paths.remove("/api/trust/capabilities")
        self.assertEqual([r for r in routes if not coverage.listed(r, paths)], ["/api/trust/capabilities"])


class CodeRoutes(unittest.TestCase):
    def scan(self, name, source):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / name
            file.parent.mkdir(parents=True)
            file.write_text(source, encoding="utf-8")
            return coverage.code_routes(Path(directory))

    def test_commented_out_blasto_routes_are_ignored(self):
        source = '''
// path === "/api/retired"
// if (action === "GET /api/retired-action") return "retired";
/* if (path.startsWith("/api/retired-prefix/")) {}
   path === "/api/retired-block" */
export function route(path: string): string {
    if (path === "/api/live") return "live"; // path === "/api/retired-inline"
    return "";
}
        '''
        self.assertEqual(self.scan("blasto/routes.blasto", source), {"/api/live": "blasto/routes.blasto"})

    def test_other_sources_keep_the_generic_scan(self):
        self.assertEqual(self.scan("src/app.ts", 'if (url.pathname === "/api/live") call("POST /api/items/:id");'),
                         {"/api/live": "src/app.ts", "POST /api/items/{}": "src/app.ts"})


class Enforcement(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.write("CLAUDE.md", "Read spec/service.blastospec.")
        self.write("AGENTS.md", "Read spec/service.blastospec.")
        self.write(coverage.SETTINGS_FILE, (REPO / coverage.SETTINGS_FILE).read_text(encoding="utf-8"))
        self.spec("/api/listed")

    def write(self, name, text):
        file = self.root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")

    def spec(self, *paths):
        self.write("spec/service.blastospec", json.dumps({"endpoints": [{"method": "GET", "path": p} for p in paths]}))

    def check(self, **variables):
        env = {k: v for k, v in os.environ.items() if not k.startswith("BLASTOSPEC_") and k != "GITHUB_ACTIONS"}
        done = subprocess.run([sys.executable, str(SCRIPT), "--root", str(self.root)], env={**env, **variables}, capture_output=True, text=True)
        return done.returncode, done.stdout

    def test_repository_requires_coverage_and_spec(self):
        level = json.loads((REPO / coverage.SETTINGS_FILE).read_text(encoding="utf-8"))
        self.assertEqual((level["coverage_check"], level["require_spec"]), ("required", "required"))

    def test_listed_route_passes(self):
        self.write("blasto/routes.blasto", 'if (action === "GET /api/listed") {}')
        # The workflow passes unset repository variables as empty strings.
        self.assertEqual(self.check(BLASTOSPEC_COVERAGE_CHECK="", BLASTOSPEC_REQUIRE_SPEC="")[0], 0)

    def test_unlisted_routes_fail(self):
        for source in ['if (action === "GET /api/extra") {}', 'if (action === "GET /extra") {}', 'if (path.startsWith("/api/extra/")) {}',
                       'const part = record(rest, "extra", "none");', 'if (path === "extra") {}',
                       'for (const name of ["listed", "extra"]) { const root = "/api/" + name; }']:
            with self.subTest(source):
                self.write("blasto/routes.blasto", source)
                code, output = self.check()
                self.assertEqual(code, 1, output)
                self.assertIn("extra", output)
                self.assertIn("(blasto/routes.blasto) is not listed", output)

    def test_resource_root_is_covered_by_a_route_under_it(self):
        self.write("blasto/routes.blasto", 'for (const name of ["projects"]) { const root = "/api/" + name; }')
        self.spec("/api/projects/:id/shares")
        self.assertEqual(self.check()[0], 0)

    def test_unlisted_command_fails(self):
        self.write("blasto/help.blasto", "const help = `\n  blasto extra\n`;")
        code, output = self.check()
        self.assertEqual(code, 1, output)
        self.assertIn("CLI command 'blasto extra'", output)

    def test_relative_route_needs_an_entry_under_a_mount(self):
        self.write("blasto/routes.blasto", 'if (path.startsWith("/api/admin/trust/")) {}')
        self.write("blasto/trust.blasto", 'if (key === "GET usage") {}')
        # The same path on a consumed service is not an entry for this one.
        self.spec("/api/admin/trust/audit", "/api/trust/usage")
        self.assertEqual(self.check()[0], 1)
        self.spec("/api/admin/trust/usage")
        self.assertEqual(self.check()[0], 0)

    def test_same_suffix_under_another_mount_is_not_an_entry(self):
        self.write("blasto/routes.blasto", 'if (path === "/api/capabilities") {}\nif (path.startsWith("/api/trust/")) {}')
        self.write("blasto/trust.blasto", '''
export function trustPlan(a: Map<string, string>): string {
    const path = text(a, "path").stripPrefix("/api/trust/");
    return path === "capabilities" ? "view" : trustReads(path);
}
function trustReads(path: string): string { return path === "usage" ? "usage" : ""; }
        ''')
        self.spec("/api/capabilities", "/api/trust/capabilities", "/api/trust/usage")
        self.assertEqual(self.check()[0], 0)
        for missing, spec in {"/api/trust/capabilities": ["/api/capabilities", "/api/trust/usage"],
                              "/api/trust/usage": ["/api/capabilities", "/api/trust/capabilities", "/api/usage"]}.items():
            with self.subTest(missing):
                self.spec(*spec)
                code, output = self.check()
                self.assertEqual(code, 1, output)
                self.assertIn(missing + " (blasto/trust.blasto) is not listed", output)

    def test_mount_is_followed_into_an_imported_function(self):
        self.write("blasto/routes.blasto", '''
import { table } from "./table.blasto";
if (path.startsWith("/api/a/")) {}
function go(path: string): string { return table("GET", path.stripPrefix("/api/b/")); }
        ''')
        self.write("blasto/table.blasto", 'export function table(method: string, rest: string): string { return rest === "x" ? "x" : ""; }')
        self.spec("/api/a/x", "/api/b/y")
        code, output = self.check()
        self.assertEqual(code, 1, output)
        self.assertIn("/api/b/x (blasto/table.blasto) is not listed", output)
        self.spec("/api/a/y", "/api/b/x")
        self.assertEqual(self.check()[0], 0)

    def test_unclear_mount_fails_even_when_every_mount_lists_the_path(self):
        self.write("blasto/routes.blasto", 'if (path.startsWith("/api/a/")) {}\nif (path.startsWith("/api/b/")) {}')
        self.write("blasto/table.blasto", 'if (rest === "x") {}')
        self.spec("/api/a/x", "/api/b/x")
        code, output = self.check()
        self.assertEqual(code, 1, output)
        self.assertIn("The prefix it is mounted under is unclear.", output)

    def test_missing_spec_or_pointer_fails(self):
        self.write("AGENTS.md", "No pointer.")
        self.assertEqual(self.check()[0], 1)
        self.write("AGENTS.md", "Read spec/service.blastospec.")
        (self.root / "spec/service.blastospec").unlink()
        self.assertEqual(self.check()[0], 1)


if __name__ == "__main__":
    unittest.main()
