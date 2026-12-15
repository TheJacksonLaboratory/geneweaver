import { Injectable, inject } from '@angular/core';
import { ApiBaseService, ApiBaseServiceFactory } from 'jax-apiutils';
import { map, Observable } from 'rxjs';

import { environment } from '../../environments/environment';

/** A group as `GET /groups` gives it (G3-796); `role` is the caller's, `null` if not in it. */
export interface Group {
  id: number;
  name: string;
  private: boolean;
  created: string | null;
  role: 'admin' | 'member' | null;
  member_count: number | null;
}

export interface GroupMember {
  id: number;
  email: string;
  name: string;
  admin: boolean;
  /** The caller's own row: they leave the group there rather than remove someone. */
  is_you: boolean;
}

/** `GET /groups/{id}`: the group and its members, admins first. */
export interface GroupDetail extends Group {
  members: GroupMember[];
}

/** `GET /genesets/{id}/groups`: whom a gene set is shared with. */
export interface GenesetSharing {
  geneset_id: number;
  public: boolean;
  groups: { id: number; name: string }[];
  /** Whether the caller may change it: the gene set's owner or a GeneWeaver admin. */
  can_share: boolean;
}

/**
 * Groups and their members, and whom a gene set is shared with (G3-796, G3-797).
 *
 * The rows are legacy's, so a group made or changed here is the same group in the legacy
 * UI. Every call needs a signed-in user; the API decides who may do what.
 */
@Injectable({ providedIn: 'root' })
export class GroupsService {
  private readonly api: ApiBaseService = inject(ApiBaseServiceFactory).create(environment.urls.geneWeaverApi);

  /** The groups the caller belongs to, with their role in each. */
  list(): Observable<Group[]> {
    return this.api.get<Group[]>('/groups').pipe(map((response) => response.object ?? []));
  }

  /** Public groups the caller is not in, which they may join. */
  listPublic(): Observable<Group[]> {
    return this.api.get<Group[]>('/groups/public').pipe(map((response) => response.object ?? []));
  }

  get(groupId: number): Observable<GroupDetail> {
    return this.api.get<GroupDetail>(`/groups/${groupId}`).pipe(map((response) => response.object as GroupDetail));
  }

  /** A new group, with the caller as its admin. */
  create(name: string, isPrivate = true): Observable<GroupDetail> {
    return this.api
      .post<GroupDetail>('/groups', { name, private: isPrivate })
      .pipe(map((response) => response.object as GroupDetail));
  }

  update(groupId: number, changes: { name?: string; private?: boolean }): Observable<GroupDetail> {
    return this.api
      .patch<GroupDetail>(`/groups/${groupId}`, changes)
      .pipe(map((response) => response.object as GroupDetail));
  }

  /** Delete a group; projects shared with it stop being shared with it. */
  delete(groupId: number): Observable<void> {
    return this.api.delete<unknown>(`/groups/${groupId}`).pipe(map(() => undefined));
  }

  join(groupId: number): Observable<GroupDetail> {
    return this.api
      .post<GroupDetail>(`/groups/${groupId}/join`, {})
      .pipe(map((response) => response.object as GroupDetail));
  }

  /** Add a GeneWeaver user by the email they signed up with. */
  addMember(groupId: number, email: string, admin = false): Observable<GroupDetail> {
    return this.api
      .post<GroupDetail>(`/groups/${groupId}/members`, { email, admin })
      .pipe(map((response) => response.object as GroupDetail));
  }

  /** Make a member an admin, or an admin a member. */
  setAdmin(groupId: number, userId: number, admin: boolean): Observable<GroupDetail> {
    return this.api
      .patch<GroupDetail>(`/groups/${groupId}/members/${userId}`, { admin })
      .pipe(map((response) => response.object as GroupDetail));
  }

  /** Remove a member, or leave the group (the caller's own id). */
  removeMember(groupId: number, userId: number): Observable<void> {
    return this.api.delete<unknown>(`/groups/${groupId}/members/${userId}`).pipe(map(() => undefined));
  }

  genesetSharing(genesetId: number): Observable<GenesetSharing> {
    return this.api
      .get<GenesetSharing>(`/genesets/${genesetId}/groups`)
      .pipe(map((response) => response.object as GenesetSharing));
  }

  /** Share a private gene set with these groups too. */
  shareGeneset(genesetId: number, groupIds: number[]): Observable<GenesetSharing> {
    return this.api
      .post<GenesetSharing>(`/genesets/${genesetId}/groups`, { group_ids: groupIds })
      .pipe(map((response) => response.object as GenesetSharing));
  }

  unshareGeneset(genesetId: number, groupId: number): Observable<GenesetSharing> {
    return this.api
      .delete<GenesetSharing>(`/genesets/${genesetId}/groups/${groupId}`)
      .pipe(map((response) => response.object as GenesetSharing));
  }
}
