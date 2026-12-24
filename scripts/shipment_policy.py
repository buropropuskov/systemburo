"""Проверка правила поставки приложения, без юридической оценки лицензий."""

import re


_RESTRICTED = re.compile(r"(?<![a-z0-9])A?GPL(?=$|[^a-z]|v\d)", re.I)


def _branches(expression, *, selection=False):
    """Возможные наборы обязательных лицензий для AND, OR и скобок."""
    tokens = re.findall(r"[()]|[^()\s]+", expression)
    if not tokens or len(tokens) > 64:
        raise ValueError
    stream = iter(tokens)
    token = next(stream, None)

    def parse(priority=0):
        nonlocal token
        if token == "(":
            token = next(stream, None)
            result = parse()
            if token != ")":
                raise ValueError
        elif token and token.upper() not in ("AND", "OR", "WITH") and re.fullmatch(
            r"[A-Za-z0-9][A-Za-z0-9.-]*\+?", token
        ):
            result = {frozenset([token])}
        else:
            raise ValueError
        token = next(stream, None)
        precedence = {"AND": 2, "OR": 1}
        while precedence.get(token, 0) > priority:
            op = token
            token = next(stream, None)
            right = parse(precedence[op])
            if op == "OR":
                if selection:
                    raise ValueError
                result |= right
            else:
                # Не разворачиваем произвольно большие произведения альтернатив.
                if len(result) * len(right) > 256:
                    raise ValueError
                result = {a | b for a in result for b in right}
        return result

    result = parse()
    if token is not None:
        raise ValueError
    return result


def _text(value):
    return value.strip() if isinstance(value, str) else ""


def _issue(expression, item, verified=""):
    choice = _text(item.get("choice"))
    if verified and choice and choice != verified:
        return "выбор лицензии расходится с проверенным"
    if not _RESTRICTED.search(expression):
        return None
    try:
        permitted = {branch for branch in _branches(expression)
                     if not any(_RESTRICTED.search(name) for name in branch)}
        if not permitted:
            return "обязательная GPL/AGPL в составе приложения"
        if not verified and not (choice and _text(item.get("review"))):
            return "для альтернативы GPL/AGPL нужны выбор лицензии и подтверждение проверки"
        if not _branches(verified or choice, selection=True) <= permitted:
            return "выбор не соответствует полной ветви без GPL/AGPL"
    except ValueError:
        return "не удалось проверить выражение лицензии с GPL/AGPL"
    return None


def policy_issues(rows, manifest) -> list[str]:
    """Состав и типы проверяет генератор. Образы и инструменты учитываются отдельно."""
    issues = []
    components = manifest.get("components", {})
    if isinstance(components, dict):
        for key, component, *_ in rows:
            item = components.get(key)
            if not isinstance(item, dict) or item.get("included") is not True:
                continue
            expression = _text(component.spdx)
            if not expression or expression == "не указана":
                expression = _text(item.get("licence"))
            reason = _issue(expression, item, _text(component.choice))
            if reason:
                issues.append(f"{key} — {reason}")
    embedded = manifest.get("embedded", [])
    if isinstance(embedded, list):
        for item in embedded:
            if isinstance(item, dict) and item.get("included") is True:
                reason = _issue(_text(item.get("licence")), item)
                if reason:
                    issues.append(f"{item.get('name')} — {reason}")
    return issues
