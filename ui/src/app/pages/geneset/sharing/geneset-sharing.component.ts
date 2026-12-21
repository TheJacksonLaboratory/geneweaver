import { ChangeDetectorRef, Component, OnChanges, OnDestroy, OnInit, inject, input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { ChipModule } from 'primeng/chip';
import { MultiSelectModule } from 'primeng/multiselect';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import { Subscription } from 'rxjs';

import { GenesetSharing, Group, GroupsService } from '../../../services/groups.service';
import { NotifyService } from '../../../services/notify.service';
import { Project, ProjectsService } from '../../../services/projects.service';
import { SessionService } from '../../../services/session.service';
import { describeHttpError, HttpFailure } from '../../../utils/http-error';
import { renderAfter } from '../../../utils/render-after';

/**
 * A gene set's projects and sharing, on its page (G3-797): add it to one of the user's
 * projects, see whom it is shared with, and -- for its owner -- share it with their groups or
 * stop sharing it.
 *
 * Shown to a signed-in user only: both are the user's own records.
 */
@Component({
  selector: 'app-geneset-sharing',
  imports: [ButtonModule, ChipModule, FormsModule, MultiSelectModule, RouterLink, SelectModule, TagModule],
  templateUrl: './geneset-sharing.component.html',
})
export class GenesetSharingComponent implements OnInit, OnChanges, OnDestroy {
  readonly session = inject(SessionService);
  private readonly projects = inject(ProjectsService);
  private readonly groups = inject(GroupsService);
  private readonly notify = inject(NotifyService);
  private readonly changes = inject(ChangeDetectorRef);

  readonly genesetId = input.required<number>();
  /** The gene set's name, for messages. */
  readonly genesetName = input<string>();

  ownProjects: Project[] = [];
  targetProjectId?: number;
  adding = false;

  sharing?: GenesetSharing;
  sharingError?: string;
  myGroups: Group[] = [];
  shareGroupIds: number[] = [];
  sharingBusy = false;

  private loadedFor?: number;
  private sessionChanges?: Subscription;

  ngOnInit(): void {
    this.sessionChanges = this.session.state$.pipe(renderAfter(this.changes)).subscribe(() => this.loadIfReady());
  }

  ngOnChanges(): void {
    this.loadIfReady();
  }

  ngOnDestroy(): void {
    this.sessionChanges?.unsubscribe();
  }

  private loadIfReady(): void {
    const genesetId = this.genesetId();
    if (!this.session.authenticated || this.loadedFor === genesetId) {
      return;
    }
    this.loadedFor = genesetId;
    this.sharing = undefined;
    this.sharingError = undefined;
    this.targetProjectId = undefined;
    this.shareGroupIds = [];
    if (!this.ownProjects.length) {
      this.projects.listOwn().pipe(renderAfter(this.changes)).subscribe({
        next: (projects) => (this.ownProjects = projects),
        error: () => (this.ownProjects = []),
      });
    }
    this.groups
      .genesetSharing(genesetId)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (sharing) => {
          if (genesetId !== this.genesetId()) {
            return;
          }
          this.sharing = sharing;
          if (sharing.can_share && !sharing.public && !this.myGroups.length) {
            this.groups.list().pipe(renderAfter(this.changes)).subscribe({
              next: (groups) => (this.myGroups = groups),
              error: () => (this.myGroups = []),
            });
          }
        },
        error: (error: HttpFailure) => {
          if (genesetId === this.genesetId()) {
            this.sharingError = describeHttpError(error, 'see whom this gene set is shared with');
          }
        },
      });
  }

  /** The user's groups it is not shared with yet. */
  get groupsToShareWith(): Group[] {
    const shared = new Set((this.sharing?.groups ?? []).map((group) => group.id));
    return this.myGroups.filter((group) => !shared.has(group.id));
  }

  private get label(): string {
    return `GS${this.genesetId()}`;
  }

  addToProject(): void {
    const project = this.ownProjects.find((candidate) => candidate.id === this.targetProjectId);
    if (!project || this.adding) {
      return;
    }
    this.adding = true;
    this.projects
      .addGenesets(project.id, [this.genesetId()])
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (result) => {
          this.adding = false;
          if (result.added.length) {
            project.geneset_count += 1;
            this.notify.success(`Added ${this.label} to "${project.name}"`);
          } else {
            this.notify.info(`${this.label} is in "${project.name}" already`);
          }
        },
        error: (error: HttpFailure) => {
          this.adding = false;
          this.notify.error(`${this.label} was not added`, error, 'add it to the project');
        },
      });
  }

  share(): void {
    if (!this.shareGroupIds.length || this.sharingBusy) {
      return;
    }
    this.sharingBusy = true;
    this.groups
      .shareGeneset(this.genesetId(), this.shareGroupIds)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (sharing) => {
          this.sharingBusy = false;
          this.sharing = sharing;
          this.shareGroupIds = [];
          this.notify.success(`Shared ${this.label}`, `With ${sharing.groups.map((group) => group.name).join(', ')}.`);
        },
        error: (error: HttpFailure) => {
          this.sharingBusy = false;
          this.notify.error(`${this.label} was not shared`, error, 'share the gene set');
        },
      });
  }

  unshare(group: { id: number; name: string }): void {
    if (this.sharingBusy) {
      return;
    }
    this.sharingBusy = true;
    this.groups
      .unshareGeneset(this.genesetId(), group.id)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (sharing) => {
          this.sharingBusy = false;
          this.sharing = sharing;
          this.notify.success(`${this.label} is no longer shared with ${group.name}`);
        },
        error: (error: HttpFailure) => {
          this.sharingBusy = false;
          this.notify.error('Sharing was not changed', error, 'stop sharing the gene set');
        },
      });
  }
}
