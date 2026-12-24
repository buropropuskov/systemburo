#!/usr/bin/env python3
"""Сборка перечня сторонних компонентов и условий их использования.

Результат — THIRD-PARTY-NOTICES.md. Условия зависят от компонентов и состава поставки.

Перечень собирается из репозитория, а не пишется руками: список зависимостей
меняется каждым обновлением, и переписанный по памяти файл разошёлся бы с
поставкой на первом же добавлении библиотеки.

Что берётся за состав поставки:

* интерфейс - производственное замыкание по frontend/package-lock.json, то есть
  всё, до чего дотягиваются dependencies. Пакеты, помеченные в файле замка как
  dev, учитываются во внутреннем реестре (--development-output ПУТЬ).
  Для сверки обоих реестров добавьте --check. Ведомость поставки требует
  явного решения даже для исключённых компонентов;
* серверная часть - модули, которые компоновщик Go реально втягивает в двоичные
  файлы (go list -deps по ./cmd/...). Брать require из go.mod было бы неверно:
  там же лежат модули, нужные только тестам и генератору описания интерфейса.

Тексты лицензий не переводятся и не пересказываются - юридическую силу имеет
подлинник. Одинаковые тексты сводятся в один блок со списком компонентов:
у полутора сотен пакетов MIT совпадает дословно, различаясь только строкой
правообладателя, и полтораста копий одного абзаца читать невозможно.

Запуск (из корня репозитория, нужны установленный frontend/node_modules и
доступный кэш модулей Go):

    python3 scripts/gen-third-party-notices.py
    python3 scripts/gen-third-party-notices.py --check   # только проверить
    python3 scripts/gen-third-party-notices.py --shipment-template shipment.json --revision "$REVISION"
    python3 scripts/gen-third-party-notices.py --check-release shipment.json --revision "$REVISION"

Проверка ничего не пишет и возвращает ненулевой код, если файл в репозитории
разошёлся с состоянием зависимостей.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from collections import OrderedDict
from pathlib import Path

from shipment_policy import policy_issues

REPO_ROOT = Path(__file__).resolve().parent.parent
NOTICES_PATH = REPO_ROOT / "THIRD-PARTY-NOTICES.md"

# Имена, под которыми пакеты кладут текст лицензии. Перечислять их поимённо
# бесполезно: LICENSE, LICENCE (британское написание), COPYING (традиция GNU),
# LICENSE-MPL и MIT-LICENSE.txt - всё это встречается в одном node_modules.
LICENSE_FILE_RE = re.compile(
    r"^(licen[cs]e|copying)([-._].*)?$|^[a-z0-9]+[-_]licen[cs]e(\..*)?$", re.IGNORECASE
)

# Строка об авторских правах, а не всякая строка со словом copyright. Отбор идёт
# по началу строки: настоящее уведомление открывает её словом Copyright с
# заглавной (иногда после решётки заголовка Markdown или звёздочки комментария),
# а обрывки самого текста лицензии - перенос абзаца Apache-2.0 «copyright notice
# that is included in» и подобные - начинаются со строчной.
#
# Года требовать нельзя: «Copyright Node.js contributors. All rights reserved» и
# «Copyright Julian Gruber» - полноценные уведомления без года, и требование
# выбрасывало их у полутора десятков компонентов, подставляя вместо них ложное
# «не указан в поставке пакета».
COPYRIGHT_RE = re.compile(r"^[\s#*/-]*(?:\(c\)|©)?\s*(?:Copyright|COPYRIGHT)\b")

# Условие 4(d) лицензии Apache-2.0: если у компонента есть файл NOTICE, его
# содержимое обязано сопровождать поставку - названия лицензии тут мало.
NOTICE_FILENAMES = ("NOTICE", "NOTICE.txt", "NOTICE.md")

# Категории для первичной сортировки. Всё, что не
# попало сюда, выносится в отдельный раздел файла: такие условия читает человек,
# а не сверяет сценарий.
PERMISSIVE = {
    "MIT",
    "MIT-0",
    "ISC",
    "0BSD",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "Apache-2.0",
    "BlueOak-1.0.0",
    "Unlicense",
    "CC0-1.0",
    "Python-2.0",
    "Zlib",
}


def read_text(path: Path) -> str:
    """Читает файл, не спотыкаясь о единичные битые байты в чужих лицензиях."""
    return path.read_text(encoding="utf-8", errors="replace")


def find_license_text(pkg_dir: Path) -> str:
    """Собирает тексты ВСЕХ файлов лицензий пакета, а не первый попавшийся.

    Двойная лицензия раскладывается по файлам: `dompurify` кладёт рядом LICENSE
    (Apache-2.0) и LICENSE-MPL. Взяв первый, перечень обещал бы читателю выбор
    между двумя лицензиями и приводил текст только одной - ровно на том
    компоненте, который сам же помечает требующим внимания.
    """
    if not pkg_dir.is_dir():
        return ""
    found = sorted(
        entry for entry in pkg_dir.iterdir() if entry.is_file() and LICENSE_FILE_RE.match(entry.name)
    )
    if not found:
        return ""
    if len(found) == 1:
        return read_text(found[0]).strip()
    # Имя файла остаётся в тексте: без него два текста подряд читаются как один,
    # и непонятно, где кончается Apache и начинается MPL.
    return "\n\n".join(f"===== {entry.name} =====\n{read_text(entry).strip()}" for entry in found)


def find_notice_file(pkg_dir: Path) -> str:
    """Возвращает текст файла NOTICE компонента, если тот его приложил."""
    if not pkg_dir.is_dir():
        return ""
    for name in NOTICE_FILENAMES:
        candidate = pkg_dir / name
        if candidate.is_file():
            return read_text(candidate).strip()
    return ""


def extract_copyright(text: str, fallback: str = "") -> str:
    """Вытаскивает строки об авторских правах из текста лицензии.

    Именно они, а не название лицензии, и есть то, что требуется сохранить.
    """
    lines = []
    for line in text.splitlines():
        if not COPYRIGHT_RE.match(line):
            continue
        cleaned = line.strip().lstrip("#*/- ").strip().rstrip(".")
        # Шаблонная строка из неподставленного текста Apache-2.0 -
        # правообладателя не называет, брать её нельзя.
        if "[yyyy] [name of copyright owner]" in cleaned:
            continue
        # Отказ от гарантий набран прописными целиком; строка оттуда
        # правообладателем не является.
        letters = [ch for ch in cleaned if ch.isalpha()]
        if letters and sum(ch.isupper() for ch in letters) / len(letters) > 0.8:
            continue
        if cleaned not in lines:
            lines.append(cleaned)
    # Числа лицензий не ограничиваем: у `confbox` их шесть, и обрезанное на трёх
    # уведомление ровно то, ради чего файл и заведён, теряет три четверти.
    if lines:
        return "; ".join(lines)
    return fallback


def author_of(meta: dict) -> str:
    author = meta.get("author")
    if isinstance(author, dict):
        return author.get("name", "")
    if isinstance(author, str):
        # "Имя <почта> (сайт)" - почта и сайт в уведомлении лишние.
        return re.sub(r"\s*[<(].*", "", author).strip()
    return ""


def spdx_of(meta: dict) -> str:
    """Приводит поле лицензии к одному виду: в npm оно бывает трёх форм."""
    lic = meta.get("license")
    if isinstance(lic, dict):
        return lic.get("type", "")
    if isinstance(lic, str):
        return lic
    licenses = meta.get("licenses")
    if isinstance(licenses, list) and licenses:
        return " OR ".join(
            item.get("type", "") if isinstance(item, dict) else str(item) for item in licenses
        )
    return ""


class Component:
    """Один сторонний компонент в поставке."""

    def __init__(
        self,
        name: str,
        version: str,
        spdx: str,
        holder: str,
        license_text: str,
        notice_text: str = "",
    ):
        self.choice = ""
        self.name = name
        self.version = version
        self.spdx = spdx or "не указана"
        self.holder = holder or "не указан в поставке пакета"
        self.license_text = license_text
        self.notice_text = notice_text

    @property
    def title(self) -> str:
        return f"{self.name} {self.version}"


def dedupe(components: list[Component]) -> list[Component]:
    """Убирает повторы имени с версией.

    Один и тот же пакет установлен по нескольким путям, когда соседям нужны
    разные версии. Условия при этом одни, и повторять строку незачем; две разные
    версии одного пакета остаются двумя строками - в поставку уходят обе.
    """
    unique = {}
    for component in components:
        unique.setdefault((component.name, component.version), component)
    return sorted(unique.values(), key=lambda c: (c.name.lower(), c.version))


def checked_file(path: Path, expected: str) -> None:
    data = path.read_bytes()
    if path.suffix.lower() not in {".ttf", ".woff2"}:
        data = data.replace(b"\r\n", b"\n")
    if hashlib.sha256(data).hexdigest() != expected:
        raise SystemExit(f"Пересмотрите условия использования файла {path.name}")


def verify_reviewed() -> dict:
    """Смена пакета, альтернатив, текста или шрифтов требует новой сверки."""
    policy = json.loads(read_text(REPO_ROOT / "scripts/notices-reviewed.json"))
    packages = json.loads(read_text(REPO_ROOT / "frontend/package-lock.json"))["packages"]
    for name, rule in policy["packages"].items():
        key = "node_modules/" + name
        entries = [p for p in packages if p.split("node_modules/")[-1] == name]
        if entries != [key]:
            raise SystemExit(f"Пересмотрите состав установок {name}")
        folder = REPO_ROOT / "frontend" / key
        if not (folder / "package.json").is_file():
            raise SystemExit(f"Нет {key}. Выполните npm ci в frontend/")
        meta = json.loads(read_text(folder / "package.json"))
        entry = packages[key]
        if (meta.get("name") != name or meta.get("version") != rule["version"]
                or spdx_of(meta) != rule["license"]
                or any(entry.get(k) != rule[k] for k in ("version", "license", "integrity"))
                or any(entry.get(k) for k in ("dev", "cpu", "os"))):
            raise SystemExit(f"Пересмотрите версию и лицензию {name}")
        choices = rule["license"].strip("()").split(" OR ")
        if len(choices) > 1 and rule["choice"] not in choices:
            raise SystemExit(f"Уточните вариант лицензии {name}")
        for path in folder.iterdir():
            if path.is_file() and (LICENSE_FILE_RE.match(path.name) or path.name.lower().startswith("notice")):
                if path.name not in rule["sha256"]:
                    raise SystemExit(f"Пересмотрите уведомления {name}")
        for file, digest in rule["sha256"].items():
            checked_file(folder / file, digest)
    files = policy["files"]
    for directory in ("frontend/src/assets/fonts", "internal/export/fonts"):
        for path in (REPO_ROOT / directory).rglob("*"):
            if path.is_file() and path.relative_to(REPO_ROOT).as_posix() not in files:
                raise SystemExit(f"Пересмотрите новый файл {path.name}")
    for path, digest in files.items():
        checked_file(REPO_ROOT / path, digest)
    return policy["packages"]


def font_notices() -> list[str]:
    pdf_version = json.loads(read_text(REPO_ROOT / "scripts/notices-reviewed.json"))["packages"]["pdfmake"]["version"]
    ofl = read_text(REPO_ROOT / "frontend/src/assets/fonts/OFL.txt")
    dejavu = read_text(REPO_ROOT / "internal/export/fonts/LICENSE")
    fonts = [
        ("Montserrat · четыре локальных WOFF2 для интерфейса", ofl),
        (f"Roboto 3.016 · PDF в браузере, pdfmake {pdf_version}, Regular, Medium, Italic, MediumItalic",
         "Copyright 2011 The Roboto Project Authors (https://github.com/googlefonts/roboto-classic)\n\n"
         + ofl[ofl.index("This Font Software is licensed"):]),
        ("DejaVu Sans · PDF на сервере · `internal/export/fonts/LICENSE`", dejavu),
    ]
    lines = []
    for title, text in fonts:
        fence = fence_for(text)
        lines.extend(["### " + title, "", fence + "text", *text.splitlines(), fence, ""])
    return lines


def npm_license(folder: Path, entry: dict, meta: dict) -> str:
    name = meta["name"]
    if name not in {"isarray", "imurmurhash", "esrecurse"}:
        return find_license_text(folder)
    rule = json.loads(read_text(REPO_ROOT / "scripts/notices-reviewed.json"))["readmes"][name]
    if (any(entry.get(k) != rule[k] for k in ("version", "integrity"))
            or entry.get("license", rule["license"]) != rule["license"]
            or meta.get("license") != rule["license"]):
        raise SystemExit(f"Сверьте условия в README пакета {name}")
    path = folder / "README.md"
    checked_file(path, rule["sha256"])
    return "\n".join(read_text(path).splitlines()[rule["start"] - 1:]).strip()


def platform_component(name: str, entry: dict) -> Component:
    if name != "fsevents":
        return Component(name, entry["version"], entry.get("license", ""), "", "")
    rule = json.loads(read_text(REPO_ROOT / "scripts/notices-reviewed.json"))["fsevents"]
    if (any(entry.get(k) != rule[k] for k in ("version", "resolved", "integrity", "os"))
            or entry.get("license", rule["license"]) != rule["license"]):
        raise SystemExit("Повторно проверьте архив и лицензию fsevents")
    path = REPO_ROOT / "scripts/fsevents-2.3.3.LICENSE"
    checked_file(path, rule["license_sha256"])
    text = read_text(path).strip()
    return Component(name, entry["version"], rule["license"], extract_copyright(text), text)


def npm_rules(packages):
    rules = json.loads(read_text(REPO_ROOT / "scripts/npm-materials.json"))
    for key, rule in rules.items():
        entry = packages.get(key)
        if not entry or ("optional_author" in rule and entry.get("optional") is not True) or (any(entry.get(k) != rule.get(k)
                             for k in ("version", "resolved", "integrity", "os", "cpu", "libc"))
                         or entry.get("license", rule["license"]) != rule["license"]):
            raise SystemExit(f"Сверьте версию, источник и лицензию {key}")
    return rules


def supplement_npm(c, key, rules):
    rule = rules.get(key)
    if not rule:
        return c
    if c.spdx != rule["license"]:
        raise SystemExit(f"Сверьте декларацию лицензии {key}")
    if "platform_license" in rule:
        # В этих архивах проверен тот же файл, что в головном пакете.
        path = REPO_ROOT / "frontend/node_modules/lightningcss/LICENSE"
        checked_file(path, rule["platform_license"])
        c.license_text = read_text(path).strip()
    notices = [c.notice_text] if c.notice_text else []
    for item in rule.get("materials", []):
        if "body" in item:
            text = item["body"]
            if hashlib.sha256(text.encode("utf-8")).hexdigest() != item["sha256"]:
                raise SystemExit(f"Изменён текст уведомления {key}")
        else:
            path = REPO_ROOT / "frontend" / key / item["file"]
            checked_file(path, item["sha256"])
            text = read_text(path)
        if item["kind"] == "license":
            c.license_text = text.strip()
            if c.name != "@humanfs/types":
                c.holder = extract_copyright(text, c.holder)
        else:
            notices.append(item["file"] + "\n\n" + text.strip())
    c.notice_text = "\n\n".join(notices)
    c.source = rule["source"]
    return c


def collect_npm() -> tuple[list[Component], list[Component]]:
    """Возвращает (компоненты, сборки под конкретную платформу).

    Платформенные сборки (`@napi-rs/canvas-linux-x64-gnu` и её собратья под
    macOS и Windows) вынесены отдельно намеренно. Они значатся в файле замка все
    сразу, а устанавливается ровно одна - та, что подошла машине. Собери
    перечень по установленному, и на машине разработчика с macOS в него ушли бы
    сборки под macOS, а в контейнер уезжают линуксовые: файл начал бы зависеть
    от того, кто его собирал, и `--check` падал бы у каждого второго. Поэтому
    они берутся из замка с дополнением проверенными материалами, и попадают в свой раздел.
    """
    reviewed = verify_reviewed()
    lock_path = REPO_ROOT / "frontend" / "package-lock.json"
    lock = json.loads(read_text(lock_path))
    packages = lock.get("packages", {})

    rules = npm_rules(packages)
    components: list[Component] = []
    platform: list[Component] = []
    for key, entry in packages.items():
        # Пустой ключ - сам проект, dev - только сборка.
        if not key or entry.get("dev"):
            continue
        name = key.split("node_modules/")[-1]
        if name in {"playwright", "playwright-core"} or name.startswith("@playwright/"):
            raise SystemExit(f"{key} должен оставаться зависимостью разработки")
        version = entry.get("version", "")

        if name == "fsevents" or entry.get("os") or entry.get("cpu"):
            platform.append(supplement_npm(platform_component(name, entry), key, rules))
            continue

        pkg_dir = REPO_ROOT / "frontend" / key
        meta_path = pkg_dir / "package.json"
        # npm пропускает транзитивные пакеты WASM на нативных платформах.
        # Для известных архивов npm_rules уже сверил источник, версию и integrity.
        rule = rules.get(key, {})
        if not pkg_dir.exists() and rule.get("optional_author"):
            c = Component(name, version, rule["license"], rule["optional_author"], "")
            components.append(supplement_npm(c, key, rules))
            continue
        if not meta_path.is_file():
            raise SystemExit(
                f"нет каталога {pkg_dir.relative_to(REPO_ROOT)}: выполните npm ci в frontend/ "
                "и повторите - перечень собирается по установленным пакетам, а не по одному замку"
            )
        meta = json.loads(read_text(meta_path))

        if meta.get("name") != name or meta.get("version") != version:
            raise SystemExit(f"Сверьте установленный пакет {key}")
        license_text = npm_license(pkg_dir, entry, meta)
        if rule.get("optional_author") and license_text:
            expected = next(m["body"] for m in rule["materials"] if m["kind"] == "license")
            if license_text.strip() != expected.strip():
                raise SystemExit(f"Сверьте лицензию необязательного пакета {key}")
        # Пакет вправе положить текст лицензии, не назвав её: у `png-js` поля
        # license нет ни в замке, ни в описании, а MIT лежит файлом рядом.
        spdx = entry.get("license") or spdx_of(meta) or guess_spdx(license_text)
        review = reviewed.get(name, {})
        holder = review.get("holder") or extract_copyright(license_text, author_of(meta))
        c = Component(name, version, spdx, holder, license_text, find_notice_file(pkg_dir))
        components.append(supplement_npm(c, key, rules))

    for component in components:
        component.choice = reviewed.get(component.name, {}).get("choice", "")
    return dedupe(components), dedupe(platform)


def escape_module_path(path: str) -> str:
    """Кодирование пути модуля для кэша Go: заглавная буква -> !строчная."""
    return re.sub(r"[A-Z]", lambda m: "!" + m.group(0).lower(), path)


def collect_go() -> list[Component]:
    env = dict(os.environ)
    # go.mod требует более свежий тулчейн, чем бывает установлен локально;
    # без этого go list отказывается работать вместо того, чтобы его подтянуть.
    env.setdefault("GOTOOLCHAIN", "auto")

    def run_go(*args: str) -> str:
        result = subprocess.run(
            ["go", *args], cwd=REPO_ROOT, env=env, capture_output=True, text=True
        )
        if result.returncode != 0:
            raise SystemExit(f"go {' '.join(args)} завершилась ошибкой:\n{result.stderr.strip()}")
        return result.stdout

    mod_cache = Path(run_go("env", "GOMODCACHE").strip())
    listed = run_go(
        "list",
        "-deps",
        "-f",
        "{{if .Module}}{{.Module.Path}}\t{{.Module.Version}}{{end}}",
        "./cmd/...",
    )

    seen = OrderedDict()
    for line in listed.splitlines():
        if not line.strip():
            continue
        path, _, version = line.partition("\t")
        # Сам проект и модули стандартной библиотеки в перечень не идут.
        if path == "systemburo" or not version:
            continue
        seen[(path, version)] = None

    components = []
    for path, version in seen:
        pkg_dir = mod_cache / f"{escape_module_path(path)}@{version}"
        # Не скачанный модуль и модуль без файла лицензии выглядят одинаково -
        # текста нет в обоих случаях. Разница существенная: во втором случае это
        # правда о пакете, в первом - пустой кэш, и молча записать «текста
        # лицензии нет» значило бы соврать заказчику в юридическом документе.
        if not pkg_dir.is_dir():
            raise SystemExit(
                f"нет каталога модуля {pkg_dir}: выполните go mod download и повторите - "
                "иначе отсутствие лицензии в кэше уйдёт в перечень как отсутствие лицензии "
                "у самого модуля"
            )
        license_text = find_license_text(pkg_dir)
        holder = extract_copyright(license_text)
        spdx = guess_spdx(license_text)
        components.append(
            Component(path, version, spdx, holder, license_text, find_notice_file(pkg_dir))
        )

    components.sort(key=lambda c: (c.name.lower(), c.version))
    return components


# Модули Go не объявляют лицензию машиночитаемо - в отличие от npm, поля для неё
# в go.mod нет. Определяем по подписи самого текста; неопознанное честно
# помечается как требующее чтения человеком, а не подставляется наугад.
SPDX_SIGNATURES = (
    ("Apache-2.0", "Apache License"),
    ("MPL-2.0", "Mozilla Public License Version 2.0"),
    ("ISC", "Permission to use, copy, modify, and/or distribute this software"),
    ("BSD-3-Clause", "Neither the name of"),
    ("BSD-2-Clause", "Redistributions in binary form must reproduce"),
    ("MIT", "Permission is hereby granted, free of charge"),
)


def guess_spdx(text: str) -> str:
    for spdx, signature in SPDX_SIGNATURES:
        if signature in text:
            return spdx
    return ""


def needs_attention(spdx: str) -> bool:
    """Требует ли лицензия чтения человеком, а не одного лишь уведомления.

    Составные выражения разбираются по существу, иначе разрешительное «MIT AND
    Zlib» у `pako` попадало в перечень особых условий наравне с платным порогом
    выручки, а особый случай терял вес. Через AND лицензии складываются - нужны
    все, и разрешительным считается только сочетание разрешительных. Через OR
    даётся выбор, а выбор делает человек: такое остаётся в перечне намеренно.
    """
    cleaned = spdx.strip().strip("()").strip()
    if cleaned in PERMISSIVE:
        return False
    if re.search(r"\bOR\b", cleaned, re.IGNORECASE):
        return True
    parts = [part.strip().strip("()") for part in re.split(r"\bAND\b", cleaned, flags=re.IGNORECASE)]
    return not all(part in PERMISSIVE for part in parts)


def license_groups(components: list[Component]) -> list[tuple[str, list[Component]]]:
    """Сводит компоненты с дословно совпадающим текстом лицензии в один блок."""
    groups: OrderedDict[str, list[Component]] = OrderedDict()
    for component in components:
        if not component.license_text:
            continue
        groups.setdefault(component.license_text, []).append(component)
    ordered = sorted(groups.items(), key=lambda item: (-len(item[1]), item[1][0].name.lower()))
    return ordered


def fence_for(text: str) -> str:
    """Подбирает ограждение блока длиннее любой цепочки обратных кавычек внутри.

    Лицензии - чужой текст, и запрет на строку из трёх кавычек в нём ничем не
    обеспечен. Ограждение фиксированной длины такой текст порвало бы: остаток
    лицензии ушёл бы в разметку, а следующий блок склеился с предыдущим. Ловить
    это глазами в файле на восемь тысяч строк нечем.
    """
    longest = max((len(run) for run in re.findall(r"`+", text)), default=0)
    return "`" * max(3, longest + 1)


def md_escape(value: str) -> str:
    """Экранирует то, что порвало бы разметку таблицы."""
    return value.replace("|", "\\|").replace("\n", " ")


def render_table(components: list[Component]) -> list[str]:
    lines = [
        "| Компонент | Версия | Лицензия пакета | Выбрано | Правообладатель |",
        "|---|---|---|---|---|",
    ]
    for component in components:
        lines.append(
            f"| `{md_escape(component.name)}` | {md_escape(component.version)} | "
            f"{md_escape(component.spdx)} | {md_escape(component.choice)} | {md_escape(component.holder)} |"
        )
    return lines


# Отдельные строки для сборки и разработки не меняют состав двух таблиц
# production closure, с которыми сверяется штатная проверка интерфейса.
ROOT_PURPOSES = {
    "jszip": "Архивы и бланки", "dompurify": "Очистка HTML",
    "vue-select": "Заявленный селектор. Проверить использование в сборке",
    "vue": "Интерфейс", "vue-router": "Навигация", "pinia": "Состояние интерфейса",
    "driver.js": "Обучение", "chart.js": "Диаграммы", "exceljs": "Таблицы Excel",
    "mitt": "События интерфейса", "pdfjs-dist": "Чтение PDF", "pdfmake": "Экспорт PDF",
    "@vue/devtools-api": "Инструменты Vue", "vite": "Сборка интерфейса",
    "@vitejs/plugin-vue": "Сборка Vue", "eslint": "Проверка кода",
    "eslint-plugin-vue": "Проверка Vue", "@eslint/js": "Проверка JavaScript",
    "globals": "Проверка окружения JavaScript", "@playwright/test": "Проверка браузера",
    "vitest": "Тесты интерфейса", "@vue/test-utils": "Тесты Vue", "jsdom": "Модель браузера",
    "fsevents": "Наблюдение за файлами в macOS",
    "lightningcss": "Обработка CSS при сборке",
}


def npm_routes(packages: dict) -> dict:
    """Один кратчайший путь до конкретной установки с учётом вложенных версий."""
    roots = packages.get("", {})
    paths = {}
    queue = []
    for group in ("dependencies", "devDependencies", "optionalDependencies"):
        for name in sorted(roots.get(group, {})):
            key = "node_modules/" + name
            if key in packages and key not in paths:
                paths[key] = (name, [name])
                queue.append(key)
    for parent in queue:
        root, route = paths[parent]
        item = packages[parent]
        for group in ("dependencies", "optionalDependencies", "peerDependencies"):
            for name in sorted(item.get(group, {})):
                directory = parent
                while True:
                    child = (directory + "/" if directory else "") + "node_modules/" + name
                    if child in packages:
                        if child not in paths:
                            paths[child] = (root, route + [name])
                            queue.append(child)
                        break
                    if not directory:
                        break
                    directory = directory.rsplit("node_modules/", 1)[0].rstrip("/")
    return paths


def reviewed_go(name, version, rules):
    """Тексты модулей вне графа команд доступны и в пустом кэше Go."""
    if name not in rules:
        return None
    rule = rules[name]
    if version != rule["version"]:
        raise SystemExit(f"Сверьте новую версию модуля {name}")
    signature = f"{name} {version} {rule['sum']}"
    if signature not in read_text(REPO_ROOT / "go.sum").splitlines():
        raise SystemExit(f"Сверьте контрольную сумму модуля {name}")
    folder = REPO_ROOT / "scripts/go-licenses" / f"{name}@{version}"
    files = rule["files"]
    required = {"LICENSE", "NOTICE"} if name == "go.yaml.in/yaml/v3" else {"LICENSE"}
    if set(files) != required:
        raise SystemExit(f"Проверьте комплект текстов модуля {name}")
    texts = {}
    for filename, digest in files.items():
        path = folder / filename
        if not path.is_file():
            raise SystemExit(f"Отсутствует {filename} для {name}")
        checked_file(path, digest)
        texts[filename] = read_text(path)
    return Component(name, version, rule["license"], rule["holder"],
                     texts["LICENSE"], texts.get("NOTICE", ""))


def collect_inventory(npm, platform, go):
    packages = json.loads(read_text(REPO_ROOT / "frontend/package-lock.json"))["packages"]
    rules = npm_rules(packages)
    routes = npm_routes(packages)
    # У общей зависимости путь от линтера может быть короче пути от приложения.
    # Для реестра продукта сначала ищем потребителя вне инструментов разработки.
    runtime = {k: v for k, v in packages.items() if not v.get("dev")}
    runtime[""] = {**runtime.get("", {}), "devDependencies": {}}
    routes.update(npm_routes(runtime))
    known = {(c.name, c.version): c for c in npm + platform}
    rows, dev = [], []
    for key, entry in sorted(packages.items()):
        if not key:
            continue
        name = key.split("node_modules/")[-1]
        version = entry["version"]
        if entry.get("dev"):
            if name == "fsevents" or entry.get("os") or entry.get("cpu"):
                c = platform_component(name, entry)
            else:
                folder = REPO_ROOT / "frontend" / key
                meta = json.loads(read_text(folder / "package.json"))
                if (meta["name"], meta["version"]) != (name, version):
                    raise SystemExit(f"Сверьте установленный пакет {key}")
                text = npm_license(folder, entry, meta)
                c = Component(name, version, entry.get("license") or spdx_of(meta) or guess_spdx(text),
                              extract_copyright(text, author_of(meta)), text, find_notice_file(folder))
            dev.append(supplement_npm(c, key, rules))
        else:
            c = known[(name, version)]
        root, route = routes.get(key, (name, []))
        scope = "прямая" if len(route) == 1 else "косвенная" if route else "связь не определена"
        kind = "интерфейс"
        if entry.get("dev") or root in packages.get("", {}).get("devDependencies", {}):
            kind = "разработка"
        if root in {"vite", "@vitejs/plugin-vue"} or name.startswith("lightningcss"):
            kind = "сборка"
        targets = [",".join(entry.get(k, [])) for k in ("os", "cpu", "libc")]
        if any(targets):
            kind += ", платформа " + " ".join(filter(None, targets))
        purpose = ROOT_PURPOSES.get(name) or ROOT_PURPOSES.get(root)
        if not purpose and root.startswith("@tiptap/"):
            purpose = "Текстовый редактор"
        rows.append((key, c, f"{kind}, {scope}", purpose or "Уточнить назначение",
                     " → ".join(route) or key))
    linked = {c.name: c for c in go}
    mod = REPO_ROOT / "go.mod"
    if mod.is_file():
        rules = json.loads(read_text(REPO_ROOT / "scripts/notices-reviewed.json"))["go_modules"]
        for name, version, indirect in re.findall(
                r"(?m)^[ \t]*(?:require[ \t]+)?(\S+)[ \t]+(v\S+)([ \t]+// indirect)?[ \t]*$",
                read_text(mod)):
            c = linked.pop(name, None)
            reviewed = reviewed_go(name, version, rules)
            if reviewed and c is not None:
                raise SystemExit(f"Сверьте включение {name} в граф серверных команд")
            category = "Go, " + ("косвенная" if indirect else "прямая")
            if c is None:
                c = reviewed or Component(name, version, "", "", "")
                purpose = "В go.mod вне графа команд. Сверить тесты и инструменты"
            else:
                purpose = "Серверные команды"
            rows.append(("go/" + name, c, category, purpose, "go.mod → " + name))
    for name, c in sorted(linked.items()):
        rows.append(("go/" + name, c, "Go", "Серверные команды", "go list -deps ./cmd/..."))
    return rows, dedupe(dev)


def inventory_lines(rows, *, development=False):
    lines = ["## Карта зависимостей", "",
             "Указан один путь к каждой установке. Назначение косвенной зависимости дано по потребителю. "
             "Наличие пакета в графе не доказывает его передачу. Комплект сверяется отдельно.", "",
             "| Идентификатор | Версия | Группа | Назначение | Путь | Лицензия | Выбор | Автор или правообладатель |",
             "|---|---|---|---|---|---|---|---|"]
    for key, c, kind, purpose, route in rows:
        fields = [key, c.version, kind, purpose, route, c.spdx, c.choice, c.holder]
        lines.append("| " + " | ".join(map(md_escape, fields)) + " |")
    sources = [(key, c.source) for key, c, *_ in rows if getattr(c, "source", "")]
    if sources:
        lines += ["", "### Источники дополнительных материалов", ""]
        lines += [f"- {md_escape(key)} — {md_escape(note)}" for key, note in sources]
    if any(key == "go/go.yaml.in/yaml/v3" and c.spdx == "MIT AND Apache-2.0"
           for key, c, *_ in rows):
        lines += ["", "В go.yaml.in/yaml/v3 лицензия MIT относится к файлам apic.go, "
                  "emitterc.go, parserc.go, readerc.go, scannerc.go, writerc.go, yamlh.go "
                  "и yamlprivateh.go. Остальные файлы модуля распространяются по Apache-2.0."]
    lines += ["", "### Неустановленные лицензии", ""]
    unknown = [key for key, c, *_ in rows if c.spdx == "не указана"]
    lines += ["- " + md_escape(key) for key in unknown] or ["Нет пропусков в обозначениях."]
    if development:
        return lines + [""]
    lines += ["", "### Встроенные ресурсы и инфраструктура", "",
              "Шрифты интерфейса и PDF описаны ниже. Проверить встроенный код PDF, графику, "
              "значки и средства установки по файлам конкретной версии.",
              "Для инфраструктуры сверить все передаваемые образы, системные пакеты, "
              "дополнительные инструменты базы и резервного копирования. "
              "Ведомость образов зависит от поставки и ведётся отдельно.", ""]
    return lines


def material_gaps(rows):
    return [key for key, c, *_ in rows if c.spdx == "не указана" or not c.license_text]


# Явные ориентиры для проверки фактической поставки. Версии пакетов
# внутри образов берутся только из ведомости конкретного выпуска.
REVIEW_TARGETS = {
    "images": {
        "backend": "Сервер, Dockerfile",
        "frontend": "Статика, frontend/Dockerfile",
        "nginx": "Веб-сервер, nginx/Dockerfile.staging",
        "postgres": "База данных, postgres/Dockerfile",
        "pgadmin": "Обслуживание, pgadmin/Dockerfile",
        "backup-alpine": "Вспомогательный образ, scripts/backup.sh и scripts/restore.sh",
        "backup-rclone": "Копирование в S3 через rclone, scripts/backup.sh",
    },
    "embedded": {
        "web-fonts": "Montserrat, frontend/src/assets/fonts",
        "report-fonts": "Roboto, pdfmake/build/vfs_fonts",
        "server-fonts": "DejaVu Sans, internal/export/fonts.go",
        "graphics": "Значки и графика, frontend/public и frontend/src/assets",
        "web-bundles": "Вложенные компоненты собранных библиотек интерфейса",
    },
    "tools": {
        "go": "Сборка команд Go",
        "node": "Сборка интерфейса",
        "gosu": "Подготовка PostgreSQL",
        "age": "Подготовка, архивирование и восстановление",
        "swag": "Генерация описания API",
    },
}


def shipment_template(rows, revision="", registry_sha=""):
    groups = {}
    for group, targets in REVIEW_TARGETS.items():
        groups[group] = [
            {"name": name, "purpose": purpose, "included": None, "evidence": ""}
            for name, purpose in targets.items()
        ]
    return {"revision": revision, "registry": {"file": NOTICES_PATH.name, "sha256": registry_sha},
            "components": {
        key: {"version": c.version, "included": None, "evidence": ""}
        for key, c, *_ in rows
    }, **groups}


def checked_material(folder, record):
    if not isinstance(record, dict):
        return False
    name = record.get("file")
    if not name or not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9._/-]+", name):
        return False
    path = (folder / name).resolve()
    if not path.is_relative_to(folder.resolve()) or not path.is_file():
        return False
    if not 0 < path.stat().st_size <= 16 * 1024 * 1024:
        return False
    return hashlib.sha256(path.read_bytes()).hexdigest() == record.get("sha256")


def filled(record, key):
    value = record.get(key)
    return isinstance(value, str) and bool(value.strip())


def release_issues(rows, manifest, folder, revision, registry_sha):
    """Проверка комплектности ведомости. Фактический состав сверяет ответственный за выпуск."""
    issues = []
    if not isinstance(manifest, dict) or not isinstance(manifest.get("components"), dict):
        return ["Ведомость должна содержать перечень компонентов"]
    if not re.fullmatch(r"[a-f0-9]{40}", revision) or manifest.get("revision") != revision:
        issues.append("Ревизия ведомости не совпадает с проверяемой сборкой")
    registry = manifest.get("registry")
    if not checked_material(folder, registry) or registry["sha256"] != registry_sha:
        issues.append("В комплекте нет соответствующей копии реестра")
    supplied = manifest.get("components", {})
    if not any(isinstance(v, dict) and v.get("included") is True for v in supplied.values()):
        issues.append("В поставке не отмечено ни одного компонента")
    known = {key for key, *_ in rows}
    for key in sorted(set(supplied) - known):
        issues.append(f"{key} — нет в текущем перечне")
    for key, c, *_ in rows:
        item = supplied.get(key, {})
        if not isinstance(item, dict) or item.get("version") != c.version or not filled(item, "evidence"):
            issues.append(f"{key} — отсутствует сверка версии и состава")
            continue
        attachment = checked_material(folder, item.get("materials"))
        if "materials" in item and not attachment:
            issues.append(f"{key} — не удалось проверить приложенный материал")
        if item.get("included") is False:
            continue
        if item.get("included") is not True:
            issues.append(f"{key} — не определено включение")
        if ((not c.license_text and not attachment)
                or (c.spdx == "не указана" and not (attachment and filled(item, "licence") and filled(item, "review")))):
            issues.append(f"{key} — отсутствует лицензия или её текст")
        if c.holder == "не указан в поставке пакета" and not filled(item, "attribution"):
            issues.append(f"{key} — требуется проверка авторства")
        if c.name in {"@humanfs/types", "@napi-rs/wasm-runtime", "saxes", "brotli",
                       "rolldown", "@napi-rs/canvas", "fontkit"} and not filled(item, "review"):
            issues.append(f"{key} — проверьте атрибуцию и состав встроенных компонентов")
        if needs_attention(c.choice or c.spdx) and not filled(item, "review"):
            issues.append(f"{key} — требуется анализ условий")
    for group, targets in REVIEW_TARGETS.items():
        entries = manifest.get(group)
        if not isinstance(entries, list) or not entries:
            issues.append(f"{group} — отсутствует ведомость")
            continue
        if any(not isinstance(e, dict) or not isinstance(e.get("name"), str) for e in entries):
            issues.append(f"{group} — некорректная запись")
            continue
        names = {entry["name"].strip() for entry in entries}
        if not all(names) or len(names) != len(entries):
            issues.append(f"{group} — повтор или пустое имя")
        for name in sorted(set(targets) - names):
            issues.append(f"{group} — отсутствует позиция {name}")
        for entry in entries:
            if entry.get("included") is True and re.search(
                    r"(?i)(?<![a-z0-9])playwright(?![a-z0-9])", entry["name"]):
                issues.append(f"{group} — Playwright предназначен только для разработки")
            if entry.get("included") is False and filled(entry, "evidence"):
                for field in ("materials", "packages"):
                    if field in entry and not checked_material(folder, entry[field]):
                        issues.append(f"{group} — не удалось проверить {field}")
                continue
            if entry.get("included") is not True:
                issues.append(f"{group} — нет решения по {entry.get('name')}")
            required = ["name", "version", "purpose", "evidence", "licence", "attribution"]
            if group == "images":
                required += ["digest"]
            if (not all(filled(entry, k) for k in required)
                    or not checked_material(folder, entry.get("materials"))
                    or (group == "images" and (
                        not re.fullmatch(r"sha256:[a-f0-9]{64}", str(entry.get("digest")))
                        or not checked_material(folder, entry.get("packages"))))):
                issues.append(f"{group} — неполная запись")
    if not issues:
        issues.extend(policy_issues(rows, manifest))
    return issues


def partition_inventory(npm, platform, go):
    rows, dev = collect_inventory(npm, platform, go)
    packages = json.loads(read_text(REPO_ROOT / "frontend/package-lock.json"))["packages"]
    linked = {"go/" + c.name for c in go}
    product, tools = [], []
    for row in rows:
        key = row[0]
        internal = key not in linked if key.startswith("go/") else packages[key].get("dev", False)
        (tools if internal else product).append(row)
    extra = [c for key, c, *_ in tools if key.startswith("go/")]
    return product, tools, dev + extra


def render_development(rows, materials):
    out = ["# Инструменты разработки и тестирования", "",
           "Внутренний перечень зависимостей разработки и модулей вне графа серверных команд. "
           "При передаче исходников и средств сборки состав проверяется отдельно.", "",
           f"Компонентов с учётом версий — {len(materials)}.", ""]
    out.extend(inventory_lines(rows, development=True))
    return finish_notices(out, materials, 0)


def render(npm: list[Component], platform: list[Component], go: list[Component], *, inventory=None) -> str:
    rows = partition_inventory(npm, platform, go)[0] if inventory is None else inventory
    materials = npm + go + platform
    out: list[str] = []
    add = out.append

    add("# Сторонние компоненты и условия их использования")
    add("")
    add(
        "Условия использования определяются лицензиями компонентов и составом поставки. "
        "Для библиотек с согласованным выбором вариант указан отдельно."
    )
    add("")
    add(
        "Файл собран из репозитория сценарием `scripts/gen-third-party-notices.py` и правится "
        "только им же. Состав интерфейса определён по производственному замыканию зависимостей "
        "в `frontend/package-lock.json`, состав серверной части - по модулям, которые "
        "компоновщик втягивает в двоичные файлы. Замыкание берётся целиком, включая то, что "
        "сборщик мог отбросить. В карте зависимостей средства сборки отмечены отдельно. "
        "Состав передаваемых файлов и образов сверяется по ведомости конкретной версии."
    )
    add("")
    add("Тексты лицензий приведены на языке подлинника: юридическую силу имеет он, а не пересказ.")
    add("")

    nonpermissive = [c for c in materials if needs_attention(c.choice or c.spdx)]

    add("## 1. Сводка")
    add("")
    add("| Показатель | Значение |")
    add("|---|---|")
    add(f"| Компонентов интерфейса | {len(npm)} |")
    add(f"| Сборок под конкретную платформу | {len(platform)} |")
    add(f"| Компонентов серверной части | {len(go)} |")
    add(f"| Различных текстов лицензий | {len(license_groups(materials))} |")
    add("")

    if nonpermissive:
        add("## 2. Условия, требующие отдельного внимания")
        add("")
        add(
            "Условия этих компонентов следует сверить с фактическим составом поставки."
        )
        add("")
        for line in render_table(nonpermissive):
            add(line)
        add("")

    section = 3 if nonpermissive else 2
    add(f"## {section}. Компоненты интерфейса")
    add("")
    for line in render_table(npm):
        add(line)
    add("")

    if platform:
        section += 1
        add(f"## {section}. Сборки под конкретную платформу")
        add("")
        add(
            "Часть компонентов интерфейса поставляется отдельной сборкой под каждую платформу. "
            "Перечень взят из package-lock.json. Текст MIT для fsevents подтверждён "
            "по архиву пакета. Для остальных платформенных сборок приведены декларации "
            "из файла зависимостей. Комплект передачи проверяется по фактическому составу."
        )
        add("")
        for line in render_table(platform):
            add(line)
        add("")

    section += 1
    add(f"## {section}. Компоненты серверной части")
    add("")
    for line in render_table(go):
        add(line)
    add("")

    out.extend(inventory_lines(rows))
    section += 1
    add(f"## {section}. Шрифты")
    add("")
    out.extend(font_notices())
    return finish_notices(out, materials, section)


def finish_notices(out, materials, section):
    add = out.append
    section += 1
    add(f"## {section}. Тексты лицензий")
    add("")
    add(
        "Тексты приведены дословно. Один блок - один текст: компоненты, лицензии которых "
        "совпадают буква в букву, перечислены общим списком перед текстом."
    )
    add("")

    groups = license_groups(materials)
    for index, (text, members) in enumerate(groups, start=1):
        # Группа сводится по совпадению текста, а объявленная лицензия у её
        # участников может различаться: `dompurify` объявляет выбор между MPL и
        # Apache, соседи по тексту - просто Apache. Заголовок по первому
        # участнику выдавал бы двойную лицензию за одиночную.
        spdx = " / ".join(sorted({member.spdx for member in members}))
        add(f"### {section}.{index}. {spdx}")
        add("")
        add("Компоненты: " + ", ".join(f"`{m.name}` {m.version}" for m in members))
        add("")
        fence = fence_for(text)
        add(fence + "text")
        out.extend(text.splitlines())
        add(fence)
        add("")

    with_notice = [c for c in materials if c.notice_text]
    if with_notice:
        section += 1
        add(f"## {section}. Уведомления компонентов")
        add("")
        add(
            "Лицензия Apache-2.0 требует передавать вместе с поставкой содержимое файла NOTICE "
            "тех компонентов, у которых он есть. Ниже приведены такие файлы дословно."
        )
        add("")
        for component in with_notice:
            add(f"### {component.title}")
            add("")
            fence = fence_for(component.notice_text)
            add(fence + "text")
            out.extend(component.notice_text.splitlines())
            add(fence)
            add("")

    missing = [c for c in materials if not c.license_text]
    if missing:
        section += 1
        add(f"## {section}. Компоненты без вложенного текста лицензии")
        add("")
        add(
            "Проверьте условия и приложите необходимые материалы до передачи."
        )
        add("")
        for line in render_table(missing):
            add(line)
        add("")

    return "\n".join(out).rstrip() + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check",
        action="store_true",
        help="не писать файл, а сверить его с текущим составом зависимостей",
    )
    parser.add_argument("--shipment-template", type=Path, help="Сохранить пустую ведомость JSON")
    parser.add_argument("--check-release", type=Path, help="Сверить комплект по ведомости JSON")
    parser.add_argument("--revision", help="Полный SHA проверяемой ревизии для ведомости")
    parser.add_argument("--development-output", type=Path,
                        help="Отдельный внутренний реестр инструментов разработки вне комплекта")
    args = parser.parse_args()
    if args.development_output and (args.shipment_template or args.check_release):
        parser.error("Внутренний реестр формируется отдельно от комплекта передачи")
    if args.development_output and args.development_output.resolve() == NOTICES_PATH.resolve():
        parser.error("Нельзя заменять реестр продукта внутренним реестром")
    if (args.shipment_template or args.check_release) and not re.fullmatch(r"[a-f0-9]{40}", args.revision or ""):
        parser.error("Для ведомости укажите --revision с полным SHA сборки")

    npm, platform = collect_npm()
    go = collect_go()
    product, tools, dev = partition_inventory(npm, platform, go)
    rendered = render(npm, platform, go, inventory=product)
    if args.development_output:
        internal = render_development(tools, dev)
        if args.check:
            if not args.development_output.is_file() or read_text(args.development_output) != internal:
                print("Внутренний реестр отсутствует или устарел", file=sys.stderr)
                return 1
        else:
            with args.development_output.open("xb") as target:
                target.write(internal.encode("utf-8"))
            return 0
    registry_sha = hashlib.sha256(rendered.encode("utf-8")).hexdigest()
    rows = product + tools
    gaps = material_gaps(product)
    if gaps:
        print(f"Требуется сверка лицензий или отдельных текстов для {len(gaps)} позиций.", file=sys.stderr)
    if args.shipment_template:
        if args.check or args.check_release:
            parser.error("Шаблон создаётся отдельно от проверки")
        with args.shipment_template.open("x", encoding="utf-8") as file:
            json.dump(shipment_template(rows, args.revision, registry_sha), file, ensure_ascii=False, indent=2)
        return 0
    if args.check_release:
        path = args.check_release
        manifest = json.loads(read_text(path))
        issues = release_issues(rows, manifest, path.parent, args.revision, registry_sha)
        if not issues:
            issues.extend(development_issues(tools, manifest["components"]))
        if issues:
            print("Комплект неполный. Передачу приостановить.", file=sys.stderr)
            print("\n".join(issues), file=sys.stderr)
            return 2
    if args.check or args.check_release:
        if not NOTICES_PATH.is_file():
            print("THIRD-PARTY-NOTICES.md отсутствует", file=sys.stderr)
            return 1
        if read_text(NOTICES_PATH) != rendered:
            print(
                "THIRD-PARTY-NOTICES.md разошёлся с составом зависимостей: "
                "выполните python3 scripts/gen-third-party-notices.py",
                file=sys.stderr,
            )
            return 1
        print("THIRD-PARTY-NOTICES.md соответствует составу зависимостей")
        return 0

    NOTICES_PATH.write_bytes(rendered.encode("utf-8"))
    print(f"записан {NOTICES_PATH.relative_to(REPO_ROOT)}")
    return 0


def development_issues(tools, components):
    return [f"{key} — инструмент разработки включён в комплект продукта"
            for key, *_ in tools if components[key]["included"] is True]


if __name__ == "__main__":
    sys.exit(main())
