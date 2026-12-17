import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { CardModule } from 'primeng/card';
import { InputTextModule } from 'primeng/inputtext';
import { MessageModule } from 'primeng/message';
import { MultiSelectModule } from 'primeng/multiselect';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { TextareaModule } from 'primeng/textarea';
import { Subscription } from 'rxjs';

import { BasketToggleComponent } from '../../components/basket-toggle/basket-toggle.component';
import { EmptyStateComponent } from '../../components/empty-state/empty-state.component';
import { TierTagComponent } from '../../components/tiertag/tiertag.component';
import { speciesName } from '../../search/search-filters';
import { BasketGeneSet, BasketService } from '../../services/basket.service';
import { Group, GroupsService } from '../../services/groups.service';
import { NotifyService } from '../../services/notify.service';
import { Project, ProjectsService } from '../../services/projects.service';
import { SessionService } from '../../services/session.service';
import { describeHttpError, HttpFailure } from '../../utils/http-error';
import { renderAfter } from '../../utils/render-after';
import { genesetCount } from '../basket/basket.component';

/** A group the project may be shared with, as the share picker lists it. */
interface ShareOption {
  id: number;
  name: string;
}

/**
 * The groups the owner may share the project with: their own groups, and any group it is
 * shared with already (the API lets that stay after the owner has left it).
 */
export function shareOptions(mine: Pick<Group, 'id' | 'name'>[], current: ShareOption[]): ShareOption[] {
  const options = new Map<number, ShareOption>();
  for (const group of [...mine, ...current]) {
    if (!options.has(group.id)) {
      options.set(group.id, { id: group.id, name: group.name ?? `Group ${group.id}` });
    }
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

/**
 * One project (G3-797): its gene sets, and -- for its owner -- renaming, notes, starring,
 * sharing with groups, taking gene sets out, adding the basket, and deleting it.
 *
 * Someone it is shared with sees the gene sets they can read, and how many others there
 * are; they can analyze it or copy it to their basket, not change it.
 */
@Component({
  selector: 'app-project',
  imports: [
    BasketToggleComponent,
    ButtonModule,
    CardModule,
    DatePipe,
    EmptyStateComponent,
    FormsModule,
    InputTextModule,
    MessageModule,
    MultiSelectModule,
    RouterLink,
    TableModule,
    TagModule,
    TextareaModule,
    TierTagComponent,
  ],
  templateUrl: './project.component.html',
})
export class ProjectComponent implements OnInit, OnDestroy {
  readonly session = inject(SessionService);
  readonly basket = inject(BasketService);
  private readonly projects = inject(ProjectsService);
  private readonly groups = inject(GroupsService);
  private readonly notify = inject(NotifyService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly changes = inject(ChangeDetectorRef);

  readonly genesetCount = genesetCount;
  readonly speciesName = speciesName;

  projectId?: number;
  project?: Project;
  genesets: BasketGeneSet[] = [];
  withheld = 0;
  loading = false;
  errorMessage?: string;

  /** Gene sets ticked in the table, to take out of the project. */
  selected: BasketGeneSet[] = [];
  busy = false;

  editing = false;
  editName = '';
  editNotes = '';

  sharing = false;
  shareChoices: ShareOption[] = [];
  shareGroupIds: number[] = [];
  groupsLoading = false;

  confirmingDelete = false;

  private subscriptions: Subscription[] = [];

  ngOnInit(): void {
    this.subscriptions.push(
      this.route.paramMap.pipe(renderAfter(this.changes)).subscribe((params) => {
        const id = Number(params.get('id'));
        this.projectId = Number.isInteger(id) && id > 0 ? id : undefined;
        this.reset();
        if (this.projectId === undefined) {
          this.errorMessage = 'There is no such project.';
        } else if (this.session.authenticated) {
          this.load();
        }
      }),
      this.session.state$.pipe(renderAfter(this.changes)).subscribe((state) => {
        if (state?.authenticated && this.projectId !== undefined && !this.project && !this.loading && !this.errorMessage) {
          this.load();
        }
      }),
    );
  }

  ngOnDestroy(): void {
    this.subscriptions.forEach((subscription) => subscription.unsubscribe());
  }

  private reset(): void {
    this.project = undefined;
    this.genesets = [];
    this.withheld = 0;
    this.selected = [];
    this.errorMessage = undefined;
    this.editing = false;
    this.sharing = false;
    this.confirmingDelete = false;
  }

  get isOwner(): boolean {
    return !!this.project?.is_owner;
  }

  load(): void {
    const projectId = this.projectId;
    if (projectId === undefined) {
      return;
    }
    this.loading = true;
    this.errorMessage = undefined;
    this.projects
      .get(projectId)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (project) => {
          if (projectId !== this.projectId) {
            return;
          }
          this.project = project;
          this.loadGenesets();
        },
        error: (error: HttpFailure) => {
          if (projectId !== this.projectId) {
            return;
          }
          this.loading = false;
          this.errorMessage = describeHttpError(error, 'open this project');
        },
      });
  }

  private loadGenesets(): void {
    const projectId = this.projectId as number;
    this.projects
      .genesets(projectId)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (result) => {
          if (projectId !== this.projectId) {
            return;
          }
          this.genesets = result.genesets;
          this.withheld = result.withheld;
          this.selected = [];
          this.loading = false;
        },
        error: (error: HttpFailure) => {
          if (projectId !== this.projectId) {
            return;
          }
          this.loading = false;
          this.errorMessage = describeHttpError(error, 'list the gene sets in this project');
        },
      });
  }

  // --- the owner's changes ------------------------------------------------------------

  startEditing(): void {
    if (!this.project) {
      return;
    }
    this.editName = this.project.name;
    this.editNotes = this.project.notes ?? '';
    this.editing = true;
  }

  get canSaveEdit(): boolean {
    return !this.busy && !!this.editName.trim();
  }

  saveEdit(): void {
    const project = this.project;
    if (!project || !this.canSaveEdit) {
      return;
    }
    const changes: { name?: string; notes?: string } = {};
    if (this.editName.trim() !== project.name) {
      changes.name = this.editName.trim();
    }
    if (this.editNotes !== (project.notes ?? '')) {
      changes.notes = this.editNotes;
    }
    if (!Object.keys(changes).length) {
      this.editing = false;
      return;
    }
    this.busy = true;
    this.projects
      .update(project.id, changes)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (updated) => {
          this.busy = false;
          this.project = updated;
          this.editing = false;
          this.notify.success('Project saved');
        },
        error: (error: HttpFailure) => {
          this.busy = false;
          this.notify.error('The project was not saved', error, 'save the project');
        },
      });
  }

  toggleStar(): void {
    const project = this.project;
    if (!project || this.busy) {
      return;
    }
    this.busy = true;
    this.projects
      .update(project.id, { starred: !project.starred })
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (updated) => {
          this.busy = false;
          this.project = updated;
        },
        error: (error: HttpFailure) => {
          this.busy = false;
          this.notify.error(`The project was not ${project.starred ? 'unstarred' : 'starred'}`, error, 'star the project');
        },
      });
  }

  /** Open the share picker on the owner's groups, with those it is shared with ticked. */
  startSharing(): void {
    const project = this.project;
    if (!project) {
      return;
    }
    this.sharing = true;
    this.shareGroupIds = project.groups.map((group) => group.id);
    this.shareChoices = shareOptions([], project.groups);
    this.groupsLoading = true;
    this.groups
      .list()
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (mine) => {
          this.groupsLoading = false;
          this.shareChoices = shareOptions(mine, this.project?.groups ?? []);
        },
        error: (error: HttpFailure) => {
          this.groupsLoading = false;
          this.notify.error('Your groups could not be listed', error, 'list your groups');
        },
      });
  }

  saveSharing(): void {
    const project = this.project;
    if (!project || this.busy) {
      return;
    }
    this.busy = true;
    this.projects
      .share(project.id, this.shareGroupIds)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (updated) => {
          this.busy = false;
          this.project = updated;
          this.sharing = false;
          this.notify.success(
            updated.groups.length
              ? `Shared with ${updated.groups.map((group) => group.name).join(', ')}`
              : 'The project is private',
          );
        },
        error: (error: HttpFailure) => {
          this.busy = false;
          this.notify.error('Sharing was not changed', error, 'share the project');
        },
      });
  }

  /** Take the ticked gene sets out of the project; the gene sets themselves are kept. */
  removeSelected(): void {
    const project = this.project;
    const ids = this.selected.map((geneset) => geneset.id);
    if (!project || !ids.length || this.busy) {
      return;
    }
    this.busy = true;
    this.projects
      .removeGenesets(project.id, ids)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (result) => {
          this.busy = false;
          const gone = new Set(result.removed);
          this.genesets = this.genesets.filter((geneset) => !gone.has(geneset.id));
          this.selected = [];
          project.geneset_count = Math.max(project.geneset_count - result.removed.length, 0);
          this.notify.success(`Took ${genesetCount(result.removed.length)} out of "${project.name}"`);
        },
        error: (error: HttpFailure) => {
          this.busy = false;
          this.notify.error('Nothing was taken out', error, 'change the project');
        },
      });
  }

  /** Add the basket's gene sets to the project. */
  addBasket(): void {
    const project = this.project;
    if (!project || !this.basket.count() || this.busy) {
      return;
    }
    this.busy = true;
    this.projects
      .addGenesets(project.id, this.basket.ids())
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (result) => {
          this.busy = false;
          const already = result.already_in_project.length;
          this.notify.success(
            `Added ${genesetCount(result.added.length)} to "${project.name}"`,
            already ? `${genesetCount(already)} ${already === 1 ? 'was' : 'were'} in it already.` : undefined,
          );
          if (result.added.length) {
            this.projects.get(project.id).pipe(renderAfter(this.changes)).subscribe({
              next: (updated) => (this.project = updated),
              error: () => undefined,
            });
            this.loadGenesets();
          }
        },
        error: (error: HttpFailure) => {
          this.busy = false;
          this.notify.error(`Nothing was added to "${project.name}"`, error, 'add to the project');
        },
      });
  }

  /** Put every gene set listed here in the basket. */
  addAllToBasket(): void {
    const { added, refused } = this.basket.add(this.genesets);
    if (refused) {
      this.notify.error('The basket is full', `${genesetCount(refused)} did not fit.`);
    } else {
      this.notify.success(added ? `Added ${genesetCount(added)} to the basket` : 'They are all in the basket already');
    }
  }

  deleteProject(): void {
    const project = this.project;
    if (!project || this.busy) {
      return;
    }
    if (!this.confirmingDelete) {
      this.confirmingDelete = true;
      return;
    }
    this.busy = true;
    this.projects
      .delete(project.id)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: () => {
          this.busy = false;
          this.notify.success(`Deleted project "${project.name}"`, 'Its gene sets are kept.');
          this.router.navigate(['/projects']);
        },
        error: (error: HttpFailure) => {
          this.busy = false;
          this.confirmingDelete = false;
          this.notify.error('The project was not deleted', error, 'delete the project');
        },
      });
  }
}
