#!/usr/bin/env python3
"""Сбор метрик качества из отчётов инструментов, истории git и GitHub API.

Метрики кода берутся из отчётов на диске: Checkstyle, ESLint, JaCoCo, Vitest и JUnit-XML.
Без --strict чего нет, того нет в таблице, поэтому скрипт работает и в отдельных jobs CI
(там часть отчётов). С --strict (релиз) пропавший отчёт или сбой GitHub API останавливает сбор.

Метрики процесса и CI считаются за период (A; B]. B это момент интеграции целевого коммита:
merged_at PR, чей merge_commit_sha равен коммиту, а без такого PR время коммитера. A это та же
величина для предыдущего релиза. Событие после B в период не входит, даже если уже произошло.

Примеры:
    python3 scripts/collect_metrics.py --summary
    python3 scripts/collect_metrics.py --git --github --tag v0.6.0 --strict --json metrics.json --md metrics.md
    python3 scripts/collect_metrics.py --git --github --tag v0.3.0 --target 89ab0e8 --prev a901940 \\
        --reports /tmp/reports-89ab0e8 --strict --json metrics.json --md metrics.md
"""

from __future__ import annotations

import argparse
import datetime as dt
import glob
import json
import os
import statistics
import subprocess
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Отчёты, без которых таблица релиза неполна: путь от корня отчётов.
REQUIRED_REPORTS = (
    "server/target/checkstyle-result.xml",
    "client/reports/eslint.json",
    "server/target/site/jacoco/jacoco.xml",
    "client/coverage/coverage-summary.json",
    "server/target/surefire-reports/TEST-*.xml",
    "server/target/failsafe-reports/TEST-*.xml",
    "client/reports/junit.xml",
)


class MetricsError(Exception):
    """Сбор нельзя продолжать: данные неполны или недостоверны."""


def pct(covered: int, total: int) -> float | None:
    return round(100.0 * covered / total, 1) if total else None


def missing_reports(reports: Path) -> list[str]:
    return [p for p in REQUIRED_REPORTS if not glob.glob(str(reports / p))]


# ---------- Статический анализ ----------

def checkstyle(reports: Path) -> dict | None:
    path = reports / "server" / "target" / "checkstyle-result.xml"
    if not path.exists():
        return None
    errors = warnings = 0
    for err in ET.parse(path).getroot().iter("error"):
        if err.get("severity") == "error":
            errors += 1
        else:
            warnings += 1
    return {"errors": errors, "warnings": warnings}


def eslint(reports: Path) -> dict | None:
    path = reports / "client" / "reports" / "eslint.json"
    if not path.exists():
        return None
    files = json.loads(path.read_text(encoding="utf-8"))
    return {
        "errors": sum(f["errorCount"] for f in files),
        "warnings": sum(f["warningCount"] for f in files),
    }


# ---------- Покрытие и сложность ----------

def _counters(element) -> dict:
    return {
        c.get("type"): (int(c.get("missed")), int(c.get("covered")))
        for c in element.findall("counter")
    }


def jacoco(reports: Path) -> dict | None:
    path = reports / "server" / "target" / "site" / "jacoco" / "jacoco.xml"
    if not path.exists():
        return None
    root = ET.parse(path).getroot()
    total = _counters(root)
    line_m, line_c = total.get("LINE", (0, 0))
    br_m, br_c = total.get("BRANCH", (0, 0))
    cx_m, cx_c = total.get("COMPLEXITY", (0, 0))
    met_m, met_c = total.get("METHOD", (0, 0))
    per_method = [sum(_counters(m).get("COMPLEXITY", (0, 0))) for m in root.iter("method")]
    methods = met_m + met_c
    return {
        "line_coverage": pct(line_c, line_m + line_c),
        "branch_coverage": pct(br_c, br_m + br_c),
        "complexity_total": cx_m + cx_c,
        "complexity_avg_per_method": round((cx_m + cx_c) / methods, 2) if methods else None,
        "complexity_max_method": max(per_method, default=None),
    }


def vitest_coverage(reports: Path) -> dict | None:
    path = reports / "client" / "coverage" / "coverage-summary.json"
    if not path.exists():
        return None
    total = json.loads(path.read_text(encoding="utf-8"))["total"]
    return {"line_coverage": total["lines"]["pct"], "branch_coverage": total["branches"]["pct"]}


# ---------- Тесты ----------

def junit(reports: Path, patterns: list[str]) -> dict | None:
    files = [f for p in patterns for f in glob.glob(str(reports / p))]
    if not files:
        return None
    result = {"tests": 0, "failed": 0, "skipped": 0, "time_s": 0.0}
    for f in files:
        root = ET.parse(f).getroot()
        suites = [root] if root.tag == "testsuite" else root.findall("testsuite")
        for s in suites:
            result["tests"] += int(s.get("tests", 0))
            result["failed"] += int(s.get("failures", 0)) + int(s.get("errors", 0))
            result["skipped"] += int(s.get("skipped", 0))
            result["time_s"] += float(s.get("time", 0) or 0)
    result["passed"] = result["tests"] - result["failed"] - result["skipped"]
    result["time_s"] = round(result["time_s"], 2)
    return result


# ---------- Git ----------

def _git(*args: str, cwd: Path = ROOT) -> str:
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True,
                          encoding="utf-8", check=True).stdout


def rev_commit(rev: str, cwd: Path = ROOT) -> str:
    """Полный SHA коммита: тег разворачивается до коммита, на который он указывает."""
    return _git("rev-parse", "--verify", f"{rev}^{{commit}}", cwd=cwd).strip()


def commit_time(rev: str, cwd: Path = ROOT) -> dt.datetime:
    return _ts(_git("log", "-1", "--format=%cI", rev, cwd=cwd).strip())


def is_ancestor(older: str, newer: str, cwd: Path = ROOT) -> bool:
    done = subprocess.run(["git", "merge-base", "--is-ancestor", older, newer], cwd=cwd)
    return done.returncode == 0


def follows(prev: str, target: str, cwd: Path = ROOT) -> bool:
    """Цель продолжает prev: prev её предок, или их общий предок содержит то же дерево, что prev.

    Второй случай это релиз, слитый в master merge commit без обратного слияния в dev: v0.1.0 стоит
    на merge commit, а dev продолжилась от коммита с тем же деревом.
    """
    if is_ancestor(prev, target, cwd):
        return True
    base = _git("merge-base", prev, target, cwd=cwd).strip()
    return bool(base) and rev_tree(base, cwd) == rev_tree(prev, cwd)


def rev_tree(rev: str, cwd: Path = ROOT) -> str:
    return _git("rev-parse", f"{rev}^{{tree}}", cwd=cwd).strip()


def lines_of_code(rev: str, cwd: Path = ROOT) -> dict:
    """Непустые строки .java/.ts/.tsx в server/src и client/src, как они лежат в коммите rev."""
    # git grep выходит с кодом 1, если совпадений нет: это ноль строк, а не ошибка.
    done = subprocess.run(["git", "grep", "-c", "-I", "-E", "[^[:space:]]", rev, "--",
                           "server/src/*.java", "client/src/*.ts", "client/src/*.tsx"],
                          cwd=cwd, capture_output=True, text=True, encoding="utf-8")
    if done.returncode not in (0, 1):
        raise subprocess.CalledProcessError(done.returncode, done.args, done.stdout, done.stderr)
    out = done.stdout
    code = tests = 0
    for line in out.splitlines():
        # Формат: <rev>:<путь>:<число строк>
        path, count = line[len(rev) + 1:].rsplit(":", 1)
        is_test = "/src/test/" in path or ".test." in path
        tests += int(count) if is_test else 0
        code += 0 if is_test else int(count)
    return {"code": code, "tests": tests}


def previous_tag(tag: str | None, target: str, cwd: Path = ROOT) -> str | None:
    """Тег, с которого начинается период метрик.

    Берётся старший по версии тег v*, чей коммит предшествует целевому. Для релиза этапа (v0.2.0)
    pre-release (v0.2.0-rc.1) пропускаются, чтобы не обрезать период.
    """
    # versionsort.suffix: v0.1.0-alpha.1 считается раньше v0.1.0, как в SemVer.
    tags = _git("-c", "versionsort.suffix=-", "tag", "--list", "v*", "--sort=-v:refname", cwd=cwd).split()
    if tag and tag not in tags:
        raise MetricsError(f"тег {tag} не найден в локальном репозитории")
    target_sha = rev_commit(target, cwd)
    stable_only = tag is None or "-" not in tag
    for t in tags:
        if t == tag or (stable_only and "-" in t):
            continue
        sha = rev_commit(t, cwd)
        if sha != target_sha and follows(sha, target_sha, cwd):
            return t
    return None


# Файлы, которые пишет инструмент, а не человек: в размер коммита не входят,
# иначе один package-lock.json даёт тысячи строк и метрика перестаёт что-то значить.
GENERATED = ("package-lock.json", "mvnw", "mvnw.cmd", "maven-wrapper.properties")


def _is_generated(path: str) -> bool:
    return path.rsplit("/", 1)[-1] in GENERATED


def git_metrics(prev: str | None, target: str, cwd: Path = ROOT) -> dict:
    rng = f"{prev}..{target}" if prev else target
    log = _git("log", rng, "--no-merges", "--numstat", "--format=@%H %ct", cwd=cwd)
    commits: list[tuple[int, int]] = []  # (timestamp, changed lines)
    for line in log.splitlines():
        if line.startswith("@"):
            commits.append((int(line.split()[1]), 0))
        elif line.strip() and commits:
            added, deleted, path = line.split("\t", 2)
            if added != "-" and not _is_generated(path):
                ts, size = commits[-1]
                commits[-1] = (ts, size + int(added) + int(deleted))
    if not commits:
        return {"range": rng, "commits": 0}
    times = [c[0] for c in commits]
    # Частота по активному отрезку от первого до последнего коммита, не короче недели.
    weeks = max((max(times) - min(times)) / (7 * 24 * 3600), 1.0)
    sizes = sorted(c[1] for c in commits)
    return {
        "range": rng,
        "commits": len(commits),
        "commits_per_week": round(len(commits) / weeks, 1),
        "commit_size_avg": round(sum(sizes) / len(sizes), 1),
        "commit_size_median": statistics.median(sizes),
    }


# ---------- Период ----------

def _ts(value: str | None) -> dt.datetime | None:
    if value is None:
        return None
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(dt.timezone.utc)


def _iso(value: dt.datetime | None) -> str | None:
    return value.astimezone(dt.timezone.utc).isoformat().replace("+00:00", "Z") if value else None


def boundary(sha: str, committed_at: dt.datetime, prs: list[dict]) -> tuple[dt.datetime, str]:
    """Момент интеграции коммита: слияние его PR, иначе время коммитера.

    GitHub пишет merged_at на секунду-две позже времени коммитера слитого коммита, поэтому граница
    по одному %cI теряла бы последний PR этапа.
    """
    for p in prs:
        if p.get("merged_at") and p.get("merge_commit_sha") == sha:
            return _ts(p["merged_at"]), f"merged_at PR #{p['number']}"
    return committed_at, "время коммитера"


def _in(t: dt.datetime | None, start: dt.datetime | None, end: dt.datetime) -> bool:
    return t is not None and (start is None or t > start) and t <= end


# ---------- Pull requests ----------

def pr_metrics(prs: list[dict], start: dt.datetime | None, end: dt.datetime) -> dict:
    """Поток PR за период (start; end] и запас открытых на end.

    Состояние PR берётся по его временам, а не по полю state: state показывает сегодняшний день.
    """
    created = [p for p in prs if _in(_ts(p["created_at"]), start, end)]
    closed = [p for p in prs if _in(_ts(p.get("closed_at")), start, end)]
    merged = [p for p in prs if _in(_ts(p.get("merged_at")), start, end)]
    open_at_end = [
        p for p in prs
        if _ts(p["created_at"]) <= end and not (p.get("closed_at") and _ts(p["closed_at"]) <= end)
    ]
    # Время жизни ветки задачи: от открытия PR в dev до слияния, включая PR, открытые до start.
    to_dev = [p for p in merged if p["base"]["ref"] == "dev"]
    lifetimes = [(_ts(p["merged_at"]) - _ts(p["created_at"])).total_seconds() / 3600 for p in to_dev]
    return {
        "prs_created": len(created),
        "prs_closed": len(closed),
        "prs_merged": len(merged),
        "prs_open": len(open_at_end),
        "merged_prs": sorted(p["number"] for p in merged),
        "merged_to_dev_prs": sorted(p["number"] for p in to_dev),
        "open_prs_at_end": sorted(p["number"] for p in open_at_end),
        "branch_lifetime_avg_h": round(sum(lifetimes) / len(lifetimes), 2) if lifetimes else None,
    }


# ---------- CI ----------

def ci_metrics(runs: list[dict], start: dt.datetime | None, end: dt.datetime) -> dict:
    """Запуски CI за период (start; end].

    runs: [{"id", "attempts": [{"attempt", "conclusion", "started_at", "completed_at"}]}],
    где completed_at это конец последнего job попытки, None для незавершённой.
    Запуск считается один раз, в периоде своего первого завершения. Итог запуска даёт последняя
    попытка, завершённая к end: повтор после end прошлое не исправляет. Доля успехов считается
    по success и failure, остальные исходы (cancelled, timed_out...) выводятся отдельно.
    """
    counted = success = failure = retried = first_success = first_finished = 0
    other: dict[str, int] = {}
    durations: list[float] = []
    run_ids: list[int] = []
    for run in runs:
        done = sorted(
            (a for a in run["attempts"] if a.get("completed_at") and _ts(a["completed_at"]) <= end),
            key=lambda a: a["attempt"],
        )
        if not done:
            continue
        first_completion = min(_ts(a["completed_at"]) for a in done)
        if not _in(first_completion, start, end):
            continue
        counted += 1
        run_ids.append(run["id"])
        retried += 1 if len(done) > 1 else 0
        last = done[-1]
        if last["conclusion"] == "success":
            success += 1
            durations.append((_ts(last["completed_at"]) - _ts(last["started_at"])).total_seconds())
        elif last["conclusion"] == "failure":
            failure += 1
        else:
            other[last["conclusion"]] = other.get(last["conclusion"], 0) + 1
        first = done[0]
        if first["attempt"] == 1 and first["conclusion"] in ("success", "failure"):
            first_finished += 1
            first_success += first["conclusion"] == "success"
    return {
        "ci_runs": counted,
        "ci_runs_success": success,
        "ci_runs_failure": failure,
        "ci_runs_other": other,
        "ci_runs_retried": retried,
        "ci_success_rate": pct(success, success + failure),
        "ci_first_attempt_success_rate": pct(first_success, first_finished),
        "ci_duration_avg_s": round(sum(durations) / len(durations)) if durations else None,
        "ci_run_ids": sorted(run_ids),
    }


def attempt_from_jobs(attempt: int, conclusion: str | None, started_at: str, jobs: list[dict]) -> dict:
    """Попытка запуска: конец это последний completed_at её jobs.

    API jobs повторной попытки повторяет строки jobs, не перезапущенных в ней, со старыми временами;
    такие строки (начатые до попытки) не входят.
    """
    start = _ts(started_at)
    own = [j for j in jobs if j.get("started_at") and _ts(j["started_at"]) >= start]
    ends = [_ts(j["completed_at"]) for j in own if j.get("completed_at")]
    finished = conclusion is not None and own and len(ends) == len(own)
    return {
        "attempt": attempt,
        "conclusion": conclusion,
        "started_at": started_at,
        "completed_at": _iso(max(ends)) if finished else None,
    }


# ---------- GitHub API ----------

class GitHub:
    def __init__(self, repo: str, token: str):
        self.repo = repo
        self.token = token

    def get(self, path: str) -> dict | list:
        url = path if path.startswith("https://") else f"https://api.github.com/repos/{self.repo}{path}"
        req = urllib.request.Request(url, headers={
            "Authorization": f"Bearer {self.token}",
            "Accept": "application/vnd.github+json",
        })
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.load(resp)
        except (urllib.error.URLError, TimeoutError, ValueError) as e:
            raise MetricsError(f"GitHub API {path}: {e}") from e

    def pages(self, path: str, key: str | None = None) -> list:
        """Все элементы списка: страницы по 100, пока страница не окажется неполной."""
        sep = "&" if "?" in path else "?"
        items: list = []
        for page in range(1, 1000):
            data = self.get(f"{path}{sep}per_page=100&page={page}")
            chunk = data[key] if key else data
            items.extend(chunk)
            if len(chunk) < 100:
                if key and "total_count" in data and data["total_count"] != len(items):
                    raise MetricsError(f"{path}: получено {len(items)} из {data['total_count']}")
                return items
        raise MetricsError(f"{path}: слишком много страниц")

    def pulls(self) -> list[dict]:
        prs = self.pages("/pulls?state=all&sort=created&direction=asc")
        if len({p["number"] for p in prs}) != len(prs):
            raise MetricsError("список PR содержит повторы: он менялся во время выгрузки, повтори сбор")
        return prs

    def reopened_prs(self, until: dt.datetime) -> list[int]:
        events = self.pages("/issues/events")
        return sorted({e["issue"]["number"] for e in events
                       if e["event"] == "reopened" and "pull_request" in e["issue"]
                       and _ts(e["created_at"]) <= until})

    def ci_runs(self, since: dt.datetime | None, until: dt.datetime) -> list[dict]:
        runs = self.pages("/actions/workflows/ci.yml/runs", "workflow_runs")
        if len({r["id"] for r in runs}) != len(runs):
            raise MetricsError("список запусков CI содержит повторы: повтори сбор")
        result = []
        for r in runs:
            # Созданный после конца периода запуск в период не завершился, а последний раз
            # обновлённый до начала периода в нём не завершался: jobs таких не запрашиваются.
            if _ts(r["created_at"]) > until or (since and _ts(r["updated_at"]) <= since):
                continue
            attempts = []
            for n in range(1, r["run_attempt"] + 1):
                a = r if n == r["run_attempt"] else self.get(f"/actions/runs/{r['id']}/attempts/{n}")
                jobs = self.pages(f"/actions/runs/{r['id']}/attempts/{n}/jobs", "jobs")
                conclusion = a["conclusion"] if a["status"] == "completed" else None
                attempts.append(attempt_from_jobs(n, conclusion, a["run_started_at"], jobs))
            result.append({"id": r["id"], "attempts": attempts})
        return result


def github_metrics(gh: GitHub, target_sha: str, target_time: dt.datetime,
                   prev_sha: str | None, prev_time: dt.datetime | None) -> dict:
    prs = gh.pulls()
    end, end_source = boundary(target_sha, target_time, prs)
    start, start_source = boundary(prev_sha, prev_time, prs) if prev_sha else (None, None)
    reopened = gh.reopened_prs(end)
    return {
        "period_start": _iso(start),
        "period_start_source": start_source,
        "period_end": _iso(end),
        "period_end_source": end_source,
        # closed_at переоткрытого PR это его последнее закрытие: такие PR нужно проверить вручную.
        "reopened_prs": reopened,
        **pr_metrics(prs, start, end),
        **ci_metrics(gh.ci_runs(start, end), start, end),
    }


# ---------- Сборка и вывод ----------

def collect(with_git: bool, with_github: bool, tag: str | None, *, reports: Path = ROOT,
            target: str = "HEAD", prev: str | None = None, strict: bool = False) -> dict:
    if strict:
        missing = missing_reports(reports)
        if missing:
            raise MetricsError("нет отчётов: " + ", ".join(missing))
    metrics: dict = {"tag": tag}
    if with_git or with_github:
        target_sha = rev_commit(target)
        metrics["commit"] = target_sha
        metrics["committed_at"] = _iso(commit_time(target_sha))
    else:
        metrics["commit"] = os.environ.get("GITHUB_SHA")
    metrics["collected_at"] = _iso(dt.datetime.now(dt.timezone.utc).replace(microsecond=0))
    metrics.update({
        "checkstyle": checkstyle(reports),
        "eslint": eslint(reports),
        "server_coverage": jacoco(reports),
        "client_coverage": vitest_coverage(reports),
        "server_unit_tests": junit(reports, ["server/target/surefire-reports/TEST-*.xml"]),
        "server_integration_tests": junit(reports, ["server/target/failsafe-reports/TEST-*.xml"]),
        "client_tests": junit(reports, ["client/reports/junit.xml"]),
    })
    if not (with_git or with_github):
        return metrics
    metrics["lines_of_code"] = lines_of_code(target_sha)
    if prev is None:
        prev = previous_tag(tag, target_sha)
        metrics["previous_tag"] = prev
    else:
        metrics["previous_tag"] = prev if _git("tag", "--list", prev).strip() else None
    prev_sha = rev_commit(prev) if prev else None
    if prev_sha and not follows(prev_sha, target_sha):
        raise MetricsError(f"{prev} не предшествует {target}: период не определён")
    metrics["previous_commit"] = prev_sha
    if with_git:
        metrics["git"] = git_metrics(prev_sha, target_sha)
    if with_github:
        repo, token = os.environ.get("GITHUB_REPOSITORY"), os.environ.get("GITHUB_TOKEN")
        if not (repo and token):
            raise MetricsError("для --github нужны GITHUB_REPOSITORY и GITHUB_TOKEN")
        metrics["github"] = github_metrics(
            GitHub(repo, token), target_sha, commit_time(target_sha),
            prev_sha, commit_time(prev_sha) if prev_sha else None,
        )
    return metrics


def _num(value: object) -> str:
    """Число в русской записи: десятичная запятая."""
    return str(value).replace(".", ",") if isinstance(value, float) else str(value)


def markdown(m: dict) -> str:
    rows: list[tuple[str, object, str]] = []

    def add(name: str, value: object, source: str) -> None:
        if value is not None:
            rows.append((name, value, source))

    if m.get("checkstyle"):
        c = m["checkstyle"]
        add("Ошибки / предупреждения линтера (сервер)", f"{c['errors']} / {c['warnings']}", "Checkstyle")
    if m.get("eslint"):
        e = m["eslint"]
        add("Ошибки / предупреждения линтера (клиент)", f"{e['errors']} / {e['warnings']}", "ESLint")
    if m.get("server_coverage"):
        s = m["server_coverage"]
        add("Покрытие строк (сервер), %", _num(s["line_coverage"]), "JaCoCo")
        add("Покрытие ветвлений (сервер), %", _num(s["branch_coverage"]), "JaCoCo")
        add("Цикломатическая сложность: средняя на метод", _num(s["complexity_avg_per_method"]), "JaCoCo")
        add("Цикломатическая сложность: максимум на метод", s["complexity_max_method"], "JaCoCo")
    if m.get("client_coverage"):
        c = m["client_coverage"]
        add("Покрытие строк (клиент), %", _num(c["line_coverage"]), "Vitest (v8)")
        add("Покрытие ветвлений (клиент), %", _num(c["branch_coverage"]), "Vitest (v8)")
    for key, label, tool in (
        ("server_unit_tests", "модульные (сервер)", "JUnit 5"),
        ("server_integration_tests", "интеграционные (сервер)", "JUnit 5 + Testcontainers"),
        ("client_tests", "клиент", "Vitest"),
    ):
        t = m.get(key)
        if t:
            add(f"Тесты {label}: прошло / упало / пропущено", f"{t['passed']} / {t['failed']} / {t['skipped']}", tool)
            add(f"Время тестов {label}, с", _num(t["time_s"]), tool)
    if m.get("lines_of_code"):
        loc = m["lines_of_code"]
        add("Строк кода: программа / тесты", f"{loc['code']} / {loc['tests']}", "git grep по коммиту")
    g = m.get("git")
    if g:
        add("Коммитов без merge за период", g["commits"], f"git log {_short_range(g['range'])}")
        if g.get("commits"):
            add("Частота коммитов, в неделю", _num(g["commits_per_week"]),
                "git log: коммиты / max(1 неделя, от первого до последнего коммита)")
            add("Размер коммита: среднее / медиана, строк",
                f"{_num(g['commit_size_avg'])} / {_num(g['commit_size_median'])}", "git log")
    gh = m.get("github")
    if gh and gh.get("period_start"):
        hours = (_ts(gh["period_end"]) - _ts(gh["period_start"])).total_seconds() / 3600
        add("Длительность периода, ч", _num(round(hours, 1)), "границы периода")
    if gh:
        other = sum(gh["ci_runs_other"].values())
        add("Доля успешных запусков CI, %", _num(gh["ci_success_rate"]) if gh["ci_success_rate"] is not None else "нет данных",
            f"GitHub Actions: {gh['ci_runs_success']} успешных, {gh['ci_runs_failure']} с ошибкой"
            + (f", ещё {other} отменено или прервано" if other else ""))
        add("Доля успешных запусков CI с первой попытки, %", _num(gh["ci_first_attempt_success_rate"])
            if gh["ci_first_attempt_success_rate"] is not None else "нет данных",
            f"GitHub Actions: повторов {gh['ci_runs_retried']}")
        add("Среднее время успешного пайплайна CI, с", gh["ci_duration_avg_s"]
            if gh["ci_duration_avg_s"] is not None else "нет данных", "GitHub Actions, jobs попытки")
        add("Pull requests: создано / закрыто (из них слито) за период",
            f"{gh['prs_created']} / {gh['prs_closed']} ({gh['prs_merged']})", "GitHub API")
        add("Pull requests открыто на конец периода", gh["prs_open"], "GitHub API")
        add("Время жизни ветки (от PR в dev до слияния), ч", _num(gh["branch_lifetime_avg_h"])
            if gh["branch_lifetime_avg_h"] is not None else "нет данных", "GitHub API")

    title = f"## Метрики качества{' ' + m['tag'] if m.get('tag') else ''}\n\n"
    if m.get("commit") and (g or gh):
        title += f"Коммит `{m['commit'][:7]}` ({m.get('committed_at')}). Собрано {m['collected_at']}.\n"
    if gh:
        start = (f"{gh['period_start']} ({gh['period_start_source']}"
                 f"{', ' + m['previous_tag'] if m.get('previous_tag') else ''})"
                 if gh["period_start"] else "начало проекта")
        title += (f"Метрики процесса и CI за период после {start} "
                  f"до {gh['period_end']} включительно ({gh['period_end_source']}).\n")
    elif g:
        prev = m.get("previous_tag")
        title += f"Метрики процесса за период {'с тега ' + prev if prev else 'с начала проекта'}.\n"
    if g or gh:
        title += "\n"
    if not rows:
        return title + "Отчётов для метрик не найдено.\n"
    table = "| Метрика | Значение | Источник |\n|---|---|---|\n"
    table += "".join(f"| {n} | {v} | {s} |\n" for n, v, s in rows)
    return title + table


def _short_range(rng: str) -> str:
    return "..".join(part[:7] for part in rng.split(".."))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--git", action="store_true", help="метрики процесса из git log")
    parser.add_argument("--github", action="store_true", help="метрики CI и PR из GitHub API")
    parser.add_argument("--tag", help="тег релиза, для которого снимаются метрики")
    parser.add_argument("--target", default=os.environ.get("GITHUB_SHA") or "HEAD",
                        help="коммит релиза (по умолчанию GITHUB_SHA или HEAD)")
    parser.add_argument("--prev", help="коммит или тег начала периода (по умолчанию предыдущий тег)")
    parser.add_argument("--reports", type=Path, default=ROOT, help="корень с отчётами server/target, client/...")
    parser.add_argument("--strict", action="store_true",
                        help="ошибка, если нет обязательного отчёта или GitHub API не ответил")
    parser.add_argument("--json", help="куда записать метрики в JSON")
    parser.add_argument("--md", help="куда записать таблицу Markdown")
    parser.add_argument("--summary", action="store_true", help="добавить таблицу в сводку job GitHub Actions")
    args = parser.parse_args()

    try:
        m = collect(args.git, args.github, args.tag, reports=args.reports,
                    target=args.target, prev=args.prev, strict=args.strict)
    except (MetricsError, subprocess.CalledProcessError) as e:
        sys.exit(f"Метрики не собраны: {e}")
    md = markdown(m)
    if args.json:
        Path(args.json).write_text(json.dumps(m, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    if args.md:
        Path(args.md).write_text(md, encoding="utf-8", newline="\n")
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if args.summary and summary:
        with open(summary, "a", encoding="utf-8") as f:
            f.write(md + "\n")
    if not (args.json or args.md) or not summary:
        print(md)


if __name__ == "__main__":
    main()
