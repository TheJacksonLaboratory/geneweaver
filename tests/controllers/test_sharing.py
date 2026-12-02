"""Projects, groups and gene-set sharing endpoints (G3-796): routing, status codes, bodies."""

from unittest.mock import Mock

import pytest

from geneweaver.api.services import access

SIGNED_IN = Mock(id=10)


@pytest.fixture
def signed_in(app):
    """Act as a signed-in user."""
    from geneweaver.api.dependencies import optional_full_user

    app.dependency_overrides[optional_full_user] = lambda: SIGNED_IN
    yield
    app.dependency_overrides.pop(optional_full_user, None)


@pytest.fixture
def signed_out(app):
    """Act as an anonymous caller."""
    from geneweaver.api.dependencies import optional_full_user

    app.dependency_overrides[optional_full_user] = lambda: None
    yield
    app.dependency_overrides.pop(optional_full_user, None)


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("get", "/api/projects"),
        ("get", "/api/projects/5"),
        ("get", "/api/projects/5/genesets"),
        ("get", "/api/groups"),
        ("get", "/api/groups/public"),
        ("get", "/api/groups/7"),
        ("get", "/api/genesets/500/groups"),
    ],
)
def test_signed_out_callers_are_asked_to_sign_in(client, signed_out, method, path):
    """Signed out callers are asked to sign in."""
    response = getattr(client, method)(path)
    assert response.status_code == 401
    assert "Sign in" in response.json()["detail"]


def test_creating_a_project_answers_201_with_the_project(client, signed_in, monkeypatch):
    """Creating a project answers 201 with the project."""
    calls = {}

    def create(cursor, user, **fields):
        """Record the fields the endpoint passes."""
        calls.update(fields, user=user)
        return {"id": 5, "name": fields["name"]}

    monkeypatch.setattr("geneweaver.api.services.projects.create_project", create)
    response = client.post("/api/projects", json={"name": " Basket ", "geneset_ids": [3, 3, 4]})
    assert response.status_code == 201
    assert response.json()["object"] == {"id": 5, "name": "Basket"}
    assert calls == {
        "name": "Basket",
        "notes": "",
        "starred": False,
        "geneset_ids": [3, 4],
        "user": SIGNED_IN,
    }


@pytest.mark.parametrize(
    "body",
    [
        {"name": ""},
        {"name": "   "},
        {"name": "x", "geneset_ids": [0]},
        {"name": "x", "owner_id": 1},
    ],
)
def test_bad_project_bodies_are_refused_before_the_service(client, signed_in, body):
    """Bad project bodies are refused before the service."""
    assert client.post("/api/projects", json=body).status_code == 422


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (access.Forbidden("no"), 403),
        (access.NotFound("none"), 404),
        (access.Conflict("again"), 409),
    ],
)
def test_access_errors_answer_with_their_status(client, signed_in, monkeypatch, error, code):
    """Access errors answer with their status."""

    def refuse(*args, **kwargs):
        """Raise the error under test."""
        raise error

    monkeypatch.setattr("geneweaver.api.services.projects.add_genesets", refuse)
    response = client.post("/api/projects/5/genesets", json={"geneset_ids": [1]})
    assert response.status_code == code
    assert response.json()["detail"] == str(error)


def test_project_updates_pass_only_the_fields_sent(client, signed_in, monkeypatch):
    """Project updates pass only the fields sent."""
    seen = {}
    monkeypatch.setattr(
        "geneweaver.api.services.projects.update_project",
        lambda cursor, user, project_id, **fields: seen.update(fields, id=project_id) or {},
    )
    assert client.patch("/api/projects/5", json={"starred": True}).status_code == 200
    assert seen == {"starred": True, "id": 5}


def test_removing_gene_sets_from_a_project_takes_them_as_query_ids(client, signed_in, monkeypatch):
    """Removing gene sets from a project takes them as query ids."""
    seen = {}
    monkeypatch.setattr(
        "geneweaver.api.services.projects.remove_genesets",
        lambda cursor, user, project_id, ids: seen.update(ids=ids) or {"removed": ids},
    )
    response = client.delete("/api/projects/5/genesets?geneset_ids=1&geneset_ids=2")
    assert response.status_code == 200
    assert seen == {"ids": [1, 2]}


def test_sharing_a_project_replaces_its_groups(client, signed_in, monkeypatch):
    """Sharing a project replaces its groups."""
    seen = {}
    monkeypatch.setattr(
        "geneweaver.api.services.projects.share_project",
        lambda cursor, user, project_id, group_ids: seen.update(groups=group_ids) or {},
    )
    assert client.put("/api/projects/5/groups", json={"group_ids": [7, 7, 8]}).status_code == 200
    assert seen == {"groups": [7, 8]}


def test_group_members_are_added_by_lower_cased_email(client, signed_in, monkeypatch):
    """Group members are added by lower cased email."""
    seen = {}
    monkeypatch.setattr(
        "geneweaver.api.services.groups.add_member",
        lambda cursor, user, group_id, email, admin: seen.update(email=email, admin=admin) or {},
    )
    response = client.post("/api/groups/7/members", json={"email": " Ann@Lab.org "})
    assert response.status_code == 201
    assert seen == {"email": "ann@lab.org", "admin": False}


def test_public_groups_are_not_taken_for_a_group_id(client, signed_in, monkeypatch):
    """Public groups are not taken for a group id."""
    monkeypatch.setattr(
        "geneweaver.api.services.groups.list_public_groups", lambda cursor, user: [{"id": 1}]
    )
    response = client.get("/api/groups/public")
    assert response.status_code == 200
    assert response.json()["object"] == [{"id": 1}]


def test_a_gene_set_is_shared_with_groups(client, signed_in, monkeypatch):
    """A gene set is shared with groups."""
    seen = {}
    monkeypatch.setattr(
        "geneweaver.api.services.geneset_sharing.share",
        lambda cursor, user, geneset_id, group_ids: (
            seen.update(gs=geneset_id, groups=group_ids) or {}
        ),
    )
    assert client.post("/api/genesets/500/groups", json={"group_ids": [7]}).status_code == 200
    assert seen == {"gs": 500, "groups": [7]}
