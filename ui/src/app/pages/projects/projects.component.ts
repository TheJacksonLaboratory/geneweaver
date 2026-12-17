import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { CardModule } from 'primeng/card';
import { InputTextModule } from 'primeng/inputtext';
import { MessageModule } from 'primeng/message';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';
import { Subscription } from 'rxjs';

import { EmptyStateComponent } from '../../components/empty-state/empty-state.component';
import { NotifyService } from '../../services/notify.service';
import { Project, ProjectsService } from '../../services/projects.service';
import { SessionService } from '../../services/session.service';
import { describeHttpError, HttpFailure } from '../../utils/http-error';
import { renderAfter } from '../../utils/render-after';
import { genesetCount } from '../basket/basket.component';

/** Starred first, then by name: the order the API lists them in, kept after a change here. */
export function projectOrder(a: Project, b: Project): number {
  if (a.starred !== b.starred) {
    return a.starred ? -1 : 1;
  }
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id - b.id;
}

/**
 * The user's projects and those shared with them (G3-797): legacy's Projects page, on the
 * same rows (G3-796). A project opens on its own page, where it is renamed, shared, deleted
 * and its gene sets managed; here it is created and starred.
 */
@Component({
  selector: 'app-projects',
  imports: [
    ButtonModule,
    CardModule,
    EmptyStateComponent,
    FormsModule,
    InputTextModule,
    MessageModule,
    RouterLink,
    TableModule,
    TagModule,
    TooltipModule,
  ],
  templateUrl: './projects.component.html',
})
export class ProjectsComponent implements OnInit, OnDestroy {
  readonly session = inject(SessionService);
  private readonly projects = inject(ProjectsService);
  private readonly notify = inject(NotifyService);
  private readonly changes = inject(ChangeDetectorRef);

  readonly genesetCount = genesetCount;

  own: Project[] = [];
  shared: Project[] = [];
  loading = false;
  loaded = false;
  errorMessage?: string;

  newProjectName = '';
  creating = false;
  /** Projects whose star is being saved, so a second click waits for the first. */
  readonly starring = new Set<number>();

  private sessionChanges?: Subscription;

  ngOnInit(): void {
    this.sessionChanges = this.session.state$.pipe(renderAfter(this.changes)).subscribe((state) => {
      if (state?.authenticated && !this.loaded && !this.loading) {
        this.load();
      }
    });
  }

  ngOnDestroy(): void {
    this.sessionChanges?.unsubscribe();
  }

  load(): void {
    this.loading = true;
    this.errorMessage = undefined;
    this.projects
      .list()
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: ({ own, shared }) => {
          this.own = own;
          this.shared = shared;
          this.loading = false;
          this.loaded = true;
        },
        error: (error: HttpFailure) => {
          this.loading = false;
          this.errorMessage = describeHttpError(error, 'list your projects');
        },
      });
  }

  get canCreate(): boolean {
    return !this.creating && !!this.newProjectName.trim();
  }

  /** A new, empty, private project; gene sets go in from the basket, search or a gene set. */
  create(): void {
    if (!this.canCreate) {
      return;
    }
    this.creating = true;
    this.projects
      .create(this.newProjectName.trim(), [])
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (project) => {
          this.creating = false;
          this.newProjectName = '';
          this.own = [...this.own, project].sort(projectOrder);
          this.notify.success(`Created project "${project.name}"`);
        },
        error: (error: HttpFailure) => {
          this.creating = false;
          this.notify.error('The project was not created', error, 'create the project');
        },
      });
  }

  /** Star or unstar one of the user's projects; starred ones are listed first. */
  toggleStar(project: Project): void {
    if (this.starring.has(project.id)) {
      return;
    }
    this.starring.add(project.id);
    this.projects
      .update(project.id, { starred: !project.starred })
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (updated) => {
          this.starring.delete(project.id);
          this.own = this.own.map((candidate) => (candidate.id === updated.id ? updated : candidate)).sort(projectOrder);
        },
        error: (error: HttpFailure) => {
          this.starring.delete(project.id);
          this.notify.error(`"${project.name}" was not ${project.starred ? 'unstarred' : 'starred'}`, error, 'star the project');
        },
      });
  }
}
