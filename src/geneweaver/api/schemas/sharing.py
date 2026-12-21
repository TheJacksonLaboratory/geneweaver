"""Request bodies for projects, groups and gene-set sharing (G3-796)."""

from pydantic import BaseModel, ConfigDict, Field, field_validator

#: Legacy's `pj_name` and `grp_name` are unbounded varchars; this keeps names usable.
NAME_LENGTH = 255
#: One request's gene sets, as the tools take at most a few hundred.
MAX_GENESETS = 1000


def _clean_name(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    if not value:
        raise ValueError("A name is required.")
    return value


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class GenesetIds(_Body):
    """Gene sets to add to, or remove from, a project."""

    geneset_ids: list[int] = Field(min_length=1, max_length=MAX_GENESETS)

    @field_validator("geneset_ids")
    @classmethod
    def _positive(cls, value: list[int]) -> list[int]:
        if any(gs_id <= 0 for gs_id in value):
            raise ValueError("Gene set ids are positive integers.")
        return list(dict.fromkeys(value))


class ProjectCreate(_Body):
    """A new project, optionally holding gene sets from the start (legacy's "new project")."""

    name: str = Field(max_length=NAME_LENGTH)
    notes: str = ""
    starred: bool = False
    geneset_ids: list[int] = Field(default_factory=list, max_length=MAX_GENESETS)

    @field_validator("name")
    @classmethod
    def _check_name(cls, value: str | None) -> str | None:
        return _clean_name(value)

    @field_validator("geneset_ids")
    @classmethod
    def _positive(cls, value: list[int]) -> list[int]:
        return GenesetIds._positive(value) if value else value


class ProjectUpdate(_Body):
    """The project fields to change; those left out keep their value."""

    name: str | None = Field(default=None, max_length=NAME_LENGTH)
    notes: str | None = None
    starred: bool | None = None

    @field_validator("name")
    @classmethod
    def _check_name(cls, value: str | None) -> str | None:
        return _clean_name(value)


class GroupIds(_Body):
    """The groups a project or gene set is shared with, or is to be shared with."""

    group_ids: list[int] = Field(max_length=500)

    @field_validator("group_ids")
    @classmethod
    def _unique(cls, value: list[int]) -> list[int]:
        return list(dict.fromkeys(value))


class GroupCreate(_Body):
    """A new group; its creator is its first admin."""

    name: str = Field(max_length=NAME_LENGTH)
    private: bool = True

    @field_validator("name")
    @classmethod
    def _check_name(cls, value: str | None) -> str | None:
        return _clean_name(value)


class GroupUpdate(_Body):
    """The group fields to change; those left out keep their value."""

    name: str | None = Field(default=None, max_length=NAME_LENGTH)
    private: bool | None = None

    @field_validator("name")
    @classmethod
    def _check_name(cls, value: str | None) -> str | None:
        return _clean_name(value)


class MemberAdd(_Body):
    """A user to add to a group, by the email they signed up with."""

    email: str = Field(min_length=3, max_length=NAME_LENGTH)
    admin: bool = False

    @field_validator("email")
    @classmethod
    def _email(cls, value: str) -> str:
        value = value.strip().lower()
        if "@" not in value:
            raise ValueError("An email address is required.")
        return value


class MemberUpdate(_Body):
    """Make a member an admin of the group, or an admin a plain member."""

    admin: bool
