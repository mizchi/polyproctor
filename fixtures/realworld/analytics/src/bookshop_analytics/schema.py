"""A validator for the subset of JSON Schema the bookshop contracts use.

The contracts (``contracts/order.schema.json``) use only these keywords:
``type``, ``required``, ``properties``, ``items``, ``enum``, ``pattern``,
``minimum``, ``minItems`` and ``format: date-time``. Supporting just those
keeps the validator small enough to read in one sitting, and a schema that
starts using anything else fails loudly with :class:`SchemaError` instead of
being silently half-checked.

Semantics follow JSON Schema 2020-12 for these keywords:

* keywords that only apply to one JSON type (``properties``, ``minimum`` ...)
  are ignored for instances of other types;
* ``pattern`` is a search, not a full match (anchor it with ``^...$``);
* ``integer`` accepts numbers with a zero fractional part (``1.0``) but not
  booleans, which Python happens to treat as integers;
* ``date-time`` is RFC 3339 ``date-time`` with a mandatory offset. Leap
  seconds (``:60``) are rejected because :mod:`datetime` cannot represent them.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any

#: Keywords that carry no validation meaning and are accepted anywhere.
ANNOTATION_KEYWORDS = frozenset({"$id", "$schema", "$comment", "title", "description"})
#: Keywords this validator enforces.
SUPPORTED_KEYWORDS = frozenset(
    {"type", "required", "properties", "items", "enum", "pattern", "minimum", "minItems", "format"}
)
SUPPORTED_FORMATS = frozenset({"date-time"})

_DATE_TIME = re.compile(r"^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$")


class SchemaError(ValueError):
    """The schema itself uses something this validator does not support."""


@dataclass(frozen=True, slots=True)
class ValidationError:
    """One violation, located by a JSONPath-like ``path`` such as ``$.items[0].qty``."""

    path: str
    message: str

    def __str__(self) -> str:
        return f"{self.path}: {self.message}"


def _is_number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


def _is_integer(value: Any) -> bool:
    if isinstance(value, float):
        return value.is_integer()
    return isinstance(value, int) and not isinstance(value, bool)


_TYPE_CHECKS: dict[str, Callable[[Any], bool]] = {
    "object": lambda v: isinstance(v, dict),
    "array": lambda v: isinstance(v, list),
    "string": lambda v: isinstance(v, str),
    "integer": _is_integer,
    "number": _is_number,
    "boolean": lambda v: isinstance(v, bool),
    "null": lambda v: v is None,
}


def is_date_time(value: str) -> bool:
    """Whether ``value`` is an RFC 3339 ``date-time`` with valid calendar fields."""
    if not _DATE_TIME.match(value):
        return False
    try:
        datetime.fromisoformat(value.upper())
    except ValueError:
        return False
    return True


class Validator:
    """Validates instances against one schema, checked and compiled up front."""

    def __init__(self, schema: Mapping[str, Any]) -> None:
        self._patterns: dict[str, re.Pattern[str]] = {}
        self._check(schema)
        self.schema = schema

    def errors(self, instance: Any) -> list[ValidationError]:
        """Every violation of the schema by ``instance``; empty when it is valid."""
        return list(self._validate(instance, self.schema, "$"))

    def _check(self, schema: Mapping[str, Any]) -> None:
        unknown = sorted(set(schema) - SUPPORTED_KEYWORDS - ANNOTATION_KEYWORDS)
        if unknown:
            raise SchemaError(f"unsupported keyword(s): {', '.join(unknown)}")
        if "format" in schema and schema["format"] not in SUPPORTED_FORMATS:
            raise SchemaError(f"unsupported format: {schema['format']!r}")
        if "type" in schema and schema["type"] not in _TYPE_CHECKS:
            raise SchemaError(f"unsupported type: {schema['type']!r}")
        if "pattern" in schema:
            self._patterns[schema["pattern"]] = re.compile(schema["pattern"])
        for sub in schema.get("properties", {}).values():
            self._check(sub)
        if "items" in schema:
            self._check(schema["items"])

    def _validate(self, instance: Any, schema: Mapping[str, Any], path: str) -> Iterator[ValidationError]:
        expected = schema.get("type")
        if expected is not None and not _TYPE_CHECKS[expected](instance):
            yield ValidationError(path, f"expected {expected}, got {_json_type(instance)}")
            return

        if "enum" in schema and instance not in schema["enum"]:
            allowed = ", ".join(repr(v) for v in schema["enum"])
            yield ValidationError(path, f"{instance!r} is not one of {allowed}")

        if isinstance(instance, str):
            pattern = schema.get("pattern")
            if pattern is not None and not self._patterns[pattern].search(instance):
                yield ValidationError(path, f"{instance!r} does not match {pattern!r}")
            if schema.get("format") == "date-time" and not is_date_time(instance):
                yield ValidationError(path, f"{instance!r} is not an RFC 3339 date-time")

        if _is_number(instance) and "minimum" in schema and instance < schema["minimum"]:
            yield ValidationError(path, f"{instance!r} is less than the minimum {schema['minimum']!r}")

        if isinstance(instance, list):
            if "minItems" in schema and len(instance) < schema["minItems"]:
                yield ValidationError(path, f"expected at least {schema['minItems']} item(s), got {len(instance)}")
            if "items" in schema:
                for index, element in enumerate(instance):
                    yield from self._validate(element, schema["items"], f"{path}[{index}]")

        if isinstance(instance, dict):
            for name in schema.get("required", []):
                if name not in instance:
                    yield ValidationError(path, f"missing required property {name!r}")
            for name, sub in schema.get("properties", {}).items():
                if name in instance:
                    yield from self._validate(instance[name], sub, f"{path}.{name}")


def _json_type(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int):
        return "integer"
    if isinstance(value, float):
        return "number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, list):
        return "array"
    if isinstance(value, dict):
        return "object"
    return type(value).__name__
