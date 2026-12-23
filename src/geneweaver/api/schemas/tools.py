"""Request and response schemas for running analysis tools."""

from typing import Literal

from geneweaver.tools.abba import ABBAInput
from geneweaver.tools.similar_genesets import SimilarGenesetsInput
from geneweaver.tools.thresholds import ThresholdOptions
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

#: With `include_zeros` the tool emits every combination of the requested gene sets --
#: 2^n - 1 of them -- rather than only those with genes. At the 20-set ceiling that is
#: over a million rows to build and serialise, which a synchronous request has no business
#: doing, so this case needs a much tighter bound than the sparse one.
MAX_GENESETS_WITH_ZEROS = 10


class UpSetRequest(ThresholdOptions):
    """Parameters for an UpSet run.

    Mirrors `geneweaver.tools.upset.UpSetInput`, minus the resolved gene memberships --
    those come from the database, keyed by the gene set ids given here -- plus the run's
    threshold choice (`ThresholdOptions`; every gene unless one is given).
    """

    geneset_ids: list[int] = Field(
        ...,
        min_length=2,
        max_length=20,
        description=(
            "Gene sets to intersect. At least two, since an UpSet plot of one set is "
            "just that set; capped to keep a synchronous run bounded."
        ),
    )
    include_zeros: bool = Field(
        default=False,
        description=(
            "Include combinations with no genes. The number of combinations is "
            f"2^n - 1, so this is capped at {MAX_GENESETS_WITH_ZEROS} gene sets."
        ),
    )
    include_homology: bool = Field(
        default=False,
        description=(
            "Merge homologous genes across the gene sets, so sets from different species "
            'intersect on their orthologs (legacy\'s "Homology: Included").'
        ),
    )

    @field_validator("geneset_ids")
    @classmethod
    def _reject_duplicate_ids(cls, value: list[int]) -> list[int]:
        """Refuse repeated ids rather than silently collapsing them.

        Gene memberships resolve into a dict keyed by gene set id, so a repeated id
        becomes one entry while the request still claims two. The result would then
        describe fewer gene sets than were asked for, with no indication why.
        """
        duplicates = sorted({item for item in value if value.count(item) > 1})
        if duplicates:
            raise ValueError(
                "Duplicate gene set ids: " + ", ".join(str(item) for item in duplicates)
            )
        return value

    @model_validator(mode="after")
    def _bound_zero_combinations(self) -> "UpSetRequest":
        """Keep a synchronous run's output bounded when every combination is requested."""
        if self.include_zeros and len(self.geneset_ids) > MAX_GENESETS_WITH_ZEROS:
            raise ValueError(
                f"include_zeros is limited to {MAX_GENESETS_WITH_ZEROS} gene sets "
                f"({len(self.geneset_ids)} requested): it emits every combination, "
                f"2^n - 1, which is "
                f"{2 ** len(self.geneset_ids) - 1:,} for this request."
            )
        return self


class UpSetIntersection(BaseModel):
    """One combination of gene sets and the number of genes exclusive to it."""

    geneset_ids: list[str] = Field(..., description="The gene sets in this combination.")
    size: int = Field(..., description="Genes appearing in exactly these gene sets.")


class UpSetResult(BaseModel):
    """The result of an UpSet run."""

    tool: str = Field(default="UpSet", description="The tool that produced this result.")
    geneset_ids: list[int] = Field(..., description="The gene sets that were run.")
    gene_counts: dict[str, int] = Field(
        ..., description="Genes resolved per gene set, keyed by gene set id."
    )
    thresholds: dict | None = Field(
        default=None, description="The run's threshold choice: the mode and any cutoffs."
    )
    intersections: list[UpSetIntersection] = Field(
        ..., description="Exclusive intersection sizes, largest first."
    )
    executed_by: Literal["in_process", "asynctask"] = Field(
        default="in_process", description="Where the run executed, as for every other tool."
    )
    run_id: int | None = Field(
        default=None,
        description=(
            "The AsyncTask run, to download, rerun or delete it through `/tools/runs/{run_id}`; "
            "None for a run that executed in-process."
        ),
    )


class ToolRunRequest(BaseModel):
    """Parameters for running any registered tool.

    The same bounds as `UpSetRequest` on the gene-set list, because the reason for them is
    the same: a synchronous request. `parameters` is deliberately free-form -- each tool
    reads its own options (`epsilon`/`min_points` for DBSCAN, `relation` for
    BooleanAlgebra, `method` for JaccardClustering) and documents them in its input
    builder. Typing it per tool would mean a request model per tool for no gain while runs
    are synchronous; when execution moves to AsyncTask the parameters become
    `odestatic.tool_param` rows and get validated from the database (roadmap A5).
    """

    geneset_ids: list[int] = Field(
        ...,
        min_length=2,
        max_length=20,
        description="Gene sets to analyse. Capped to keep a synchronous run bounded.",
    )
    parameters: dict = Field(
        default_factory=dict,
        description=(
            "Tool options; unknown keys are ignored. Every tool: `threshold` -- 'none' "
            "(default, every gene), 'uploader' (each gene set's stored threshold) or "
            "'custom', with `p_value`, `q_value` (keep genes <= the cutoff), "
            "`correlation_low/high`, `effect_low/high` (keep genes inside the range). "
            "`include_homology` "
            "(upset, dbscan, hypergeometric, jaccard_clustering, jaccard_similarity, "
            "phenome_map, combine); `pairwise_deletion` (jaccard_similarity, "
            "hypergeometric); `p_value_threshold` (jaccard_similarity, phenome_map); "
            "`method` (jaccard_clustering: ward, single, centroid, mcquitty, average, "
            "complete); `relation` and `at_least` (boolean_algebra); `epsilon` and "
            "`min_points` (dbscan); `min_degree` (a number or 'auto'), `suppress_disconnected`, "
            "`emphasis_genes` (geneset_graph); `group_b`, which of the gene sets form group B, the "
            "rest being group A (triclique); `number_of_samples` (mset); `min_genes`, "
            "`max_level`, `use_fdr`, `disable_bootstrap`, `emphasis_genes` (phenome_map). "
            "`emphasis_genes` is a list of gene symbols, or one string of them separated by "
            "spaces or commas, matched case-insensitively."
        ),
    )

    @field_validator("geneset_ids")
    @classmethod
    def _reject_duplicate_ids(cls, value: list[int]) -> list[int]:
        """Refuse repeated ids rather than silently collapsing them."""
        duplicates = sorted({item for item in value if value.count(item) > 1})
        if duplicates:
            raise ValueError(
                "Duplicate gene set ids: " + ", ".join(str(item) for item in duplicates)
            )
        return value


class ToolAvailability(BaseModel):
    """Whether one tool can be run through this API, and anything qualifying its result."""

    available: bool = Field(..., description="Whether a run would be accepted.")
    reason: str | None = Field(default=None, description="Why it cannot run, when it cannot.")
    caveat: str | None = Field(
        default=None,
        description="Qualifies how a successful result should be read, if anything does.",
    )


class ToolRunResult(BaseModel):
    """The result of running any tool.

    `result` is the tool's own output, dumped as given. Shaping it per tool in the API
    would mean nine response models that add nothing: the tools already define their output
    schemas, and the UI renders per tool regardless.
    """

    tool: str = Field(..., description="The tool that produced this result.")
    geneset_ids: list[int] = Field(..., description="The gene sets that were run.")
    gene_counts: dict[str, int] = Field(
        ..., description="Genes resolved per gene set, keyed by gene set id."
    )
    caveat: str | None = Field(
        default=None, description="Qualifies how to read this result, if anything does."
    )
    thresholds: dict | None = Field(
        default=None, description="The run's threshold choice: the mode and any cutoffs."
    )
    result: dict = Field(..., description="The tool's own output.")


class SimilarGenesetsRequest(SimilarGenesetsInput):
    """Parameters for Similar gene sets (legacy `/viewSimilarGenesets`).

    The options and their checks are the tool's own
    (`geneweaver.tools.similar_genesets.SimilarGenesetsInput`): the gene set, how many to
    return, and the run's threshold choice, which applies to every gene set compared.
    """


class ABBARequest(ABBAInput):
    """Parameters for an ABBA gene-centred search (legacy `ABBA_options.html`).

    Unlike the other tools, ABBA starts from genes: the seed is the genes given here plus
    the genes of any gene sets named, as the run's threshold choice keeps them. It then
    finds the gene sets containing those genes and the other genes that recur across them.
    The options and their checks are the tool's own (`geneweaver.tools.abba.ABBAInput`);
    this adds the seed gene sets, which the API gates and expands before the search sees
    them.
    """

    genes: list[str] = Field(
        default_factory=list,
        max_length=1000,
        description="Seed gene symbols, matched case-insensitively.",
    )
    geneset_ids: list[int] = Field(
        default_factory=list,
        max_length=20,
        description="Gene sets whose in-threshold genes join the seed.",
    )

    @model_validator(mode="after")
    def _needs_a_seed(self) -> "ABBARequest":
        """There is nothing to search from without at least one gene or gene set."""
        if not self.genes and not self.geneset_ids:
            raise ValueError("Give at least one seed gene or one gene set.")
        return self


class RunShare(BaseModel):
    """Whom to share a run with (G3-845): exactly these, replacing any earlier sharing.

    No groups, no users and no link makes the run private again.
    """

    model_config = ConfigDict(extra="forbid")

    group_ids: list[int] = Field(
        default_factory=list, max_length=500, description="Groups of yours to share it with."
    )
    user_emails: list[str] = Field(
        default_factory=list,
        max_length=500,
        description="GeneWeaver users to share it with, by the email they signed up with.",
    )
    link: bool = Field(
        default=False,
        description="Whether any signed-in user with the run's share link may read it.",
    )
    replace_link: bool = Field(
        default=False,
        description="Make a new link, so the current one stops working (with `link`).",
    )

    @field_validator("group_ids")
    @classmethod
    def _positive_groups(cls, value: list[int]) -> list[int]:
        if any(group_id <= 0 for group_id in value):
            raise ValueError("Group ids are positive integers.")
        return list(dict.fromkeys(value))

    @field_validator("user_emails")
    @classmethod
    def _emails(cls, value: list[str]) -> list[str]:
        emails = [email.strip().lower() for email in value if email.strip()]
        bad = [email for email in emails if "@" not in email or len(email) > 255]
        if bad:
            raise ValueError(f"Not an email address: {', '.join(bad)}.")
        return list(dict.fromkeys(emails))


class ShareLink(BaseModel):
    """A share link's token, as the UI reads it from the link (G3-845)."""

    model_config = ConfigDict(extra="forbid")

    token: str = Field(min_length=16, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
