#!/usr/bin/env python3
"""BlastoSpec coverage check. Reads .blastospec files by default and still reads .json specs.

Usage: python3 scripts/blastospec_coverage.py [--root DIR] [--repos DIR] [--report FILE] [--json]
Each check is off, warn or required. Defaults are warn.
"""
import json
import os
import re
import sys
from pathlib import Path

CHECKS = ["coverage_check", "require_spec", "cross_repo", "scheduled_review", "pr_reminder"]
LEVELS = ["off", "warn", "required"]
SETTINGS_FILE = "blastospec.enforcement.json"
SKIP_DIRS = {".git", "node_modules", "vendor", "target", "build", "dist", "out", "coverage", ".dart_tool", ".build", "Pods", "spec", "docs", "test", "tests", "__pycache__", ".wrangler", "examples", "verification", ".github", "benchmarks"}
SOURCE_EXT = {".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".dart", ".rs", ".swift", ".kt", ".blasto"}
METHODS = "GET|POST|PUT|PATCH|DELETE|WS|HEAD|OPTIONS"
QUOTE = "[\"'\x60]"
TEXT = r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|\x60(?:\\.|[^\x60\\])*\x60'
STRIP = r"\s*\.stripPrefix\(\s*" + QUOTE + "(?:(" + METHODS + r") )?([^\"'\x60\s]*)" + QUOTE + r"\s*\)"
UNKNOWN = frozenset({("", "")})
INTERP = r"\$(?:\w+|\{(?:[^{}]|\{[^}]*\})*\})"


def arg(name, fallback=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else fallback


def read(path):
    try:
        return Path(path).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None


def settings(root):
    result = {k: "warn" for k in CHECKS}
    problems = []
    text = read(root / SETTINGS_FILE)
    if text is not None:
        try:
            data = json.loads(text)
            for key in CHECKS:
                if key in data:
                    if data[key] in LEVELS:
                        result[key] = data[key]
                    else:
                        problems.append(f"{SETTINGS_FILE}: {key} must be off, warn or required")
        except ValueError:
            problems.append(f"{SETTINGS_FILE} is not valid JSON")
    # Repository variables on GitHub, Bitbucket and Origin override the file when set.
    for key in CHECKS:
        value = os.environ.get("BLASTOSPEC_" + key.upper(), "").strip().lower()
        if not value:
            continue
        if value in LEVELS:
            result[key] = value
        else:
            problems.append(f"BLASTOSPEC_{key.upper()} must be off, warn or required")
    return result, problems


def walk(root):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            if Path(name).suffix in SOURCE_EXT and not re.search(r"\.(test|spec)\.[cm]?[jt]s$|_test\.dart$|^test[-_]", name):
                yield Path(dirpath) / name


def spec_files(root):
    spec = root / "spec"
    found = []
    if spec.is_dir():
        for p in sorted(spec.rglob("*")):
            if not p.is_file():
                continue
            if p.name.endswith(".blastospec"):
                found.append(p)
            elif p.name.endswith(".json") and not re.search(r"(results|proposal|candidate)[^/]*\.json$", p.name):
                found.append(p)
    names = set(found)
    # Prefer name.blastospec over name.json when both exist.
    return [p for p in found if not (p.name.endswith(".json") and p.with_suffix(".blastospec") in names)]


def norm(p):
    p = p.split("?")[0]
    p = re.sub(r"\$\{(?:[^{}]|\{[^}]*\})*\}|\$[A-Za-z_][\w.]*|:[A-Za-z_]\w*|\{[^}]*\}|<[^>]*>", "{}", p)
    return p.rstrip("/") or "/"


def spec_paths(text):
    paths = {norm(m) for m in re.findall(r"/(?:api|v1)/[A-Za-z0-9_/:{}絵子$.-]*".replace("絵子", ""), text)}
    for m in re.finditer(r"\b(?:" + METHODS + r") (/\S+)", text):
        paths.add(norm(m.group(1).strip("\"',")))
    for m in re.finditer(r'"path"\s*:\s*"(/[^"\s]*)"', text):
        paths.add(norm(m.group(1)))
    return paths


def blasto_code(text):
    """Drop comments and top-level test(...) assertions, which also name routes that must not exist."""
    text = re.sub(TEXT + r"|//[^\n]*|/\*.*?\*/", lambda m: "" if m.group(0).startswith("/") else m.group(0), text, flags=re.S)
    return re.sub(r"^test\((?:" + TEXT + r"|[^\"'\x60;])*;", "", text, flags=re.M)


def closing(mask, start, end, stops=""):
    """The index of the bracket that closes the one around start, or of a stop character beside it."""
    depth = 0
    for i in range(start, end):
        if mask[i] in stops and depth == 0:
            return i
        depth += (mask[i] in "([{") - (mask[i] in ")]}")
        if depth < 0:
            return i
    return end


class BlastoSource:
    """A .blasto file without comments, with a same-length mask that blanks the text of its strings."""

    def __init__(self, text, name=""):
        self.name = name
        self.code = blasto_code(text)
        self.mask = re.sub(TEXT, lambda m: '"' + re.sub(r"[^\n]", " ", m.group(0)[1:-1]) + '"', self.code, flags=re.S)
        self.functions = []
        for m in re.finditer(r"\bfunction (\w+)(?:<[^()]*>)?\(", self.mask):
            end = closing(self.mask, m.end(), len(self.mask))
            params = re.findall(r"(?:^|,)\s*(\w+)\??\s*:", self.mask[m.end():end])
            self.functions.append((m.group(1), params, end))
        self.imports = {(name.split(" as ")[0].strip(), Path(m.group(2)).name)
                        for m in re.finditer(r"\bimport\s*\{([^}]*)\}\s*from\s*" + QUOTE + "([^\"'\x60]+)" + QUOTE, self.code)
                        for name in m.group(1).split(",")}

    def calls(self, target, function):
        """Whether a call to this name in this file reaches the function in the target file."""
        if self is target:
            return True
        return (function, Path(target.name).name) in self.imports and all(f[0] != function for f in self.functions)


class Mounts:
    """Finds the prefix that was removed from a path before the code compares what is left.

    A mount is a (method, prefix) pair. UNKNOWN means the source does not show which prefix it was.
    """

    def __init__(self, sources):
        self.sources = sources

    def of_name(self, source, name, pos, seen=frozenset()):
        """The mounts of a variable at a position, from its last assignment or from every call."""
        function = next((f for f in reversed(source.functions) if f[2] <= pos), None)
        start = function[2] if function else 0
        assigned = re.compile(r"(?<![\w.])" + name + r"(?:\s*:\s*[^=;(){}]+)?\s*=(?![=>])")
        for m in reversed(list(assigned.finditer(source.mask, start, pos))):
            end = closing(source.mask, m.end(), len(source.mask), ";")
            # Skip a statement that is still open here and a variable whose block has ended.
            if end <= pos and not self.left_block(source.mask, m.end(), pos):
                return self.of_expression(source, m.end(), end, seen)
        if not function or name not in function[1]:
            return UNKNOWN
        key = (source.name, function[0], name)
        if key in seen:
            return frozenset()
        found = set()
        for caller in self.sources:
            if not caller.calls(source, function[0]):
                continue
            for m in re.finditer(r"(?<![\w.])(?<!function )" + function[0] + r"\(", caller.mask):
                at = m.end()
                for _ in range(function[1].index(name)):
                    at = min(closing(caller.mask, at, len(caller.mask), ",") + 1, len(caller.mask))
                found |= self.of_expression(caller, at, closing(caller.mask, at, len(caller.mask), ","), seen | {key})
        return frozenset(found) or UNKNOWN

    def of_expression(self, source, start, end, seen=frozenset()):
        """The mounts of path.stripPrefix("/api/x/"), of a variable, or of method + " " + variable."""
        found = set()
        for m in re.finditer(r"([\w.]+(?:\([^()]*\))?)((?:" + STRIP + ")+)", source.code[start:end]):
            mounts = None
            for method, prefix in re.findall(STRIP, m.group(2)):
                if prefix.startswith("/"):
                    mounts = {(method, prefix)}
                    continue
                if mounts is None:
                    mounts = self.of_name(source, m.group(1), start + m.start(), seen) if m.group(1).isidentifier() else UNKNOWN
                mounts = {(method or base[0], base[1] + prefix) for base in mounts}
            found |= mounts
        if found:
            return frozenset(found)
        last = re.search(r"(?:^|\+)\s*([A-Za-z_]\w*)\s*$", source.mask[start:end])
        return self.of_name(source, last.group(1), start, seen) if last else UNKNOWN

    def of_literal(self, source, start, end):
        """The mounts of the variable that a string is compared with."""
        before, after = source.mask[:start], source.mask[end:]
        m = re.search(r"(?<![\w.])(\w+)\s*===?\s*$", before) or re.match(r"\s*===?\s*(\w+)(?![\w.(])", after) \
            or re.match(r"[^\[\]]*\]\s*\.includes\(\s*(\w+)\s*\)", after)
        if not m and re.match(r"\s*(?:\|[^=;{}]*)?=>", after):
            heads = re.finditer(r"\bmatch\s*\(\s*(\w+)\s*\)\s*\{", before)
            m = next((h for h in reversed(list(heads)) if not self.left_block(source.mask, h.end(), start)), None)
        return self.of_name(source, m.group(1), start) if m else UNKNOWN

    @staticmethod
    def left_block(mask, start, end):
        depth = 0
        for c in mask[start:end]:
            depth += (c == "{") - (c == "}")
            if depth < 0:
                return True
        return False


def blasto_routes(source, sources=()):
    """Yield (method, path) for every route in a .blasto source.

    A path that ends with * is a prefix. A path that the code compares after it removed a prefix,
    such as "GET approvals" under /api/admin/trust/, is joined to that prefix again. It keeps no
    leading slash when the sources do not show the prefix.
    """
    if isinstance(source, str):
        source = BlastoSource(source)
    mounts = Mounts(sources or [source])
    code = source.code
    found = []

    def relative(method, p, bases):
        found.extend((method or base, prefix + p) for base, prefix in sorted(bases))

    path = r"(/[^\"'\x60\s]*)"
    name = r"(?:\w+\.)*(?:pathname|path)\b"

    # const name = path.stripPrefix("/api/auth/") followed by ["login", "logout"].includes(name).
    for m in re.finditer(r"\bconst (\w+) = [^;]*\bstripPrefix\(\s*" + QUOTE + "(/[^\"'\x60\\s]*/)" + QUOTE + r"\s*\);", code):
        body = code[m.end():].split("\n}", 1)[0]
        for names in re.finditer(r"\[([^\[\]]*)\]\s*\.includes\(\s*" + m.group(1) + r"\s*\)", body):
            found += [("", m.group(2) + item) for item in re.findall(QUOTE + "([^\"'\x60\\s]+)" + QUOTE, names.group(1))]

    # The replacements below keep the length of the code, so positions still match the source.
    # "/api/" + name is only the start of a path. Each name it loops over is a resource root, which
    # the spec covers with the root or a route under it. Any other name makes the literal a prefix.
    def joined(m):
        compared, p, variable = m.groups()
        if not compared and not re.match(r"/(api|v1)/", p):
            return m.group(0)
        loops = re.findall(r"\bfor \(const " + variable + r" of \[([^\[\]]*)\]\)", code[:m.start()]) if variable else []
        items = re.findall(QUOTE + "([^\"'\x60]+)" + QUOTE, loops[-1]) if loops else []
        found.extend(("", p + item + "*") for item in items or [""])
        return " " * len(m.group(0))

    code = re.sub("(" + name + r"\s*===?\s*)?" + QUOTE + "(/[^\"'\x60\\s]+/)" + QUOTE + r"\s*\+\s*(\w+)?", joined, code)

    # Prefix guards are not routes themselves. Take them out before reading whole literals.
    def prefix(m):
        name, method, p = m.group(1), m.group(2) or "", m.group(3)
        if p.startswith("/"):
            if p != "/":
                found.append((method, p + "*"))
        elif method:
            relative(method, p + "*", mounts.of_name(source, name, m.start()) if name else UNKNOWN)
        return " " * len(m.group(0))

    code = re.sub(r"(?:(?<![\w.])(\w+)\.)?\b(?:startsWith|stripPrefix)\(\s*" + QUOTE + "(?:(" + METHODS + r") )?([^\"'\x60\s]+)" + QUOTE, prefix, code)
    for m in re.finditer(QUOTE + "(" + METHODS + r") (/?[^\"'\x60\s]+|/)" + QUOTE, code):
        if m.group(2).startswith("/"):
            found.append((m.group(1), m.group(2)))
        else:
            relative(m.group(1), m.group(2), mounts.of_literal(source, m.start(), m.end()))
    for m in re.finditer(r"@(" + METHODS + r")\(\s*" + QUOTE + path + QUOTE, code, re.I):
        found.append((m.group(1).upper(), m.group(2)))
    # An API path counts wherever it appears, so a new way to compare or match paths is not skipped.
    for m in re.finditer(QUOTE + r"(/(?:api|v1)/[^\"'\x60\s]*)" + QUOTE, code):
        found.append(("", m.group(1)))
    # Other paths need a path comparison or a match arm. A lone "/" there checks for an empty path.
    for pattern in [name + r"\s*===?\s*" + QUOTE + path + QUOTE, QUOTE + path + QUOTE + r"\s*===?\s*" + name,
                    QUOTE + path + QUOTE + r"(?=\s*(?:\|[^=;{}]*)?=>)"]:
        found += [("", m.group(1)) for m in re.finditer(pattern, code) if m.group(1) != "/"]
    # rest, or a path without a leading slash, is what remains after a prefix.
    # record(rest, groups, actions) splits group/id/action.
    for m in re.finditer(r"(?:(?<![\w.])(rest|path)|\.rest)\s*===?\s*" + QUOTE + r"([a-z][\w:/{}.-]*)" + QUOTE, code):
        relative("", m.group(2), mounts.of_name(source, m.group(1), m.start()) if m.group(1) else UNKNOWN)
    for m in re.finditer(r"\brecord\(([^,;]*),\s*\"([a-z -]+)\"\s*,\s*\"([a-z -]+)\"\s*\)", code):
        bases = mounts.of_expression(source, m.start(1), m.end(1))
        for item in m.group(2).split() + ["{}/" + action for action in m.group(3).split() if action != "none"]:
            relative("", item, bases)
    return found


def listed(route, paths):
    """Whether the spec covers a full path, or a prefix that ends with *."""
    p = route.rpartition(" ")[2]
    return any(q.startswith(p[:-1]) for q in paths) if p.endswith("*") else p in paths


def blasto_table(root, files):
    """Yield (method, path, file) for the routes in every .blasto file.

    When the code does not show the mount of a relative path, the only mount in its file is used,
    or else the only mount in the repository. With several to choose from the path stays relative.
    No spec entry matches it then, because an entry under the wrong mount must not cover it.
    """
    sources = [BlastoSource(read(f) or "", str(f.relative_to(root))) for f in files]
    tables = [(source.name, blasto_routes(source, sources)) for source in sources]
    guards = {name: {p[:-1] for _, p in table if p.startswith("/") and p.endswith("/*")} for name, table in tables}
    everywhere = set().union(*guards.values())
    for name, table in tables:
        candidates = guards[name] or everywhere
        for method, p in table:
            if not p.startswith("/") and len(candidates) == 1:
                p = next(iter(candidates)) + p
            yield method, p, name


def code_routes(root):
    routes = {}
    files = list(walk(root))
    for method, p, rel in blasto_table(root, [f for f in files if f.suffix == ".blasto"]):
        routes.setdefault((method + " " if method else "") + (p if p.endswith("*") else norm(p)), rel)
    for file in files:
        if file.suffix == ".blasto":
            continue
        text = read(file) or ""
        rel = str(file.relative_to(root))
        dart = file.suffix == ".dart"

        def add(method, p):
            full = p
            if dart and not re.match(r"^/(api|v1)/", full):
                full = "/api" + full
            if not re.match(r"^/(api|v1)/", full):
                return
            key = (method + " " if method else "") + norm(full)
            routes.setdefault(key, rel)

        for m in re.finditer(QUOTE + "(" + METHODS + r") (/(?:api|v1)/[^\"'\x60\s]*)", text):
            add(m.group(1), m.group(2))
        for m in re.finditer(r"(?:pathname|path|url\.pathname)\s*===?\s*[\"'](/(?:api|v1)/[^\"']*)[\"']", text):
            add("", m.group(1))
        if dart:
            pattern = r"(?:request|_call|_list)\(\s*(['\"])(/[A-Za-z](?:[^'\"$]|" + INTERP + r")*)\1([^)]*)"
            for m in re.finditer(pattern, text):
                explicit = re.search(r"method:\s*'([A-Z]+)'", m.group(3))
                add(explicit.group(1) if explicit else ("POST" if re.search(r"\bdata:", m.group(3)) else "GET"), m.group(2))
    return routes

def cli_commands(root):
    commands = set()
    for file in walk(root):
        if file.suffix not in {".rs", ".blasto"}:
            continue
        for m in re.finditer(r"^ {2}blasto ([a-z][a-z-]*(?: [a-z][a-z-]*)?)", read(file) or "", re.M):
            if all(len(w) >= 2 for w in m.group(1).split(" ")):
                commands.add("blasto " + m.group(1))
    return commands


def screens(root):
    found = {}
    lib = root / "lib"
    if lib.is_dir():
        for f in sorted(lib.iterdir()):
            if re.search(r"(screen|page|view)s?\.dart$", f.name):
                found["lib/" + f.name] = f.stem.replace("_", " ")
    for pub in ["public", "website/public", "web"]:
        base = root / pub
        if base.is_dir():
            for f in sorted(base.rglob("*.html")):
                found[str(f.relative_to(root))] = f.name
    return found


def consumed(files):
    out = []
    for f in files:
        try:
            data = json.loads(read(f) or "")
        except ValueError:
            continue
        if not isinstance(data, dict):
            continue
        for c in data.get("consumes") or []:
            if not isinstance(c, dict):
                continue
            for e in (c.get("required_endpoints") or []) + (c.get("optional_endpoints") or []):
                if isinstance(e, dict) and e.get("path"):
                    out.append((c.get("service"), e.get("method", ""), e["path"]))
    return out


def find_repo(repos_dir, name):
    if not repos_dir or not name:
        return None
    for candidate in [name, "blasto-" + name, re.sub(r"^blasto-", "", name)]:
        d = Path(repos_dir) / candidate
        if (d / "spec").is_dir():
            return d
    return None


def run(root, repos_dir):
    level, problems = settings(root)
    findings = {k: [] for k in CHECKS}
    notes = list(problems)
    specs = spec_files(root)
    text = "\n".join(read(f) or "" for f in specs)

    if level["require_spec"] != "off":
        if not specs:
            findings["require_spec"].append("No BlastoSpec file found under spec/ (.blastospec or .json).")
        for doc in ["CLAUDE.md", "AGENTS.md"]:
            doc_text = read(root / doc)
            if doc_text is None:
                findings["require_spec"].append(f"{doc} is missing.")
                continue
            pointed = any(str(f.relative_to(root)) in doc_text or f.name in doc_text for f in specs)
            if not pointed and specs and re.search(r"spec/[^\s)\x60]*\.(blastospec|json)", doc_text):
                pointed = True
            if not pointed:
                findings["require_spec"].append(f"{doc} does not point at the repo's BlastoSpec.")

    if (level["coverage_check"] != "off" or level["scheduled_review"] != "off") and specs:
        gaps = []
        paths = spec_paths(text)
        routes = code_routes(root)
        for route, file in routes.items():
            if not listed(route, paths):
                known = route.rpartition(" ")[2].startswith("/")
                gaps.append(f"{route} ({file}) is not listed in the BlastoSpec." + ("" if known else " The prefix it is mounted under is unclear."))
        lower = text.lower()
        for cmd in sorted(cli_commands(root)):
            if cmd not in lower:
                gaps.append(f"CLI command '{cmd}' is not listed in the BlastoSpec.")
        for file, label in screens(root).items():
            if Path(file).name not in text and label.lower() not in lower:
                gaps.append(f"Screen {file} is not listed in the BlastoSpec.")
        if level["coverage_check"] != "off":
            findings["coverage_check"] += gaps
        if level["scheduled_review"] != "off":
            findings["scheduled_review"] += ["Drift: " + g for g in gaps]

    if level["cross_repo"] != "off":
        calls = consumed(specs)
        if not repos_dir:
            if calls:
                notes.append("cross_repo skipped: pass --repos DIR (or BLASTOSPEC_REPOS_DIR) with sibling checkouts.")
        else:
            missing = set()
            for service, method, p in calls:
                other = find_repo(repos_dir, service)
                if not other:
                    missing.add(str(service))
                    continue
                other_text = "\n".join(read(f) or "" for f in spec_files(other))
                if norm(p) not in spec_paths(other_text):
                    findings["cross_repo"].append(f"{method} {p} is called from this repo but {other.name} does not list it.")
            for service in sorted(missing):
                notes.append(f"cross_repo: no checkout found for service {service}.")

    if level["pr_reminder"] != "off":
        templates = [".github/pull_request_template.md", ".github/PULL_REQUEST_TEMPLATE.md", "docs/pull_request_template.md", "pull_request_template.md"]
        hit = next((t for t in (read(root / t) for t in templates) if t is not None), None)
        if hit is None:
            findings["pr_reminder"].append("No pull request template asks whether the BlastoSpec was updated.")
        elif not re.search("blastospec", hit, re.I):
            findings["pr_reminder"].append("The pull request template does not ask whether the BlastoSpec was updated.")
    return level, findings, notes


def main():
    root = Path(arg("--root", ".")).resolve()
    repos_dir = arg("--repos", os.environ.get("BLASTOSPEC_REPOS_DIR", ""))
    level, findings, notes = run(root, repos_dir)
    lines, fail = [], False
    for key in CHECKS:
        items, lvl = findings[key], level[key]
        if lvl == "off":
            lines.append(f"{key}: off")
        elif not items:
            lines.append(f"{key}: ok ({lvl})")
        else:
            fail = fail or lvl == "required"
            lines.append(f"{key}: {len(items)} {'failure(s)' if lvl == 'required' else 'warning(s)'}")
            lines += [f"  {'error' if lvl == 'required' else 'warning'}: {i}" for i in items]
    lines += [f"note: {n}" for n in notes]
    output = "\n".join(lines)
    print(json.dumps({"level": level, "findings": findings, "notes": notes, "fail": fail}, indent=2) if "--json" in sys.argv else output)
    report = arg("--report")
    if report:
        Path(report).write_text("# BlastoSpec drift report\n\n\x60\x60\x60\n" + output + "\n\x60\x60\x60\n", encoding="utf-8")
    if os.environ.get("GITHUB_ACTIONS"):
        for key in CHECKS:
            for item in findings[key]:
                print(f"::{'error' if level[key] == 'required' else 'warning'} title=BlastoSpec {key}::{item}")
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
