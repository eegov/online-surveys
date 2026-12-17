#!/usr/bin/env python3
"""Комплект ретроспективного релиза из сохранённых артефактов push-запуска CI.

Нужен для версий, чьи релизы не выпустили вовремя. Приложение не пересобирается: берутся
survey-server-jar, survey-client-dist, lint-reports и test-reports запуска ci.yml на точном коммите.
Скрипт сверяет происхождение и содержимое артефактов, снимает метрики тем же
scripts/collect_metrics.py, что и workflow Release, и пишет в --out:
survey-server.jar, survey-client-dist.zip, metrics.json, metrics.md, RELEASE-NOTES.md, SHA256SUMS.

Каталог --artifacts: ZIP артефактов как их отдаёт GitHub API, run.json и artifacts.json запуска
(gh api repos/OWNER/REPO/actions/runs/ID, .../ID/artifacts).

Пример (нужны GITHUB_REPOSITORY и GITHUB_TOKEN для метрик GitHub):
    python3 scripts/release_kit.py --version v0.3.0 --commit 89ab0e8 --prev v0.2.0=a901940 \\
        --artifacts evidence/run-49683788102 --intro notes/v0.3.0.md --out kits/v0.3.0
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import collect_metrics as cm  # noqa: E402

ARTIFACTS = ("survey-server-jar", "survey-client-dist", "lint-reports", "test-reports")


class KitError(Exception):
    pass


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def check(condition: bool, message: str, log: list[str]) -> None:
    if not condition:
        raise KitError(message)
    log.append(f"OK {message}")


def verify_provenance(art: Path, commit: str, log: list[str]) -> dict:
    run = json.loads((art / "run.json").read_text(encoding="utf-8"))
    listed = json.loads((art / "artifacts.json").read_text(encoding="utf-8"))["artifacts"]
    check(run["head_sha"] == commit, f"запуск {run['id']} собран из {commit}", log)
    check(run["path"] == ".github/workflows/ci.yml" and run["event"] == "push" and run["head_branch"] == "dev",
          "запуск это ci.yml по push в dev", log)
    check(run["conclusion"] == "success", f"запуск завершился успешно (попытка {run['run_attempt']})", log)
    found = {}
    for name in ARTIFACTS:
        items = [a for a in listed if a["name"] == name]
        check(len(items) == 1, f"артефакт {name} есть в запуске в одном экземпляре", log)
        a = items[0]
        check(a["workflow_run"]["head_sha"] == commit, f"{name}: head_sha артефакта {commit[:7]}", log)
        check(a["workflow_run"]["id"] == run["id"], f"{name}: артефакт из запуска {run['id']}", log)
        digest = "sha256:" + sha256(art / f"{name}.zip")
        check(digest == a["digest"], f"{name}.zip совпадает с digest API {a['digest'][:19]}...", log)
        found[name] = {"id": a["id"], "digest": a["digest"], "created_at": a["created_at"]}
    return {"run_id": run["id"], "run_attempt": run["run_attempt"], "run_url": run["html_url"],
            "run_started_at": run["run_started_at"], "artifacts": found}


def git_blob(commit: str, path: str) -> bytes | None:
    done = subprocess.run(["git", "show", f"{commit}:{path}"], cwd=cm.ROOT, capture_output=True)
    return done.stdout if done.returncode == 0 else None


def git_files(commit: str, prefix: str) -> list[str]:
    return [f for f in cm._git("ls-tree", "-r", "--name-only", commit, "--", prefix).splitlines() if f]


def verify_jar(jar: Path, commit: str, log: list[str]) -> None:
    """Ресурсы JAR побайтно равны файлам коммита, а набор классов верхнего уровня его исходникам."""
    resources = "server/src/main/resources/"
    java = "server/src/main/java/"
    with zipfile.ZipFile(jar) as z:
        names = set(z.namelist())
        manifest = z.read("META-INF/MANIFEST.MF").decode()
        check("Start-Class: io.github.eegov.surveys.SurveyApplication" in manifest,
              "JAR: Spring Boot, Start-Class SurveyApplication", log)
        source = git_files(commit, resources)
        for f in source:
            entry = "BOOT-INF/classes/" + f[len(resources):]
            check(entry in names and z.read(entry) == git_blob(commit, f),
                  f"JAR: {entry} совпадает с {f} в коммите", log)
        packaged = {n for n in names if n.startswith("BOOT-INF/classes/db/migration/")
                    and not n.endswith("/")}
        expected = {"BOOT-INF/classes/" + f[len(resources):] for f in source if "/db/migration/" in f}
        check(packaged == expected, f"JAR: состав каталога миграций равен коммиту ({len(expected)} файла)", log)
        classes = {n[len("BOOT-INF/classes/"):-len(".class")] for n in names
                   if n.startswith("BOOT-INF/classes/") and n.endswith(".class") and "$" not in n}
        sources = {f[len(java):-len(".java")] for f in git_files(commit, java) if f.endswith(".java")}
        check(classes == sources, f"JAR: классы верхнего уровня равны {len(sources)} исходникам коммита", log)


def verify_client(dist: Path, commit: str, log: list[str]) -> None:
    with zipfile.ZipFile(dist) as z:
        names = set(z.namelist())
        check("index.html" in names, "клиент: index.html в корне ZIP", log)
        html = z.read("index.html").decode()
        assets = re.findall(r'(?:src|href)="/(assets/[^"]+)"', html)
        check(assets and all(a in names for a in assets), f"клиент: index.html ссылается на {len(assets)} файла сборки", log)
        source_html = git_blob(commit, "client/index.html").decode()
        title = re.search(r"<title>(.*?)</title>", source_html).group(1)
        check(f"<title>{title}</title>" in html, f"клиент: заголовок «{title}» из client/index.html коммита", log)
        public = [f for f in git_files(commit, "client/public/")]
        for f in public:
            entry = f[len("client/public/"):]
            check(entry in names and z.read(entry) == git_blob(commit, f), f"клиент: {entry} совпадает с {f}", log)


def pr_titles(numbers: list[int]) -> dict[int, str]:
    out = subprocess.run(["gh", "pr", "list", "--state", "all", "--limit", "500", "--json", "number,title"],
                         cwd=cm.ROOT, capture_output=True, text=True, encoding="utf-8", check=True).stdout
    titles = {p["number"]: p["title"] for p in json.loads(out)}
    return {n: titles.get(n, "") for n in numbers}


def notes(version: str, intro: str, m: dict, prov: dict, sums: dict[str, str]) -> str:
    gh = m["github"]
    repo_url = prov["run_url"].split("/actions/")[0]
    prs = "\n".join(f"- #{n} {t}" for n, t in pr_titles(gh["merged_prs"]).items()) or "- нет"
    artifacts = "\n".join(f"| {name} | {a['id']} | `{a['digest']}` |" for name, a in prov["artifacts"].items())
    files = "\n".join(f"| {name} | `{h}` |" for name, h in sums.items())
    return f"""# {version}

{intro.strip()}

## Происхождение

Ретроспективный выпуск: тег и релиз созданы после завершения этапа, приложение не пересобиралось.

| | |
|---|---|
| Коммит | [`{m['commit']}`]({repo_url}/commit/{m['commit']}) |
| Время коммита | {m['committed_at']} |
| Конец периода метрик | {gh['period_end']} ({gh['period_end_source']}) |
| Начало периода метрик | {gh['period_start'] or 'начало проекта'} ({gh['period_start_source'] or '-'}) |
| Сборка | [ci.yml, запуск {prov['run_id']}]({prov['run_url']}), push в dev, попытка {prov['run_attempt']} |
| Метрики собраны | {m['collected_at']}, scripts/collect_metrics.py |

JAR и клиент взяты из артефактов этого запуска, метрики кода из его отчётов lint-reports и
test-reports. `survey-client-dist.zip` это артефакт CI байт в байт, `survey-server.jar` извлечён из
артефакта survey-server-jar. В манифесте JAR стоит `Implementation-Version: 0.1.0`: версию в
server/pom.xml не поднимали, номер выпуска задаёт тег.

| Артефакт CI | id | digest |
|---|---|---|
{artifacts}

## Слитые PR за период

{prs}

{cm.markdown(m)}
## Файлы

| Файл | SHA-256 |
|---|---|
{files}
"""


def build(args) -> None:
    commit = cm.rev_commit(args.commit)
    prev_name, _, prev_rev = args.prev.partition("=")
    prev_commit = cm.rev_commit(prev_rev or prev_name)
    out: Path = args.out
    if out.exists() and any(out.iterdir()):
        raise KitError(f"{out} не пуст: комплект не перезаписывается")
    out.parent.mkdir(parents=True, exist_ok=True)
    # Комплект собирается рядом и переносится в --out только после всех проверок.
    stage = Path(tempfile.mkdtemp(prefix=f".{out.name}-", dir=out.parent))
    try:
        _build(args, commit, prev_name, prev_commit, stage)
        if out.exists():
            out.rmdir()
        # На Windows антивирус ненадолго держит только что записанный JAR, перенос повторяется.
        for delay in (1, 2, 4, 8, 0):
            try:
                stage.rename(out)
                break
            except PermissionError:
                if not delay:
                    raise
                time.sleep(delay)
    finally:
        shutil.rmtree(stage, ignore_errors=True)
    print(f"{args.version}: комплект в {out}")


def _build(args, commit: str, prev_name: str, prev_commit: str, out: Path) -> None:
    log: list[str] = [f"# Проверки комплекта {args.version}, коммит {commit}"]
    art: Path = args.artifacts
    prov = verify_provenance(art, commit, log)
    check(cm.follows(prev_commit, commit), f"{commit[:7]} продолжает {prev_name} ({prev_commit[:7]})", log)

    with tempfile.TemporaryDirectory() as tmp:
        reports = Path(tmp) / "reports"
        for name in ("lint-reports", "test-reports"):
            with zipfile.ZipFile(art / f"{name}.zip") as z:
                z.extractall(reports)
        m = cm.collect(True, True, args.version, reports=reports, target=commit, prev=prev_commit, strict=True)
        check(m["checkstyle"]["errors"] == 0 and m["eslint"]["errors"] == 0, "линтеры без ошибок", log)
        for key in ("server_unit_tests", "server_integration_tests", "client_tests"):
            check(m[key]["failed"] == 0 and m[key]["tests"] > 0, f"{key}: {m[key]['tests']} тестов без падений", log)
        with zipfile.ZipFile(art / "survey-server-jar.zip") as z:
            check(z.namelist() == ["survey-server.jar"], "survey-server-jar.zip содержит только survey-server.jar", log)
            z.extract("survey-server.jar", out)

    m["previous_tag"] = prev_name if prev_name.startswith("v") else None
    m["retrospective"] = {"source": "ci-artifacts", **prov}
    verify_jar(out / "survey-server.jar", commit, log)
    shutil.copyfile(art / "survey-client-dist.zip", out / "survey-client-dist.zip")
    verify_client(out / "survey-client-dist.zip", commit, log)

    (out / "metrics.json").write_text(json.dumps(m, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    (out / "metrics.md").write_text(cm.markdown(m), encoding="utf-8", newline="\n")
    files = ("survey-server.jar", "survey-client-dist.zip", "metrics.json", "metrics.md")
    sums = {f: sha256(out / f) for f in files}
    intro = args.intro.read_text(encoding="utf-8") if args.intro else ""
    (out / "RELEASE-NOTES.md").write_text(notes(args.version, intro, m, prov, sums), encoding="utf-8", newline="\n")
    sums["RELEASE-NOTES.md"] = sha256(out / "RELEASE-NOTES.md")
    (out / "SHA256SUMS").write_text("".join(f"{h}  {f}\n" for f, h in sums.items()), encoding="utf-8", newline="\n")
    (out / "CHECKS.log").write_text("\n".join(log) + "\n", encoding="utf-8", newline="\n")
    print(f"{args.version}: {len(log) - 1} проверок пройдено")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--version", required=True, help="версия, например v0.3.0")
    parser.add_argument("--commit", required=True, help="коммит версии")
    parser.add_argument("--prev", required=True, help="предыдущая версия: тег или ИМЯ=коммит")
    parser.add_argument("--artifacts", type=Path, required=True, help="каталог с ZIP артефактов и run.json")
    parser.add_argument("--intro", type=Path, help="Markdown с описанием версии для RELEASE-NOTES.md")
    parser.add_argument("--out", type=Path, required=True, help="пустой каталог для комплекта")
    args = parser.parse_args()
    try:
        build(args)
    except (KitError, cm.MetricsError, subprocess.CalledProcessError) as e:
        sys.exit(f"Комплект не собран: {e}")


if __name__ == "__main__":
    main()
