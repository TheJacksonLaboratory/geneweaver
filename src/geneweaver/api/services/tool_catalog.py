"""What each analysis tool is, and the options its form offers, from the database (G3-801).

Legacy built its tool forms from `odestatic.tool` (name, description, order, whether it is
active) and `odestatic.tool_param` (each option's description, default, choices and widget),
under its own names: ``DBSCAN_minPts``, ``"Included"``/``"Excluded"``. The v3 tools take
other names and types -- ``min_points``, ``true``/``false`` -- so the rows are served here
with the v3 parameter each one sets and its values in v3's types, and the analysis page can
render a form from them rather than keeping its own copy (`tool-options.ts`).

Visible legacy options v3 cannot honour are listed apart, with why, rather than dropped
silently; options legacy itself hid (``tp_visible = false``) are left out.
"""

import json
from dataclasses import dataclass, field
from typing import Any

from geneweaver.db import tool as db_tool
from geneweaver.tools.thresholds import ThresholdOptions
from psycopg import Cursor

from geneweaver.api.services.tools import UnknownToolError, tool_availability

#: v3 tool -> legacy classname. UpSet and Similar gene sets have no `odestatic.tool` row.
LEGACY_CLASSNAMES: dict[str, str | None] = {
    "abba": "ABBA",
    "boolean_algebra": "BooleanAlgebra",
    "combine": "Combine",
    "dbscan": "DBSCAN",
    "geneset_graph": "GeneSetViewer",
    "hypergeometric": "HyperGeometric",
    "jaccard_clustering": "JaccardClustering",
    "jaccard_similarity": "JaccardSimilarity",
    "mset": "MSET",
    "phenome_map": "PhenomeMap",
    "triclique": "TricliqueViewer",
    "upset": None,
    "similar_genesets": None,
}

#: Names and descriptions for tools with no `odestatic.tool` row.
UNLISTED_TOOLS: dict[str, tuple[str, str]] = {
    "upset": ("UpSet", "Count the genes in each combination of the gene sets (an UpSet plot)."),
    "similar_genesets": (
        "Similar GeneSets",
        "Find the gene sets most like one gene set, by Jaccard similarity of their genes.",
    ),
}


@dataclass(frozen=True)
class ParameterSpec:
    """The v3 parameter a legacy option sets, how its values convert, and how v3 shows it.

    Legacy's own text is often unfit for a form: the label is the ``tp_name`` suffix
    (``minPts``, ``SupressDisconnected``) and the description repeats it (``Epsilon``). So
    the label and help text v3 shows are set here; legacy's description is kept beside them.

    :param kind: ``flag`` (Included/Enabled/On/True -> true), ``integer``, ``number``,
        ``lower`` (a lowercased choice), or ``degree`` (an integer or ``"auto"``).
    :param widget: How v3 draws it, where that differs from legacy's ``tp_seltype``.
    :param minimum: The smallest value a number field takes.
    :param choices: ``(value, label)`` pairs replacing legacy's list where that list is a
        placeholder: MinDegree's ``["1"]`` stands for "Auto or a number".
    :param choice_labels: Labels replacing legacy's own for some values.
    """

    key: str
    kind: str
    label: str | None = None
    description: str | None = None
    widget: str | None = None
    minimum: int | None = None
    choices: tuple[tuple[Any, str], ...] | None = None
    choice_labels: dict[Any, str] = field(default_factory=dict)


HOMOLOGY_HELP = (
    "Included treats orthologous genes from different species as the same gene, so gene sets "
    "from different species can overlap."
)
PAIRWISE_DELETION_HELP = (
    "For two gene sets measured on different microarray platforms, count only the genes both "
    "platforms measure. No effect on gene sets of gene identifiers."
)


def _homology(classname: str) -> tuple[str, ParameterSpec]:
    # A radio pair rather than legacy's select: two choices read better side by side.
    return f"{classname}_Homology", ParameterSpec(
        "include_homology", "flag", "Homology", HOMOLOGY_HELP, widget="radio"
    )


def _pairwise_deletion(classname: str) -> tuple[str, ParameterSpec]:
    return f"{classname}_PairwiseDeletion", ParameterSpec(
        "pairwise_deletion", "flag", "Pairwise deletion", PAIRWISE_DELETION_HELP
    )


#: Legacy ``tp_name`` -> the v3 parameter it sets.
PARAMETERS: dict[str, ParameterSpec] = dict(
    [
        *(
            _homology(c)
            for c in (
                "Combine",
                "DBSCAN",
                "GeneSetViewer",
                "HyperGeometric",
                "JaccardClustering",
                "JaccardSimilarity",
                "PhenomeMap",
                "TricliqueViewer",
            )
        ),
        _pairwise_deletion("HyperGeometric"),
        _pairwise_deletion("JaccardSimilarity"),
        (
            "BooleanAlgebra_Relation",
            ParameterSpec(
                "relation",
                "lower",
                "Relation",
                "Which of the gene sets' genes to report.",
                # Legacy's "Except" is the genes in exactly one of the gene sets.
                choice_labels={"except": "Symmetric difference"},
            ),
        ),
        (
            "DBSCAN_epsilon",
            ParameterSpec(
                "epsilon",
                "integer",
                "Epsilon",
                "How many gene-set links apart two genes may be and still count as neighbours.",
                minimum=1,
            ),
        ),
        (
            "DBSCAN_minPts",
            ParameterSpec(
                "min_points",
                "integer",
                "Minimum points",
                "How many neighbours a gene needs to start a cluster.",
                minimum=1,
            ),
        ),
        (
            "GeneSetViewer_MinDegree",
            ParameterSpec(
                "min_degree",
                "degree",
                "Minimum degree",
                "Draw only genes in at least this many of the gene sets. Auto picks a cut as "
                "legacy did.",
                widget="select",
                choices=(("auto", "Auto"), *((n, str(n)) for n in range(1, 11))),
            ),
        ),
        (
            "GeneSetViewer_SupressDisconnected",
            ParameterSpec(
                "suppress_disconnected",
                "flag",
                "Hide disconnected gene sets",
                "Leave out gene sets none of whose genes reach the minimum degree.",
                widget="checkbox",
            ),
        ),
        (
            "JaccardClustering_Method",
            ParameterSpec(
                "method",
                "lower",
                "Method",
                "How the distance between two clusters is measured when deciding which to merge.",
            ),
        ),
        (
            "JaccardSimilarity_p-Value",
            ParameterSpec(
                "p_value_threshold",
                "number",
                "p-value threshold",
                "Pairs with a p-value above this are shown as not significant. It only shades "
                "and flags results; no pair is removed.",
            ),
        ),
        (
            "MSET_NumberofTrials",
            ParameterSpec(
                "number_of_samples",
                "integer",
                "Number of trials",
                "Random samples drawn to estimate the p-value. More trials take longer.",
            ),
        ),
        (
            "PhenomeMap_DisableBootstrap",
            ParameterSpec(
                "disable_bootstrap",
                "flag",
                "Disable bootstrap",
                "Skip the bootstrap reduction that otherwise runs on graphs of over 100 nodes.",
            ),
        ),
        (
            "PhenomeMap_MaxLevel",
            ParameterSpec(
                "max_level",
                "integer",
                "Maximum level",
                "Cut the graph below the first level wider than this; 0 keeps every level.",
            ),
        ),
        (
            "PhenomeMap_MinGenes",
            ParameterSpec(
                "min_genes", "integer", "Minimum genes", "The fewest genes a node may hold."
            ),
        ),
        (
            "PhenomeMap_UseFDR",
            ParameterSpec(
                "use_fdr",
                "flag",
                "Use FDR",
                "Derive the link threshold with a Benjamini-Hochberg false discovery rate "
                "correction.",
            ),
        ),
        (
            "PhenomeMap_p-Value",
            ParameterSpec(
                "p_value_threshold",
                "number",
                "p-value threshold",
                "Keep only the links scoring at or below this; 1.0 keeps them all.",
            ),
        ),
    ]
)

#: Visible legacy options v3 does not offer, and why.
UNSUPPORTED: dict[str, str] = {
    "PhenomeMap_MaxInNode": "How many symbols a node shows is the page's choice, not the tool's.",
    "PhenomeMap_HideUnEmphasized": (
        "Nodes holding an emphasis gene are highlighted; the others are not hidden."
    ),
    "PhenomeMap_Permutations": "The permutation test (an add-on in legacy) is not ported.",
    "PhenomeMap_PermutationTimeLimit": "The permutation test (an add-on in legacy) is not ported.",
    "TricliqueViewer_Methods": "v3's Triclique uses exact gene overlap only.",
}


def _v3_field(
    key: str,
    label: str,
    description: str,
    type_: str,
    widget: str,
    default: Any,
    choices: tuple[tuple[Any, str], ...] = (),
    minimum: int | None = None,
    shown_when: dict[str, list[Any]] | None = None,
) -> dict[str, Any]:
    """A form field with no `tool_param` row behind it, in the shape `parameter` returns."""
    return {
        "key": key,
        "label": label,
        "description": description,
        "type": type_,
        "widget": widget,
        "default": default,
        "options": [value for value, _ in choices],
        "choices": [{"value": value, "label": text} for value, text in choices],
        "minimum": minimum,
        "shown_when": shown_when,
        "legacy_name": None,
        "legacy_description": None,
    }


#: Legacy kept a saved list per user (its Emphasis page, `usr2gene`) and applied it to every
#: run; v3 takes the genes with the run, so a run records what it highlighted.
EMPHASIS_GENES = _v3_field(
    "emphasis_genes",
    "Emphasis genes",
    "Gene symbols to highlight in the result, separated by spaces or commas.",
    "array",
    "genes",
    [],
)

#: Options v3 adds that legacy's table has no row for.
V3_PARAMETERS: dict[str, list[dict[str, Any]]] = {
    "upset": [
        # The form's default is legacy's, Included, as for every other tool. `POST
        # /tools/upset` still defaults to False when the option is left out.
        _v3_field(
            "include_homology",
            "Homology",
            HOMOLOGY_HELP,
            "boolean",
            "radio",
            True,
            ((True, "Included"), (False, "Excluded")),
        ),
        _v3_field(
            "include_zeros",
            "Include empty combinations",
            "Also list the combinations no gene belongs to (legacy: zero-size intersections).",
            "boolean",
            "checkbox",
            False,
        ),
    ],
    "boolean_algebra": [
        _v3_field(
            "at_least",
            "In at least N gene sets",
            "Report the genes found in at least this many of the gene sets.",
            "integer",
            "number",
            2,
            minimum=1,
            # Meaningless outside an intersection, so neither shown nor sent there.
            shown_when={"relation": ["intersection"]},
        )
    ],
    "geneset_graph": [EMPHASIS_GENES],
    "phenome_map": [EMPHASIS_GENES],
}

_TRUE = {"true", "1", "yes", "on", "included", "enabled"}
_FALSE = {"false", "0", "no", "off", "excluded", "disabled"}
_TYPES = {"flag": "boolean", "integer": "integer", "number": "number", "lower": "string"}


def convert(kind: str, value: Any) -> Any:
    """A legacy option value in v3's type; returned unchanged if it does not convert."""
    try:
        if kind == "flag":
            text = str(value).strip().lower()
            return True if text in _TRUE else False if text in _FALSE else value
        if kind == "integer":
            return int(value)
        if kind == "number":
            return float(value)
        if kind == "lower":
            return str(value).lower()
        if kind == "degree":
            return "auto" if str(value).strip().lower() == "auto" else int(value)
    except (TypeError, ValueError):
        return value
    return value


def _options(raw: object) -> list[Any]:
    """``tp_options``: a JSON list as text; anything else is no choices."""
    if not isinstance(raw, str):
        return []
    try:
        options = json.loads(raw)
    except ValueError:
        return []
    return options if isinstance(options, list) else []


def _widget(seltype: object, kind: str, options: list[Any]) -> str:
    """How legacy drew it, corrected: its table spells checkbox "chechbox" once."""
    if kind in ("integer", "number", "degree") and not options:
        return "number"
    text = str(seltype or "select").lower()
    return "checkbox" if text in ("checkbox", "chechbox") else text


_NUMERIC = ("integer", "number", "degree")


def parameter(row: dict[str, Any]) -> dict[str, Any] | None:
    """One `tool_param` row as a v3 form field, or None if v3 does not offer it.

    Each choice keeps legacy's own text as its label ("Included", "0.10", "Ward") beside the
    value v3 takes (``true``, ``0.1``, ``"ward"``), so a form shows what legacy showed and
    sends what v3 reads.
    """
    spec = PARAMETERS.get(row["tp_name"])
    if spec is None:
        return None
    choices = [(convert(spec.kind, raw), str(raw)) for raw in _options(row.get("tp_options"))]
    if spec.kind in _NUMERIC and len(choices) <= 1:
        # A one-entry list is legacy's placeholder (DBSCAN's ["1"]), not a choice.
        choices = []
    if spec.choices is not None:
        choices = list(spec.choices)
    options = [value for value, _ in choices]
    default = convert(spec.kind, row.get("tp_default"))
    if options and default not in options:
        if spec.kind in ("integer", "number") and isinstance(default, int | float):
            # A real default legacy's list leaves out (Jaccard's p-value 1.0): offer it too.
            choices = [(default, str(default)), *choices]
            options = [default, *options]
        else:
            # Not a value at all (BooleanAlgebra's default is "False"): legacy showed the first.
            default = options[0]
    return {
        "key": spec.key,
        "label": spec.label or row["tp_name"].split("_", 1)[-1],
        "description": spec.description or row.get("tp_description"),
        "type": _TYPES.get(spec.kind, "integer"),
        "widget": spec.widget or _widget(row.get("tp_seltype"), spec.kind, options),
        "default": default,
        "options": options,
        "choices": [
            {"value": value, "label": spec.choice_labels.get(value, text)}
            for value, text in choices
        ],
        "minimum": spec.minimum,
        "shown_when": None,
        "legacy_name": row["tp_name"],
        "legacy_description": row.get("tp_description"),
    }


def _tool_row(rows: list[dict[str, Any]], classname: str | None) -> dict[str, Any] | None:
    return next((row for row in rows if row["tool_classname"] == classname), None)


#: Database searches with endpoints of their own, not registered tools: always runnable.
#: Similar gene sets is described but not listed -- it runs from a gene set's page on one
#: gene set, and the Analyze page offers every listed tool for a gene set selection.
_SEARCHES = {"abba": True, "similar_genesets": False}


def _availability(listed_only: bool = False) -> dict[str, dict[str, Any]]:
    tools = tool_availability()
    for name, listed in _SEARCHES.items():
        if listed or not listed_only:
            tools[name] = {"available": True, "reason": None, "caveat": None}
    return tools


def _summary(name: str, state: dict[str, Any], row: dict[str, Any] | None) -> dict[str, Any]:
    label, description = UNLISTED_TOOLS.get(name, (name, None))
    return {
        **state,
        "name": name,
        "label": row["tool_name"] if row else label,
        "description": row["tool_description"] if row else description,
        "legacy_classname": LEGACY_CLASSNAMES.get(name),
        "active_in_legacy": (str(row["tool_active"]) == "1") if row else None,
        "sort": row["tool_sort"] if row else None,
    }


def catalogue(cursor: Cursor) -> dict[str, dict[str, Any]]:
    """Every tool the API runs, with its availability and its `odestatic.tool` entry."""
    rows = db_tool.get_tools(cursor)
    return {
        name: _summary(name, state, _tool_row(rows, LEGACY_CLASSNAMES.get(name)))
        for name, state in _availability(listed_only=True).items()
    }


def describe(cursor: Cursor, name: str) -> dict[str, Any]:
    """One tool, with the form fields it takes.

    ``parameters`` are its options as v3 takes them, each with the label, help text, choices,
    widget and bounds a form needs, and ``shown_when`` -- the other option values it is shown
    (and sent) for, or null for always; ``unsupported_legacy_parameters`` the
    legacy options it does not offer, with why; ``thresholds`` the JSON Schema of the run
    threshold options every tool accepts in ``parameters``.

    :raises UnknownToolError: For a name the API does not run.
    """
    state = _availability().get(name)
    if state is None:
        raise UnknownToolError(f"No tool registered as {name!r}.")
    classname = LEGACY_CLASSNAMES.get(name)
    row = _tool_row(db_tool.get_tools(cursor), classname)
    params = db_tool.get_tool_params(cursor, classname) if classname else []
    visible = [p for p in params if p.get("tp_visible") is not False]
    fields = [form_field for p in visible if (form_field := parameter(p))]
    fields += V3_PARAMETERS.get(name, [])
    return {
        **_summary(name, state, row),
        # Homology first, as legacy's forms put it; the rest in the table's order.
        "parameters": sorted(
            fields, key=lambda form_field: form_field["key"] != "include_homology"
        ),
        "unsupported_legacy_parameters": [
            {
                "legacy_name": p["tp_name"],
                "description": p.get("tp_description"),
                "reason": UNSUPPORTED[p["tp_name"]],
            }
            for p in visible
            if p["tp_name"] in UNSUPPORTED
        ],
        "thresholds": ThresholdOptions.model_json_schema(),
    }
