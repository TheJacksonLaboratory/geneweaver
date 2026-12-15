"""Groups: create, list, join, rename, delete, and their members and admins (G3-796).

Every route needs a signed-in user (401 otherwise). Group admins change a group; members see
it; anyone signed in may join a public one. The rows are legacy's, so a group made here is
the same group in the legacy UI. See `services/access.py` and `services/groups.py`.
"""

from typing import Annotated

from fastapi import APIRouter, Path, Security, status
from jax.apiutils import Response

from geneweaver.api import dependencies as deps
from geneweaver.api.schemas.auth import UserInternal
from geneweaver.api.schemas.sharing import GroupCreate, GroupUpdate, MemberAdd, MemberUpdate
from geneweaver.api.services import groups as group_service

from .utilities import refuse_on_access_error

router = APIRouter(prefix="/groups", tags=["groups"])

GroupId = Annotated[int, Path(ge=1, description="A group id (`grp_id`).")]
UserId = Annotated[int, Path(ge=1, description="A member's GeneWeaver user id.")]


@router.get("")
def list_groups(
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """The groups you belong to, with your `role` (admin or member) in each."""
    return Response(object=refuse_on_access_error(lambda: group_service.list_groups(cursor, user)))


@router.get("/public")
def list_public_groups(
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Public groups you are not in, which you may join."""
    return Response(
        object=refuse_on_access_error(lambda: group_service.list_public_groups(cursor, user))
    )


@router.post("", status_code=status.HTTP_201_CREATED)
def create_group(
    body: GroupCreate,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Create a group (private unless `private` is false), with you as its admin."""
    return Response(
        object=refuse_on_access_error(
            lambda: group_service.create_group(cursor, user, body.name, body.private)
        )
    )


@router.get("/{group_id}")
def get_group(
    group_id: GroupId,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """A group you belong to, with its members (`is_you` marks yours); 403 if not in it."""
    return Response(
        object=refuse_on_access_error(lambda: group_service.get_group(cursor, user, group_id))
    )


@router.patch("/{group_id}")
def update_group(
    group_id: GroupId,
    body: GroupUpdate,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Rename a group or change whether it is private; its admins only."""
    return Response(
        object=refuse_on_access_error(
            lambda: group_service.update_group(
                cursor, user, group_id, **body.model_dump(exclude_unset=True)
            )
        )
    )


@router.delete("/{group_id}")
def delete_group(
    group_id: GroupId,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Delete a group and stop sharing every project with it; its admins only."""
    refuse_on_access_error(lambda: group_service.delete_group(cursor, user, group_id))
    return Response(object={"deleted": group_id})


@router.post("/{group_id}/join")
def join_group(
    group_id: GroupId,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Join a public group as a member; 403 for a private one, 409 if you are in it."""
    return Response(
        object=refuse_on_access_error(lambda: group_service.join_group(cursor, user, group_id))
    )


@router.post("/{group_id}/members", status_code=status.HTTP_201_CREATED)
def add_member(
    group_id: GroupId,
    body: MemberAdd,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Add a GeneWeaver user by email (an admin if `admin`); the group's admins only.

    404 if no user has that email, 409 if they are in the group. They get an in-app
    notification, as in legacy.
    """
    return Response(
        object=refuse_on_access_error(
            lambda: group_service.add_member(cursor, user, group_id, body.email, body.admin)
        )
    )


@router.patch("/{group_id}/members/{user_id}")
def update_member(
    group_id: GroupId,
    user_id: UserId,
    body: MemberUpdate,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Make a member an admin, or an admin a member; 409 for the group's last admin."""
    return Response(
        object=refuse_on_access_error(
            lambda: group_service.update_member(cursor, user, group_id, user_id, body.admin)
        )
    )


@router.delete("/{group_id}/members/{user_id}")
def remove_member(
    group_id: GroupId,
    user_id: UserId,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Remove a member (the group's admins), or leave (your own id).

    409 for the group's last admin, who deletes the group or names another admin instead.
    """
    refuse_on_access_error(lambda: group_service.remove_member(cursor, user, group_id, user_id))
    return Response(object={"removed": user_id, "group_id": group_id})
