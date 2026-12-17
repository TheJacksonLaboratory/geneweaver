"""Projects: create, list, rename, star, delete, their gene sets, and sharing (G3-796).

Every route needs a signed-in user (401 otherwise). Who may do what -- and why a project's
gene-set list can be shorter than its count -- is `services/access.py`. The rows are legacy's,
so a project made here is the same project in the legacy UI.
"""

from typing import Annotated

from fastapi import APIRouter, Path, Query, Security, status
from jax.apiutils import Response

from geneweaver.api import dependencies as deps
from geneweaver.api.schemas.auth import UserInternal
from geneweaver.api.schemas.sharing import GenesetIds, GroupIds, ProjectCreate, ProjectUpdate
from geneweaver.api.services import projects as project_service

from .utilities import refuse_on_access_error

router = APIRouter(prefix="/projects", tags=["projects"])

ProjectId = Annotated[int, Path(ge=1, description="A project id (`pj_id`).")]


@router.get("")
def list_projects(
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
    shared: Annotated[
        bool, Query(description="Projects other users have shared with you, not your own.")
    ] = False,
) -> Response:
    """Your projects -- or, with `shared`, others' projects shared with your groups.

    Starred first, then by name. Each gives its `geneset_count`, whether it is `public`, and
    the `groups` it is shared with: all of them for its owner, those you are in otherwise.
    """
    return Response(
        object=refuse_on_access_error(
            lambda: project_service.list_projects(cursor, user, shared=shared)
        )
    )


@router.post("", status_code=status.HTTP_201_CREATED)
def create_project(
    body: ProjectCreate,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Create a private project, holding `geneset_ids` if given (all must be readable)."""
    return Response(
        object=refuse_on_access_error(
            lambda: project_service.create_project(cursor, user, **body.model_dump())
        )
    )


@router.get("/{project_id}")
def get_project(
    project_id: ProjectId,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """One project you own or that is shared with you; 403 if neither, 404 if none."""
    return Response(
        object=refuse_on_access_error(
            lambda: project_service.get_project(cursor, user, project_id)
        )
    )


@router.patch("/{project_id}")
def update_project(
    project_id: ProjectId,
    body: ProjectUpdate,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Rename a project, change its notes, or star it; its owner or a GeneWeaver admin."""
    return Response(
        object=refuse_on_access_error(
            lambda: project_service.update_project(
                cursor, user, project_id, **body.model_dump(exclude_unset=True)
            )
        )
    )


@router.delete("/{project_id}")
def delete_project(
    project_id: ProjectId,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Delete a project; its gene sets are not deleted. Its owner or a GeneWeaver admin."""
    refuse_on_access_error(lambda: project_service.delete_project(cursor, user, project_id))
    return Response(object={"deleted": project_id})


@router.get("/{project_id}/genesets")
def list_project_genesets(
    project_id: ProjectId,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """The project's gene sets you can read; `withheld` counts those you cannot."""
    return Response(
        object=refuse_on_access_error(
            lambda: project_service.list_project_genesets(cursor, user, project_id)
        )
    )


@router.post("/{project_id}/genesets")
def add_project_genesets(
    project_id: ProjectId,
    body: GenesetIds,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Add gene sets to a project; each must be one you can read, or none is added.

    Gene sets already in it are reported in `already_in_project`, not refused.
    """
    return Response(
        object=refuse_on_access_error(
            lambda: project_service.add_genesets(cursor, user, project_id, body.geneset_ids)
        )
    )


@router.delete("/{project_id}/genesets")
def remove_project_genesets(
    project_id: ProjectId,
    cursor: deps.CursorDep,
    geneset_ids: Annotated[list[int], Query(min_length=1, description="Gene sets to remove.")],
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Take gene sets out of a project (not delete them); ids not in it are ignored."""
    return Response(
        object=refuse_on_access_error(
            lambda: project_service.remove_genesets(cursor, user, project_id, geneset_ids)
        )
    )


@router.put("/{project_id}/groups")
def share_project(
    project_id: ProjectId,
    body: GroupIds,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Share the project with exactly these groups of yours; `[]` makes it private.

    Its owner only. Members of those groups can then read the project and, through it, its
    gene sets -- on every gene-set and tool endpoint, not only here.
    """
    return Response(
        object=refuse_on_access_error(
            lambda: project_service.share_project(cursor, user, project_id, body.group_ids)
        )
    )
