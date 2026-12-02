"""A cursor that answers queries from rules, for testing services that write SQL (G3-796)."""

from collections.abc import Callable, Iterable
from typing import Any
from unittest.mock import Mock

Answer = Iterable[Any] | Callable[[dict], Iterable[Any]]


def sql_text(query: Any) -> str:
    """A query as one line of text, whether a string or composed with `psycopg.sql`."""
    text = query if isinstance(query, str) else query.as_string(None)
    return " ".join(text.split())


class FakeCursor:
    """Answers each query from the first rule whose text it contains, and records them all.

    :param rules: ``(needle, rows)`` pairs; `rows` may be a function of the query's params.
        A query no rule matches returns no rows.
    """

    def __init__(self, rules: list[tuple[str, Answer]] | None = None) -> None:
        self.rules = list(rules or [])
        self.executed: list[tuple[str, dict]] = []
        self.row_factory = None
        self.connection = Mock()
        self._rows: list[Any] = []

    def execute(self, query: Any, params: dict | None = None) -> None:
        """Record the query and answer it from the first matching rule."""
        text = sql_text(query)
        self.executed.append((text, params or {}))
        for needle, answer in self.rules:
            if needle in text:
                rows = answer(params or {}) if callable(answer) else answer
                self._rows = list(rows)
                return
        self._rows = []

    def fetchone(self) -> Any:
        """The first row of the last answer, or None."""
        return self._rows[0] if self._rows else None

    def fetchall(self) -> list[Any]:
        """Every row of the last answer."""
        return list(self._rows)

    def statements(self, needle: str) -> list[tuple[str, dict]]:
        """The executed queries containing `needle`, with their params."""
        return [(text, params) for text, params in self.executed if needle in text]

    @property
    def committed(self) -> bool:
        """Whether the service committed."""
        return self.connection.commit.called
