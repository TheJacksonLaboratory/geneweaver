import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { HttpParams } from '@angular/common/http';
import { Router, RouterLink } from '@angular/router';
import { ApiBaseService, ApiBaseServiceFactory } from 'jax-apiutils';
import { ButtonModule } from 'primeng/button';
import { CardModule } from 'primeng/card';
import { MessageModule } from 'primeng/message';
import { TableLazyLoadEvent, TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';

import { environment } from '../../../environments/environment';
import { SessionService } from '../../services/session.service';
import { RunActionsComponent } from '../../runs/run-actions.component';
import { ShareRunComponent } from '../../runs/share-run.component';
import {
  describeRunError,
  HttpFailure,
  SharedRunList,
  SharedRunSummary,
  toolLabel,
  ToolRunList,
  ToolRunSummary,
} from '../../runs/tool-runs';
import { describeHttpError } from '../../utils/http-error';
import { renderAfter } from '../../utils/render-after';

/** How many runs a page of the list shows. */
export const RUNS_PER_PAGE = 25;

/** The tag a run's status shows as. */
export function statusTag(run: ToolRunSummary): { value: string; severity: 'success' | 'info' | 'warn' | 'danger' | 'secondary' } {
  if (run.stalled) {
    return { value: 'Stalled', severity: 'warn' };
  }
  switch (run.status) {
    case 'completed':
      return { value: 'Completed', severity: 'success' };
    case 'running':
      return { value: 'Running', severity: 'info' };
    case 'failed':
      return { value: 'Failed', severity: 'danger' };
    default:
      return { value: run.status.replace(/_/g, ' '), severity: 'secondary' };
  }
}

/** How a shared analysis reached the user: by name, through which of their groups. */
export function sharedVia(run: SharedRunSummary): string {
  const ways = [...(run.shared_with_you ? ['you'] : []), ...run.via_groups];
  return ways.join(', ');
}

/**
 * The signed-in user's tool runs (G3-840): open, download, rerun, share and delete each; and
 * other users' analyses shared with them (G3-845), to open, download and rerun as their own.
 *
 * Runs live on AsyncTask; the API lists them as the user (`GET /tools/runs`), newest first,
 * and expires those past retention as it lists them. Shared analyses are the copies kept when
 * they were shared (`GET /tools/runs/shared`).
 */
@Component({
  selector: 'app-analyses',
  imports: [
    ButtonModule,
    CardModule,
    DatePipe,
    MessageModule,
    RouterLink,
    RunActionsComponent,
    ShareRunComponent,
    TableModule,
    TagModule,
    TooltipModule,
  ],
  templateUrl: './analyses.component.html',
})
export class AnalysesComponent implements OnInit {
  private readonly changes = inject(ChangeDetectorRef);
  private readonly router = inject(Router);
  readonly session = inject(SessionService);
  private readonly api: ApiBaseService = inject(ApiBaseServiceFactory).create(
    environment.urls.geneWeaverApi,
  );

  readonly rowsPerPage = RUNS_PER_PAGE;
  readonly toolLabel = toolLabel;
  readonly statusTag = statusTag;
  readonly sharedVia = sharedVia;

  runs: ToolRunSummary[] = [];
  total = 0;
  first = 0;
  retentionDays?: number;
  expired = 0;
  expiring = 0;
  loading = false;
  errorMessage?: string;
  /** Runs with an action in flight, so their buttons cannot be pressed twice. */
  busy = new Set<number>();
  /** The run whose Share dialog is open. */
  sharing?: ToolRunSummary;
  sharingOpen = false;

  /** Other users' analyses shared with the user. */
  sharedRuns: SharedRunSummary[] = [];
  sharedTotal = 0;
  sharedFirst = 0;
  sharedLoading = false;
  sharedError?: string;

  /**
   * The first page is fetched here, not by the table: a lazy table asks for it while the
   * page is being rendered, and changing the page's state then is an error in dev mode.
   */
  ngOnInit(): void {
    this.load(0);
    this.loadShared(0);
  }

  /** The user asked the table for another page: fetch that one. */
  onPage(event: TableLazyLoadEvent): void {
    this.load(event.first ?? 0);
  }

  load(first: number): void {
    this.loading = true;
    this.errorMessage = undefined;
    this.api
      .get<ToolRunList>(
        '/tools/runs',
        new HttpParams({ fromObject: { limit: RUNS_PER_PAGE, offset: first } }),
      )
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (response) => {
          const list = response.object;
          this.runs = list?.runs ?? [];
          this.total = list?.total ?? 0;
          this.first = first;
          this.retentionDays = list?.retention_days;
          this.expired = list?.expired ?? 0;
          this.expiring = list?.expiring ?? 0;
          this.loading = false;
        },
        error: (error: HttpFailure) => {
          this.runs = [];
          this.loading = false;
          if (error?.status === 401) {
            this.session.refresh();
          }
          this.errorMessage = describeRunError(error, 'see your analyses');
        },
      });
  }

  /** The user asked the shared table for another page. */
  onSharedPage(event: TableLazyLoadEvent): void {
    this.loadShared(event.first ?? 0);
  }

  loadShared(first: number): void {
    this.sharedLoading = true;
    this.sharedError = undefined;
    this.api
      .get<SharedRunList>(
        '/tools/runs/shared',
        new HttpParams({ fromObject: { limit: RUNS_PER_PAGE, offset: first } }),
      )
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (response) => {
          this.sharedRuns = response.object?.runs ?? [];
          this.sharedTotal = response.object?.total ?? 0;
          this.sharedFirst = first;
          this.sharedLoading = false;
        },
        error: (error: HttpFailure) => {
          this.sharedRuns = [];
          this.sharedLoading = false;
          // Signed out: the page already says to sign in.
          if (error?.status !== 401) {
            this.sharedError = describeHttpError(error, 'see the analyses shared with you');
          }
        },
      });
  }

  /** Open the Share dialog for one of the user's completed runs. */
  share(run: ToolRunSummary): void {
    this.sharing = run;
    this.sharingOpen = true;
  }

  /** The dialog saved: show the run's Shared tag as it now is. */
  onShared(shared: boolean): void {
    if (this.sharing) {
      this.sharing.shared = shared;
    }
  }

  /** Open a completed run on the Analyze page, which draws its result. */
  open(run: Pick<ToolRunSummary, 'run_id'>): void {
    this.router.navigate(['/analyze'], { queryParams: { run: run.run_id } });
  }

  /**
   * Submit the run again; the Analyze page then shows the new run as it finishes. A run shared
   * with the user is rerun as their own new run.
   */
  rerun(run: Pick<ToolRunSummary, 'run_id'>): void {
    this.busy.add(run.run_id);
    this.errorMessage = undefined;
    this.api
      .post<{ run_id?: number | null }>(`/tools/runs/${run.run_id}/rerun`, {})
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: (response) => {
          this.busy.delete(run.run_id);
          const newRun = response.object?.run_id;
          if (typeof newRun === 'number') {
            this.router.navigate(['/analyze'], { queryParams: { run: newRun } });
          } else {
            this.load(0);
          }
        },
        error: (error: HttpFailure) => {
          this.busy.delete(run.run_id);
          this.errorMessage = describeRunError(error, 'rerun that analysis');
        },
      });
  }

  /** Delete a run (stopping it first if it is still running), once confirmed. */
  remove(run: ToolRunSummary): void {
    const what = `${toolLabel(run.tool)} run ${run.run_id}`;
    if (!window.confirm(`Delete ${what}? Its result is deleted too, and cannot be recovered.`)) {
      return;
    }
    this.busy.add(run.run_id);
    this.errorMessage = undefined;
    this.api
      .delete<unknown>(`/tools/runs/${run.run_id}`)
      .pipe(renderAfter(this.changes))
      .subscribe({
        next: () => {
          this.busy.delete(run.run_id);
          // The last run on a page that is not the first: go back a page rather than show none.
          const first = this.runs.length === 1 && this.first > 0 ? this.first - RUNS_PER_PAGE : this.first;
          this.load(first);
        },
        error: (error: HttpFailure) => {
          this.busy.delete(run.run_id);
          this.errorMessage = describeRunError(error, 'delete that analysis');
        },
      });
  }
}
