import { HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { ApiBaseService, ApiBaseServiceFactory } from 'jax-apiutils';
import { forkJoin, map, Observable } from 'rxjs';

import { environment } from '../../environments/environment';
import { BasketGeneSet } from './basket.service';

/** A project as `GET /projects` gives it (G3-796). */
export interface Project {
  id: number;
  name: string;
  notes: string;
  created?: string | null;
  starred: boolean;
  owner_id: number;
  owner_name: string;
  is_owner: boolean;
  public: boolean;
  geneset_count: number;
  groups: { id: number; name: string }[];
}

/** `GET /projects/{id}/genesets`: those the caller can read, and how many others there are. */
export interface ProjectGenesets {
  project_id: number;
  genesets: BasketGeneSet[];
  withheld: number;
}

export interface AddedGenesets {
  project_id: number;
  added: number[];
  already_in_project: number[];
}

export interface RemovedGenesets {
  project_id: number;
  removed: number[];
}

/** The fields `PATCH /projects/{id}` changes; those left out keep their value. */
export type ProjectChanges = Partial<Pick<Project, 'name' | 'notes' | 'starred'>>;

/**
 * The signed-in user's projects (G3-796): legacy's saved collections of gene sets, the same
 * rows the legacy UI shows. Every call needs a signed-in user.
 */
@Injectable({ providedIn: 'root' })
export class ProjectsService {
  private readonly api: ApiBaseService = inject(ApiBaseServiceFactory).create(environment.urls.geneWeaverApi);

  /** The caller's own projects, then those shared with them. */
  list(): Observable<{ own: Project[]; shared: Project[] }> {
    return forkJoin({
      own: this.api.get<Project[]>('/projects').pipe(map((response) => response.object ?? [])),
      shared: this.api
        .get<Project[]>('/projects', new HttpParams().set('shared', true))
        .pipe(map((response) => response.object ?? [])),
    });
  }

  /** The caller's own projects only: those they may add gene sets to. */
  listOwn(): Observable<Project[]> {
    return this.api.get<Project[]>('/projects').pipe(map((response) => response.object ?? []));
  }

  get(projectId: number): Observable<Project> {
    return this.api.get<Project>(`/projects/${projectId}`).pipe(map((response) => response.object as Project));
  }

  /** Rename, re-note or (un)star a project: its owner or a GeneWeaver admin. */
  update(projectId: number, changes: ProjectChanges): Observable<Project> {
    return this.api
      .patch<Project>(`/projects/${projectId}`, changes)
      .pipe(map((response) => response.object as Project));
  }

  /** Delete a project; its gene sets are kept. */
  delete(projectId: number): Observable<void> {
    return this.api.delete<unknown>(`/projects/${projectId}`).pipe(map(() => undefined));
  }

  genesets(projectId: number): Observable<ProjectGenesets> {
    return this.api
      .get<ProjectGenesets>(`/projects/${projectId}/genesets`)
      .pipe(map((response) => response.object as ProjectGenesets));
  }

  create(name: string, genesetIds: number[], notes = ''): Observable<Project> {
    return this.api
      .post<Project>('/projects', { name, notes, geneset_ids: genesetIds })
      .pipe(map((response) => response.object as Project));
  }

  addGenesets(projectId: number, genesetIds: number[]): Observable<AddedGenesets> {
    return this.api
      .post<AddedGenesets>(`/projects/${projectId}/genesets`, { geneset_ids: genesetIds })
      .pipe(map((response) => response.object as AddedGenesets));
  }

  /** Take gene sets out of a project, not delete them. */
  removeGenesets(projectId: number, genesetIds: number[]): Observable<RemovedGenesets> {
    const query = genesetIds.map((id) => `geneset_ids=${encodeURIComponent(id)}`).join('&');
    return this.api
      .delete<RemovedGenesets>(`/projects/${projectId}/genesets?${query}`)
      .pipe(map((response) => response.object as RemovedGenesets));
  }

  /** Share the project with exactly these groups of the owner's; `[]` makes it private. */
  share(projectId: number, groupIds: number[]): Observable<Project> {
    return this.api
      .put<Project>(`/projects/${projectId}/groups`, { group_ids: groupIds })
      .pipe(map((response) => response.object as Project));
  }
}
