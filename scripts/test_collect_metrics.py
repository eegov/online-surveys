"""Тесты scripts/collect_metrics.py: периоды метрик, PR, CI, git и проверка полноты отчётов.

Запуск: python -m unittest discover -s scripts -p "test_*.py"
"""

from __future__ import annotations

import datetime as dt
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import collect_metrics as cm  # noqa: E402

UTC = dt.timezone.utc


def t(value: str) -> dt.datetime:
    return cm._ts(value)


def pr(number, created, closed=None, merged=None, base="dev", state="closed", sha=None):
    return {"number": number, "created_at": created, "closed_at": closed, "merged_at": merged,
            "base": {"ref": base}, "state": state, "merge_commit_sha": sha}


def attempt(n, conclusion, started, completed):
    return {"attempt": n, "conclusion": conclusion, "started_at": started, "completed_at": completed}


# Границы срезов из истории проекта: #28 закрывает v0.2.0, #37 закрывает v0.3.0.
B1 = "2026-12-15T21:13:40Z"
B2 = "2026-12-16T00:29:04Z"


class BoundaryTest(unittest.TestCase):
    def test_merge_time_of_own_pr_is_used_instead_of_commit_time(self):
        prs = [pr(28, "2026-12-15T21:00:00Z", B1, B1, sha="a901940")]
        end, source = cm.boundary("a901940", t("2026-12-15T21:13:39Z"), prs)
        self.assertEqual(end, t(B1))
        self.assertEqual(source, "merged_at PR #28")

    def test_commit_time_is_used_without_pr(self):
        end, source = cm.boundary("abc", t("2026-12-15T22:13:39+01:00"), [pr(1, B1, B1, B1, sha="other")])
        self.assertEqual(end, t("2026-12-15T21:13:39Z"))
        self.assertEqual(source, "время коммитера")

    def test_time_zones_are_compared_as_instants(self):
        # 22:13:39+01:00 и 01:13:39+04:00 следующего дня это один момент.
        self.assertEqual(t("2026-12-15T22:13:39+01:00"), t("2026-12-16T01:13:39+04:00"))
        self.assertTrue(cm._in(t("2026-12-16T01:13:39+04:00"), None, t("2026-12-15T21:13:39Z")))


class PullRequestTest(unittest.TestCase):
    def test_last_pr_of_stage_belongs_to_its_period_only(self):
        # Отсечение по времени коммита (21:13:39) потеряло бы #28, слитый в 21:13:40.
        prs = [pr(28, "2026-12-15T20:00:00Z", B1, B1)]
        first = cm.pr_metrics(prs, None, t(B1))
        second = cm.pr_metrics(prs, t(B1), t(B2))
        self.assertEqual(first["merged_prs"], [28])
        self.assertEqual(second["merged_prs"], [])

    def test_pr_opened_before_period_counts_with_full_lifetime(self):
        # #27 открыт до границы v0.2.0 и слит после: старый отбор по created_at его терял.
        prs = [pr(27, "2026-12-15T20:38:05Z", "2026-12-15T21:24:17Z", "2026-12-15T21:24:17Z")]
        first = cm.pr_metrics(prs, None, t(B1))
        second = cm.pr_metrics(prs, t(B1), t(B2))
        self.assertEqual(first["open_prs_at_end"], [27])
        self.assertEqual(first["prs_merged"], 0)
        self.assertEqual(second["merged_to_dev_prs"], [27])
        self.assertEqual(second["prs_created"], 0)
        self.assertEqual(second["branch_lifetime_avg_h"], round((46 * 60 + 12) / 3600, 2))

    def test_future_merge_is_not_seen_at_period_end(self):
        # Сегодня PR закрыт и слит, но на конец периода он был открыт.
        prs = [pr(42, "2026-12-16T16:47:23Z", "2026-12-16T17:10:00Z", "2026-12-16T17:10:00Z")]
        m = cm.pr_metrics(prs, t("2026-12-16T16:19:53Z"), t("2026-12-16T16:58:03Z"))
        self.assertEqual((m["prs_created"], m["prs_closed"], m["prs_merged"], m["prs_open"]), (1, 0, 0, 1))
        self.assertIsNone(m["branch_lifetime_avg_h"])

    def test_pr_created_after_period_is_ignored(self):
        prs = [pr(50, "2026-12-17T00:00:00Z", state="open")]
        m = cm.pr_metrics(prs, t(B1), t(B2))
        self.assertEqual((m["prs_created"], m["prs_open"]), (0, 0))

    def test_closed_without_merge_and_release_prs_stay_out_of_lifetime(self):
        prs = [
            pr(14, "2026-12-15T10:00:00Z", "2026-12-15T11:00:00Z"),
            pr(13, "2026-12-15T10:00:00Z", "2026-12-15T12:00:00Z", "2026-12-15T12:00:00Z", base="master"),
            pr(17, "2026-12-15T10:00:00Z", "2026-12-15T10:30:00Z", "2026-12-15T10:30:00Z"),
        ]
        m = cm.pr_metrics(prs, None, t(B1))
        self.assertEqual((m["prs_closed"], m["prs_merged"]), (3, 2))
        self.assertEqual(m["merged_to_dev_prs"], [17])
        self.assertEqual(m["branch_lifetime_avg_h"], 0.5)

    def test_consecutive_periods_count_each_merge_once(self):
        prs = [pr(n, "2026-12-15T00:00:00Z", m, m) for n, m in
               ((20, "2026-12-15T12:00:00Z"), (28, B1), (29, "2026-12-15T23:00:00Z"), (37, B2))]
        first = cm.pr_metrics(prs, None, t(B1))["merged_prs"]
        second = cm.pr_metrics(prs, t(B1), t(B2))["merged_prs"]
        self.assertEqual((first, second), ([20, 28], [29, 37]))


class CiTest(unittest.TestCase):
    START = t(B1)
    END = t(B2)

    def metrics(self, *runs):
        return cm.ci_metrics([{"id": i, "attempts": list(a)} for i, a in enumerate(runs, 1)],
                             self.START, self.END)

    def test_run_counts_once_in_period_of_first_completion(self):
        # Первая попытка завершилась в v0.2.0, повтор в следующем периоде её не переносит.
        run = [attempt(1, "failure", "2026-12-15T21:10:00Z", "2026-12-15T21:12:00Z"),
               attempt(2, "success", "2026-12-15T22:00:00Z", "2026-12-15T22:02:00Z")]
        self.assertEqual(self.metrics(run)["ci_runs"], 0)
        first = cm.ci_metrics([{"id": 1, "attempts": run}], None, t(B1))
        self.assertEqual((first["ci_runs"], first["ci_runs_failure"], first["ci_runs_retried"]), (1, 1, 0))

    def test_run_started_before_period_and_finished_inside_is_counted(self):
        m = self.metrics([attempt(1, "success", "2026-12-15T21:12:00Z", "2026-12-15T21:15:00Z")])
        self.assertEqual((m["ci_runs"], m["ci_duration_avg_s"]), (1, 180))

    def test_retry_inside_period_gives_result_of_last_attempt(self):
        # Как 49683788102 на 89ab0e8, если бы обе попытки были внутри периода.
        m = self.metrics([attempt(1, "failure", "2026-12-15T22:00:00Z", "2026-12-15T22:04:03Z"),
                          attempt(2, "success", "2026-12-15T22:04:23Z", "2026-12-15T22:05:11Z")])
        self.assertEqual((m["ci_runs_success"], m["ci_runs_failure"], m["ci_runs_retried"]), (1, 0, 1))
        self.assertEqual(m["ci_success_rate"], 100.0)
        self.assertEqual(m["ci_first_attempt_success_rate"], 0.0)
        self.assertEqual(m["ci_duration_avg_s"], 48)

    def test_retry_after_period_end_does_not_change_past(self):
        m = self.metrics([attempt(1, "failure", "2026-12-16T00:20:00Z", "2026-12-16T00:25:00Z"),
                          attempt(2, "success", "2026-12-16T00:33:29Z", "2026-12-16T00:34:17Z")])
        self.assertEqual((m["ci_runs_failure"], m["ci_runs_success"], m["ci_runs_retried"]), (1, 0, 0))
        self.assertEqual(m["ci_success_rate"], 0.0)

    def test_cancelled_runs_are_reported_outside_success_rate(self):
        m = self.metrics([attempt(1, "cancelled", "2026-12-15T22:00:00Z", "2026-12-15T22:01:00Z")],
                         [attempt(1, "success", "2026-12-15T22:00:00Z", "2026-12-15T22:02:00Z")])
        self.assertEqual((m["ci_runs"], m["ci_runs_other"], m["ci_success_rate"]), (2, {"cancelled": 1}, 100.0))

    def test_unfinished_and_future_runs_are_ignored(self):
        m = self.metrics([attempt(1, None, "2026-12-16T00:28:00Z", None)],
                         [attempt(1, "success", "2026-12-16T00:29:06Z", "2026-12-16T00:33:09Z")])
        self.assertEqual(m["ci_runs"], 0)

    def test_empty_period_has_no_rates(self):
        m = self.metrics()
        self.assertEqual((m["ci_success_rate"], m["ci_duration_avg_s"]), (None, None))
        self.assertIn("нет данных", cm.markdown({"tag": "v0.0.0", "collected_at": "now", "github": {
            "period_start": None, "period_end": B1, "period_end_source": "x",
            "ci_runs_other": {}, "ci_runs_success": 0, "ci_runs_failure": 0, "ci_runs_retried": 0,
            "ci_first_attempt_success_rate": None, "prs_created": 0, "prs_closed": 0, "prs_merged": 0,
            "prs_open": 0, **m, "branch_lifetime_avg_h": None}}))

    def test_markdown_shows_period_length_next_to_weekly_rate(self):
        m = self.metrics()
        md = cm.markdown({"tag": "v0.3.0", "collected_at": "now",
                          "git": {"range": "a..b", "commits": 10, "commits_per_week": 10.0,
                                  "commit_size_avg": 1.0, "commit_size_median": 1},
                          "github": {**m, "period_start": B1, "period_start_source": "x", "period_end": B2,
                                     "period_end_source": "y", "prs_created": 0, "prs_closed": 0,
                                     "prs_merged": 0, "prs_open": 0, "branch_lifetime_avg_h": None}})
        self.assertIn("| Длительность периода, ч | 3,3 |", md)
        self.assertIn("max(1 неделя", md)

    def test_attempt_end_ignores_jobs_copied_from_earlier_attempt(self):
        jobs = [
            {"started_at": "2026-12-16T00:29:10Z", "completed_at": "2026-12-16T00:31:00Z"},  # из попытки 1
            {"started_at": "2026-12-16T00:33:35Z", "completed_at": "2026-12-16T00:34:17Z"},
        ]
        a = cm.attempt_from_jobs(2, "success", "2026-12-16T00:33:29Z", jobs)
        self.assertEqual(a["completed_at"], "2026-12-16T00:34:17Z")

    def test_attempt_with_running_job_is_unfinished(self):
        jobs = [{"started_at": "2026-12-16T00:33:35Z", "completed_at": None}]
        self.assertIsNone(cm.attempt_from_jobs(1, None, "2026-12-16T00:33:29Z", jobs)["completed_at"])


class FakeGitHub(cm.GitHub):
    def __init__(self, pages):
        super().__init__("o/r", "token")
        self.responses = pages
        self.calls = []

    def get(self, path):
        self.calls.append(path)
        response = self.responses[len(self.calls) - 1]
        if isinstance(response, Exception):
            raise response
        return response


class PaginationTest(unittest.TestCase):
    def test_all_pages_are_read_beyond_ten(self):
        pages = [[{"number": p * 100 + i} for i in range(100)] for p in range(11)] + [[{"number": 9999}]]
        gh = FakeGitHub(pages)
        self.assertEqual(len(gh.pages("/pulls?state=all")), 1101)
        self.assertEqual(len(gh.calls), 12)

    def test_total_count_mismatch_stops_collection(self):
        gh = FakeGitHub([{"total_count": 150, "workflow_runs": [{"id": 1}]}])
        with self.assertRaises(cm.MetricsError):
            gh.pages("/actions/workflows/ci.yml/runs", "workflow_runs")

    def test_duplicate_pull_requests_stop_collection(self):
        gh = FakeGitHub([[{"number": 1}, {"number": 1}]])
        with self.assertRaises(cm.MetricsError):
            gh.pulls()

    def test_api_error_stops_collection(self):
        gh = cm.GitHub("o/r", "token")
        gh.get = FakeGitHub([cm.MetricsError("403")]).get
        with self.assertRaises(cm.MetricsError):
            gh.pages("/pulls")


class GitHubClientTest(unittest.TestCase):
    def test_http_error_becomes_metrics_error(self):
        import io
        import urllib.error
        from unittest import mock

        error = urllib.error.HTTPError("https://api.github.com/x", 403, "rate limit", {}, io.BytesIO(b""))
        with mock.patch.object(cm.urllib.request, "urlopen", side_effect=error):
            with self.assertRaises(cm.MetricsError):
                cm.GitHub("o/r", "token").get("/pulls")

    def test_ci_runs_take_old_attempts_from_api_and_skip_runs_outside_period(self):
        def job(start, end):
            return {"started_at": start, "completed_at": end}

        runs = {"total_count": 3, "workflow_runs": [
            # Повторён: попытка 2 описана самим запуском, попытка 1 запрашивается отдельно.
            {"id": 1, "run_attempt": 2, "status": "completed", "conclusion": "success",
             "created_at": "2026-12-15T22:00:00Z", "updated_at": "2026-12-15T22:10:00Z",
             "run_started_at": "2026-12-15T22:05:00Z"},
            # Создан после конца периода.
            {"id": 2, "run_attempt": 1, "status": "completed", "conclusion": "success",
             "created_at": "2026-12-16T01:00:00Z", "updated_at": "2026-12-16T01:05:00Z",
             "run_started_at": "2026-12-16T01:00:00Z"},
            # Последний раз обновлён до начала периода.
            {"id": 3, "run_attempt": 1, "status": "completed", "conclusion": "failure",
             "created_at": "2026-12-15T20:00:00Z", "updated_at": "2026-12-15T20:05:00Z",
             "run_started_at": "2026-12-15T20:00:00Z"},
        ]}
        gh = FakeGitHub([
            runs,
            {"run_attempt": 1, "status": "completed", "conclusion": "failure",
             "run_started_at": "2026-12-15T22:00:00Z"},
            {"total_count": 1, "jobs": [job("2026-12-15T22:00:10Z", "2026-12-15T22:02:00Z")]},
            {"total_count": 2, "jobs": [job("2026-12-15T22:00:10Z", "2026-12-15T22:02:00Z"),
                                        job("2026-12-15T22:05:10Z", "2026-12-15T22:07:00Z")]},
        ])
        result = gh.ci_runs(t(B1), t(B2))
        self.assertEqual(gh.calls[1:], ["/actions/runs/1/attempts/1",
                                        "/actions/runs/1/attempts/1/jobs?per_page=100&page=1",
                                        "/actions/runs/1/attempts/2/jobs?per_page=100&page=1"])
        self.assertEqual(result, [{"id": 1, "attempts": [
            attempt(1, "failure", "2026-12-15T22:00:00Z", "2026-12-15T22:02:00Z"),
            attempt(2, "success", "2026-12-15T22:05:00Z", "2026-12-15T22:07:00Z"),
        ]}])


class GitRepoTest(unittest.TestCase):
    """Проверки на временном репозитории."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.git("init", "-q", "-b", "dev")
        self.git("config", "user.email", "t@example.com")
        self.git("config", "user.name", "t")
        self.git("config", "commit.gpgsign", "false")
        self.git("config", "core.hooksPath", "/dev/null")
        self.git("config", "tag.gpgsign", "false")

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def git(self, *args):
        return cm._git(*args, cwd=self.dir).strip()

    def commit(self, path, text, message="c"):
        f = self.dir / path
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(text, encoding="utf-8")
        self.git("add", path)
        self.git("commit", "-q", "-m", message)
        return self.git("rev-parse", "HEAD")

    def test_previous_tag_skips_prereleases_and_unrelated_tags(self):
        self.commit("a.txt", "1")
        self.git("tag", "-a", "v0.1.0", "-m", "v0.1.0")
        self.commit("a.txt", "2")
        self.git("tag", "-a", "v0.2.0-rc.1", "-m", "rc")
        self.git("switch", "-q", "-c", "side")
        self.commit("b.txt", "x")
        self.git("tag", "v0.9.0")  # не предок цели
        self.git("switch", "-q", "dev")
        target = self.commit("a.txt", "3")
        self.git("tag", "-a", "v0.2.0", "-m", "v0.2.0")
        self.assertEqual(cm.previous_tag("v0.2.0", target, self.dir), "v0.1.0")
        # Ручной запуск без тега: тег на самой цели не считается началом периода.
        self.assertEqual(cm.previous_tag(None, target, self.dir), "v0.1.0")

    def test_release_merged_into_master_without_back_merge_still_starts_period(self):
        # Как v0.1.0: merge commit dev -> master не вливали обратно, dev продолжилась от своего коммита.
        self.commit("a.txt", "0")
        self.git("branch", "master")
        self.commit("a.txt", "1")
        self.git("switch", "-q", "master")
        self.git("merge", "-q", "--no-ff", "dev", "-m", "release")
        self.git("tag", "-a", "v0.1.0", "-m", "v0.1.0")
        self.git("switch", "-q", "dev")
        target = self.commit("a.txt", "2")
        self.assertFalse(cm.is_ancestor("v0.1.0", target, self.dir))
        self.assertTrue(cm.follows("v0.1.0", target, self.dir))
        self.assertEqual(cm.previous_tag(None, target, self.dir), "v0.1.0")
        # Если в master после слияния появилось своё содержимое, период не определён.
        self.git("switch", "-q", "master")
        self.commit("m.txt", "master only")
        self.git("tag", "v0.1.1")
        self.assertFalse(cm.follows("v0.1.1", target, self.dir))

    def test_prerelease_starts_after_previous_prerelease(self):
        self.commit("a.txt", "1")
        self.git("tag", "v0.1.0-alpha.1")
        target = self.commit("a.txt", "2")
        self.git("tag", "v0.1.0-alpha.2")
        self.assertEqual(cm.previous_tag("v0.1.0-alpha.2", target, self.dir), "v0.1.0-alpha.1")

    def test_unknown_tag_is_an_error(self):
        target = self.commit("a.txt", "1")
        self.git("tag", "v0.1.0")
        with self.assertRaises(cm.MetricsError):
            cm.previous_tag("v0.5.0", target, self.dir)

    def test_lines_of_code_come_from_target_commit_not_working_tree(self):
        target = self.commit("server/src/main/java/A.java", "class A {\n\n  int x;\n}\n")
        self.commit("client/src/App.test.tsx", "it('x', () => {});\n")
        (self.dir / "server/src/main/java/A.java").write_text("changed\n" * 50, encoding="utf-8")
        self.assertEqual(cm.lines_of_code(target, self.dir), {"code": 3, "tests": 0})
        head = self.git("rev-parse", "HEAD")
        self.assertEqual(cm.lines_of_code(head, self.dir), {"code": 3, "tests": 1})

    def test_lines_of_code_of_commit_without_sources_is_zero(self):
        target = self.commit("README.md", "text\n")
        self.assertEqual(cm.lines_of_code(target, self.dir), {"code": 0, "tests": 0})

    def test_git_metrics_use_explicit_range_without_merges_and_generated_files(self):
        start = self.commit("a.txt", "1\n")
        self.git("switch", "-q", "-c", "feature")
        self.commit("package-lock.json", "x\n" * 1000)
        self.commit("b.txt", "1\n2\n3\n")
        self.git("switch", "-q", "dev")
        self.git("merge", "-q", "--no-ff", "feature", "-m", "merge")
        target = self.git("rev-parse", "HEAD")
        self.commit("c.txt", "after target\n")
        g = cm.git_metrics(start, target, self.dir)
        self.assertEqual((g["commits"], g["commit_size_avg"], g["commit_size_median"]), (2, 1.5, 1.5))
        self.assertEqual(cm.git_metrics(target, target, self.dir), {"range": f"{target}..{target}", "commits": 0})


class StrictReportsTest(unittest.TestCase):
    def test_missing_report_stops_strict_collection(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "client" / "reports").mkdir(parents=True)
            (Path(d) / "client" / "reports" / "eslint.json").write_text("[]", encoding="utf-8")
            missing = cm.missing_reports(Path(d))
            self.assertIn("server/target/checkstyle-result.xml", missing)
            self.assertNotIn("client/reports/eslint.json", missing)
            with self.assertRaises(cm.MetricsError):
                cm.collect(False, False, None, reports=Path(d), strict=True)

    def test_without_strict_missing_report_is_skipped(self):
        with tempfile.TemporaryDirectory() as d:
            m = cm.collect(False, False, None, reports=Path(d))
            self.assertIsNone(m["checkstyle"])

    def test_junit_counts_errors_as_failed(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "client" / "reports"
            p.mkdir(parents=True)
            (p / "junit.xml").write_text(
                '<testsuites><testsuite tests="5" failures="1" errors="1" skipped="1" time="1.5"/>'
                '<testsuite tests="2" time="0.25"/></testsuites>', encoding="utf-8")
            r = cm.junit(Path(d), ["client/reports/junit.xml"])
            self.assertEqual((r["tests"], r["failed"], r["skipped"], r["passed"], r["time_s"]), (7, 2, 1, 4, 1.75))


if __name__ == "__main__":
    unittest.main()
