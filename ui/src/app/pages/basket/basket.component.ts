import { ChangeDetectorRef, Component, OnDestroy, OnInit, computed, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { CardModule } from 'primeng/card';
import { InputTextModule } from 'primeng/inputtext';
import { MessageModule } from 'primeng/message';
import { SelectModule } from 'primeng/select';
import { Subscription } from 'rxjs';

import { EmptyStateComponent } from '../../components/empty-state/empty-state.component';
import { GeneSetListComponent } from '../../components/genesetlist/genesetlist.component';
import { BasketService } from '../../services/basket.service';
import { NotifyService } from '../../services/notify.service';
import { Project, ProjectsService } from '../../services/projects.service';
import { SessionService } from '../../services/session.service';
import { describeHttpError, HttpFailure } from '../../utils/http-error';
import { renderAfter } from '../../utils/render-after';

/** "3 gene sets", "1 gene set". */
export function genesetCount(count: number): string {
  return `${count.toLocaleString()} gene set${count === 1 ? '' : 's'}`;
}

/**
 * The basket (G3-790): the gene sets picked while browsing, to analyse together or save as
 * a project (G3-796).
 *
 * Saving needs sign-in -- a project is the user's record in GeneWeaver, the same one legacy
 * shows -- while the basket itself does not.
 */
@Component({
  selector: 'app-basket',
  imports: [
    ButtonModule,
    CardModule,
    EmptyStateComponent,
    FormsModule,
    GeneSetListComponent,
    InputTextModule,
    MessageModule,
    RouterLink,
    SelectModule,
  ],
  templateUrl: './basket.component.html',
})
export class BasketComponent implements OnInit, OnDestroy {
  readonly basket = inject(BasketService);
  readonly session = inject(SessionService);
  private readonly projects = inject(ProjectsService);
  private readonly notify = inject(NotifyService);
  private readonly changes = inject(ChangeDetectorRef);

  readonly genesetCount = genesetCount;
  readonly countLabel = computed(() => genesetCount(this.basket.count()));

  confirmingClear = false;

  /** The user's own projects, to add the basket to; fetched once signed in. */
  ownProjects: Project[] = [];
  projectsLoading = false;
  projectsError?: string;
  targetProjectId?: number;
  newProjectName = '';
  saving = false;

  private sessionChanges?: Subscription;
  private projectsLoaded = false;

  ngOnInit(): void {
    this.sessionChanges = this.session.state$.pipe(renderAfter(this.changes)).subscribe((state) => {
      if (state?.authenticated && !this.projectsLoaded) {
        this.loadProjects();
      }
    });
  }

  ngOnDestroy(): void {
    this.sessionChanges?.unsubscribe();
  }

  loadProjects(): void {
    this.projectsLoaded = true;
    this.projectsLoading = true;
    this.projectsError = undefined;
    this.projects
      .listOwn()
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (projects) => {
          this.ownProjects = projects;
          this.projectsLoading = false;
        },
        error: (error: HttpFailure) => {
          this.projectsError = describeHttpError(error, 'list your projects');
          this.projectsLoading = false;
        },
      });
  }

  clear(): void {
    if (!this.confirmingClear) {
      this.confirmingClear = true;
      return;
    }
    this.basket.clear();
    this.confirmingClear = false;
  }

  get canSaveNew(): boolean {
    return !this.saving && !!this.newProjectName.trim() && this.basket.count() > 0;
  }

  get canAddToProject(): boolean {
    return !this.saving && this.targetProjectId !== undefined && this.basket.count() > 0;
  }

  /** Save the basket as a new project of the user's. */
  saveAsProject(): void {
    if (!this.canSaveNew) {
      return;
    }
    const name = this.newProjectName.trim();
    this.saving = true;
    this.projects
      .create(name, this.basket.ids())
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (project) => {
          this.saving = false;
          this.newProjectName = '';
          this.ownProjects = [project, ...this.ownProjects];
          this.notify.success(`Saved project "${project.name}"`, `${genesetCount(project.geneset_count)} in it.`);
        },
        error: (error: HttpFailure) => {
          this.saving = false;
          this.notify.error('The project was not saved', error, 'save the project');
        },
      });
  }

  /** Add the basket to one of the user's projects. */
  addToProject(): void {
    const project = this.ownProjects.find((candidate) => candidate.id === this.targetProjectId);
    if (!this.canAddToProject || !project) {
      return;
    }
    this.saving = true;
    this.projects
      .addGenesets(project.id, this.basket.ids())
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (result) => {
          this.saving = false;
          project.geneset_count += result.added.length;
          const already = result.already_in_project.length;
          this.notify.success(
            `Added ${genesetCount(result.added.length)} to "${project.name}"`,
            already ? `${genesetCount(already)} ${already === 1 ? 'was' : 'were'} in it already.` : undefined,
          );
        },
        error: (error: HttpFailure) => {
          this.saving = false;
          this.notify.error(`Nothing was added to "${project.name}"`, error, 'add to the project');
        },
      });
  }
}
