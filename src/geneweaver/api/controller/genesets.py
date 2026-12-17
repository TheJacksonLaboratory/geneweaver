"""Endpoints related to genesets."""

import json
from datetime import date, datetime
from tempfile import TemporaryDirectory
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Security
from fastapi.responses import FileResponse, StreamingResponse
from geneweaver.core.enum import GeneIdentifier, GenesetTier, Species
from geneweaver.core.schema.geneset import GeneValue
from geneweaver.core.schema.publication import Publication
from geneweaver.core.schema.score import ScoreType
from geneweaver.db import search as db_search
from jax.apiutils import CollectionResponse, Response

from geneweaver.api import dependencies as deps
from geneweaver.api.schemas.auth import UserInternal
from geneweaver.api.schemas.search import GenesetSearch
from geneweaver.api.schemas.sharing import GroupIds
from geneweaver.api.services import geneset as geneset_service
from geneweaver.api.services import geneset_sharing as sharing_service
from geneweaver.api.services import publications as publication_service

from . import message as api_message
from .utilities import raise_http_error, refuse_on_access_error

router = APIRouter(prefix="/genesets", tags=["genesets"])


@router.get("")
def get_visible_genesets(
    cursor: deps.CursorDep,
    user: deps.OptionalFullUserDep,
    gs_id: Annotated[
        int | None,
        Query(
            format="int64",
            minimum=0,
            maxiumum=9223372036854775807,
            description=api_message.GENESET_ID,
        ),
    ] = None,
    only_my_genesets: Annotated[bool | None, Query(description=api_message.ONLY_MY_GS)] = False,
    curation_tier: Annotated[set[GenesetTier] | None, Query()] = None,
    species: Species | None = None,
    name: Annotated[str | None, Query(description=api_message.NAME)] = None,
    abbreviation: Annotated[str | None, Query(description=api_message.ABBREVIATION)] = None,
    publication_id: Annotated[
        int | None,
        Query(
            format="int64",
            minimum=0,
            maxiumum=9223372036854775807,
            description=api_message.PUBLICATION_ID,
        ),
    ] = None,
    pubmed_id: Annotated[
        int | None,
        Query(
            format="int64",
            minimum=0,
            maxiumum=9223372036854775807,
            description=api_message.PUBMED_ID,
        ),
    ] = None,
    gene_id_type: GeneIdentifier | None = None,
    ontology_term: str | None = None,
    search_text: Annotated[str | None, Query(description=api_message.SEARCH_TEXT)] = None,
    with_publication_info: Annotated[bool, Query(description=api_message.ONLY_MY_GS)] = True,
    score_type: Annotated[set[ScoreType] | None, Query()] = None,
    size_less_than: Annotated[
        int | None,
        Query(
            format="int64",
            minimum=0,
            maxiumum=9223372036854775807,
            description=api_message.GENESET_SIZE,
        ),
    ] = None,
    size_greater_than: Annotated[
        int | None,
        Query(
            format="int64",
            minimum=0,
            maxiumum=9223372036854775807,
            description=api_message.GENESET_SIZE,
        ),
    ] = None,
    created_after: Annotated[date | None, Query(description=api_message.CREATE_DATE)] = None,
    created_before: Annotated[date | None, Query(description=api_message.CREATE_DATE)] = None,
    updated_after: Annotated[date | None, Query(description=api_message.UPDATE_DATE)] = None,
    updated_before: Annotated[date | None, Query(description=api_message.UPDATE_DATE)] = None,
    limit: Annotated[
        int | None,
        Query(
            format="int64",
            minimum=0,
            maxiumum=1000,
            description=api_message.LIMIT,
        ),
    ] = 10,
    offset: Annotated[
        int | None,
        Query(
            format="int64",
            minimum=0,
            maxiumum=9223372036854775807,
            description=api_message.OFFSET,
        ),
    ] = None,
) -> CollectionResponse:
    """Get all visible genesets."""
    response = geneset_service.get_visible_genesets(
        cursor=cursor,
        user=user,
        gs_id=gs_id,
        curation_tier=curation_tier,
        species=species,
        name=name,
        abbreviation=abbreviation,
        publication_id=publication_id,
        pubmed_id=pubmed_id,
        gene_id_type=gene_id_type,
        search_text=search_text,
        with_publication_info=with_publication_info,
        ontology_term=ontology_term,
        only_my_genesets=only_my_genesets,
        score_type=score_type,
        lte_count=size_less_than,
        gte_count=size_greater_than,
        created_after=created_after,
        created_before=created_before,
        updated_after=updated_after,
        updated_before=updated_before,
        limit=limit,
        offset=offset,
    )

    raise_http_error(response)

    return CollectionResponse(**response)


@router.get("/search")
def search(
    request: Request,
    geneset_search: Annotated[GenesetSearch, Query()],
    user: UserInternal = Security(deps.optional_full_user),
    cursor: deps.Cursor | None = Depends(deps.cursor),
) -> CollectionResponse:
    """Search genesets.

    ``paging.total_items`` is how many gene sets match across every page, so a paginator can
    say "25 of 1,696".
    """
    search_args = geneset_search.model_dump(exclude_none=True)
    is_readable_by = 0 if user is None else user.id
    results = db_search.genesets(cursor, is_readable_by=is_readable_by, **search_args)
    # A short first page is every match, so it needs no second query to count them.
    offset, limit = geneset_search.offset or 0, geneset_search.limit
    if offset == 0 and limit is not None and len(results) < limit:
        total = len(results)
    else:
        total = db_search.count_genesets(cursor, is_readable_by=is_readable_by, **search_args)
    return CollectionResponse(
        results,
        url=request.url,
        total=total,
        **search_args,
    )


@router.get("/{geneset_id}")
def get_geneset(
    geneset_id: Annotated[int, Path(format="int64", minimum=0, maxiumum=9223372036854775807)],
    user: deps.OptionalFullUserDep,
    cursor: deps.Cursor | None = Depends(deps.cursor),
    gene_id_type: GeneIdentifier | None = None,
    in_threshold: bool | None = None,
) -> Response:
    """Get a geneset by ID. Optional filter results by gene identifier type."""
    if gene_id_type:
        response = geneset_service.get_geneset_w_gene_id_type(
            cursor, geneset_id, user, gene_id_type
        )
    else:
        response = geneset_service.get_geneset(
            cursor=cursor, geneset_id=geneset_id, user=user, in_threshold=in_threshold
        )

    raise_http_error(response)

    return Response(response)


@router.get("/{geneset_id}/values")
def get_geneset_values(
    geneset_id: Annotated[int, Path(format="int64", minimum=0, maxiumum=9223372036854775807)],
    user: deps.OptionalFullUserDep,
    cursor: deps.Cursor | None = Depends(deps.cursor),
    gene_id_type: GeneIdentifier | None = None,
    in_threshold: bool | None = None,
) -> CollectionResponse[GeneValue]:
    """Get geneset gene values by geneset ID.

    One row per gene. With ``gene_id_type``, each gene is shown by one identifier of that
    type, chosen by a fixed rule so repeated calls agree (G3-836): the identifier the
    uploader used, if it is of that type; otherwise the gene's preferred identifier of that
    type; otherwise the lowest one. Gene symbols always show the official symbol, not an
    alias from the upload. Across species (a mouse gene set in human IDs), each gene
    is shown by one homolog: its preferred identifier, otherwise the lowest.
    """
    response = geneset_service.get_geneset_gene_values(
        cursor=cursor,
        geneset_id=geneset_id,
        user=user,
        gene_id_type=gene_id_type,
        in_threshold=in_threshold,
    )

    raise_http_error(response)

    if response.get("data") is None:
        raise HTTPException(status_code=404, detail=api_message.INACCESSIBLE_OR_FORBIDDEN)

    return CollectionResponse(**response)


@router.get("/{geneset_id}/file", response_class=FileResponse)
def get_export_geneset_by_id_type(
    geneset_id: Annotated[int, Path(format="int64", minimum=0, maxiumum=9223372036854775807)],
    user: deps.OptionalFullUserDep,
    cursor: deps.Cursor | None = Depends(deps.cursor),
    temp_dir: TemporaryDirectory = Depends(deps.get_temp_dir),
    gene_id_type: GeneIdentifier | None = None,
) -> StreamingResponse:
    """Export geneset into JSON file. Search by ID and optional gene identifier type."""
    current_datetime = datetime.now()
    timestr = current_datetime.strftime("%Y%m%d-%H%M%S")

    # Validate gene identifier type
    if gene_id_type:
        response = geneset_service.get_geneset_w_gene_id_type(
            cursor, geneset_id, user, gene_id_type
        )
    else:
        response = geneset_service.get_geneset(cursor, geneset_id, user)

    if "error" in response:
        raise_http_error(response)

    id_type = response.get("gene_identifier_type")
    if id_type:
        geneset_filename = f"geneset_{geneset_id}_{id_type}_{timestr}.json"
    else:
        geneset_filename = f"geneset_{geneset_id}_{timestr}.json"

    # Write the data to temp file
    from io import StringIO

    buffer = StringIO()

    json.dump(response, buffer, default=str)

    buffer.seek(0)

    # Return as a download
    return StreamingResponse(
        buffer,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename={geneset_filename}"},
    )


@router.get("/{geneset_id}/metadata")
def get_geneset_metadata(
    geneset_id: Annotated[int, Path(format="int64", minimum=0, maxiumum=9223372036854775807)],
    user: deps.OptionalFullUserDep,
    cursor: deps.Cursor | None = Depends(deps.cursor),
    include_pub_info: bool | None = False,
) -> Response:
    """Get a geneset metadata by geneset id."""
    response = geneset_service.get_geneset_metadata(cursor, geneset_id, user, include_pub_info)

    raise_http_error(response)

    return Response(**response)


@router.get("/{geneset_id}/publication")
def get_publication_for_geneset(
    geneset_id: Annotated[int, Path(format="int64", minimum=0, maxiumum=9223372036854775807)],
    user: deps.OptionalFullUserDep,
    cursor: deps.Cursor | None = Depends(deps.cursor),
) -> Response[Publication]:
    """Get the publication associated with the geneset."""
    geneset_resp = geneset_service.get_geneset_metadata(cursor, geneset_id, user, True)

    if "error" in geneset_resp:
        raise_http_error(geneset_resp)

    geneset = geneset_resp.get("object")

    if geneset is None:
        raise HTTPException(status_code=404, detail=api_message.RECORD_NOT_FOUND_ERROR)

    pub_id = geneset.get("publication_id")
    if pub_id is None:
        raise HTTPException(status_code=404, detail=api_message.RECORD_NOT_FOUND_ERROR)

    pub_resp = publication_service.get_publication(cursor, pub_id)

    if pub_resp is None:
        raise HTTPException(status_code=404, detail=api_message.RECORD_NOT_FOUND_ERROR)

    return Response[Publication](pub_resp)


# Retired: a gene set is its full list of genes and scores, and whoever runs an analysis
# chooses the threshold for that run (curation decision, 2026-10-16; see
# docs/tools/TOOL_GENE_SCORE_THRESHOLD.md). This rewrote `gsv_in_threshold` for every user and
# tool, and overwrote binary gene sets' flags with `value < threshold`. Legacy, which still
# serves prod, keeps its own /setthreshold. Restoring this needs `GenesetScoreType` imported from
# geneweaver.core.schema.score again.
# @router.put("/{geneset_id}/threshold", status_code=204)
# def put_geneset_threshold(
#     geneset_id: Annotated[int, Path(format="int64", minimum=0, maxiumum=9223372036854775807)],
#     gene_score_type: GenesetScoreType,
#     user: UserInternal = Security(deps.full_user),
#     cursor: deps.Cursor | None = Depends(deps.cursor),
# ) -> None:
#     """Set geneset threshold for geneset owner."""
#     response = geneset_service.update_geneset_threshold(cursor, geneset_id, gene_score_type, user)
#
#     raise_http_error(response)


@router.get("/{geneset_id}/ontologies")
def get_geneset_ontology_terms(
    geneset_id: Annotated[int, Path(format="int64", minimum=0, maxiumum=9223372036854775807)],
    user: deps.OptionalFullUserDep,
    cursor: deps.Cursor | None = Depends(deps.cursor),
    limit: Annotated[
        int | None,
        Query(
            format="int64",
            minimum=0,
            maxiumum=1000,
            description=api_message.LIMIT,
        ),
    ] = 10,
    offset: Annotated[
        int | None,
        Query(
            format="int64",
            minimum=0,
            maxiumum=9223372036854775807,
            description=api_message.OFFSET,
        ),
    ] = None,
) -> CollectionResponse:
    """Get geneset ontology terms."""
    terms_resp = geneset_service.get_geneset_ontology_terms(
        cursor, geneset_id, user, limit, offset
    )

    raise_http_error(terms_resp)

    return CollectionResponse(**terms_resp)


@router.put("/{geneset_id}/ontologies", status_code=204)
def put_geneset_ontology_term(
    geneset_id: Annotated[
        int,
        Path(
            description=api_message.GENESET_ID,
            format="int64",
            minimum=0,
            maxiumum=9223372036854775807,
        ),
    ],
    ontology_id: Annotated[str, Query(description=api_message.ONTOLOGY_ID)],
    user: UserInternal = Security(deps.full_user),
    cursor: deps.Cursor | None = Depends(deps.cursor),
) -> None:
    """Set geneset threshold for geneset owner."""
    response = geneset_service.add_geneset_ontology_term(
        cursor=cursor,
        geneset_id=geneset_id,
        term_ref_id=ontology_id,
        user=user,
    )

    raise_http_error(response)


@router.delete("/{geneset_id}/ontologies/{ontology_id}", status_code=204)
def delete_geneset_ontology_term(
    geneset_id: Annotated[
        int,
        Path(
            description=api_message.GENESET_ID,
            format="int64",
            minimum=0,
            maxiumum=9223372036854775807,
        ),
    ],
    ontology_id: Annotated[str, Path(description=api_message.ONTOLOGY_ID)],
    user: UserInternal = Security(deps.full_user),
    cursor: deps.Cursor | None = Depends(deps.cursor),
) -> None:
    """Set geneset threshold for geneset owner."""
    response = geneset_service.delete_geneset_ontology_term(
        cursor=cursor,
        geneset_id=geneset_id,
        term_ref_id=ontology_id,
        user=user,
    )

    raise_http_error(response)


SharedGenesetId = Annotated[int, Path(ge=1, description=api_message.GENESET_ID)]


@router.get("/{geneset_id}/groups")
def get_geneset_sharing(
    geneset_id: SharedGenesetId,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Whom a gene set is shared with (G3-796): `public`, and the `groups`.

    Its owner (or a GeneWeaver admin) sees every group; anyone else who can read it sees the
    groups of theirs it is shared through. `can_share` says whether you may change it.
    403 if you cannot read it.
    """
    return Response(
        object=refuse_on_access_error(
            lambda: sharing_service.get_sharing(cursor, user, geneset_id)
        )
    )


@router.post("/{geneset_id}/groups")
def share_geneset(
    geneset_id: SharedGenesetId,
    body: GroupIds,
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Share a private gene set with groups of yours too; its owner or a GeneWeaver admin.

    Members of those groups can then read it on every gene-set and tool endpoint. 409 for a
    public gene set, which everyone can read already.
    """
    return Response(
        object=refuse_on_access_error(
            lambda: sharing_service.share(cursor, user, geneset_id, body.group_ids)
        )
    )


@router.delete("/{geneset_id}/groups/{group_id}")
def unshare_geneset(
    geneset_id: SharedGenesetId,
    group_id: Annotated[int, Path(ge=1, description="A group id (`grp_id`).")],
    cursor: deps.CursorDep,
    user: UserInternal | None = Security(deps.optional_full_user),
) -> Response:
    """Stop sharing a gene set with a group; its owner or a GeneWeaver admin."""
    return Response(
        object=refuse_on_access_error(
            lambda: sharing_service.unshare(cursor, user, geneset_id, group_id)
        )
    )
